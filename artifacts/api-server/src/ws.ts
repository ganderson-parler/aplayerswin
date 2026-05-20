import { WebSocketServer, WebSocket } from "ws";
import type { Server } from "http";
import { verifyToken, type JwtPayload } from "./shared/auth";
import { logger } from "./lib/logger";
import { URL } from "url";
import { db } from "@workspace/db";
import { conversationParticipants } from "@workspace/db/schema";
import { eq, and } from "drizzle-orm";

interface ConnectionMeta {
  userId: number;
  subscribedConversations: Set<string>;
  // Tracks subscribe requests currently awaiting a membership DB check so that
  // a concurrent unsubscribe can cancel the in-flight subscription.
  pendingSubscriptions: Set<string>;
}

// userId -> Set of WebSocket connections (supports multiple tabs/devices)
const userConnections = new Map<number, Set<WebSocket>>();

// conversationId -> Set of userIds currently subscribed
const conversationSubscribers = new Map<string, Set<number>>();

// WebSocket -> connection metadata for cleanup
const connectionMeta = new Map<WebSocket, ConnectionMeta>();

const HEARTBEAT_INTERVAL = 30_000;

// Presence registry: any user with at least one open socket counts as online.
// Subscribers are users who want presence_update events for the given userId.
const presenceSubscribers = new Map<number, Set<number>>(); // targetUserId -> Set<observerUserId>

export function isUserOnline(userId: number): boolean {
  const sockets = userConnections.get(userId);
  return !!sockets && sockets.size > 0;
}

export function getOnlineUserIds(userIds: number[]): number[] {
  return userIds.filter((id) => isUserOnline(id));
}

function broadcastPresence(targetUserId: number, online: boolean) {
  const observers = presenceSubscribers.get(targetUserId);
  if (!observers) return;
  const payload = JSON.stringify({
    type: "presence_update",
    data: { userId: targetUserId, online },
  });
  for (const observerId of observers) {
    if (observerId === targetUserId) continue;
    const sockets = userConnections.get(observerId);
    if (!sockets) continue;
    for (const ws of sockets) {
      if (ws.readyState === WebSocket.OPEN) ws.send(payload);
    }
  }
}

export function setupWebSocket(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ server, path: "/api/ws" });

  // Heartbeat to detect stale connections
  const interval = setInterval(() => {
    wss.clients.forEach((ws) => {
      if ((ws as any).__isAlive === false) {
        ws.terminate();
        return;
      }
      (ws as any).__isAlive = false;
      ws.ping();
    });
  }, HEARTBEAT_INTERVAL);

  wss.on("close", () => clearInterval(interval));

  wss.on("connection", (ws, req) => {
    // Authenticate via query string token
    let user: JwtPayload;
    try {
      const url = new URL(req.url || "", `http://${req.headers.host}`);
      const token = url.searchParams.get("token");
      if (!token) throw new Error("Missing token");
      user = verifyToken(token);
    } catch {
      ws.close(4001, "Unauthorized");
      return;
    }

    // Register connection
    (ws as any).__isAlive = true;
    const meta: ConnectionMeta = { userId: user.userId, subscribedConversations: new Set(), pendingSubscriptions: new Set() };
    connectionMeta.set(ws, meta);

    const wasOffline = !userConnections.has(user.userId) || userConnections.get(user.userId)!.size === 0;
    if (!userConnections.has(user.userId)) {
      userConnections.set(user.userId, new Set());
    }
    userConnections.get(user.userId)!.add(ws);

    // Send confirmation
    ws.send(JSON.stringify({ type: "connected", data: { userId: user.userId } }));
    logger.info({ userId: user.userId }, "WebSocket connected");

    if (wasOffline) {
      broadcastPresence(user.userId, true);
    }

    ws.on("pong", () => {
      (ws as any).__isAlive = true;
    });

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        handleClientMessage(ws, meta, msg);
      } catch {
        // ignore malformed messages
      }
    });

    ws.on("close", () => {
      cleanup(ws, meta);
    });

    ws.on("error", () => {
      cleanup(ws, meta);
    });
  });

  logger.info("WebSocket server initialized on /api/ws");

  return wss;
}

function handleClientMessage(ws: WebSocket, meta: ConnectionMeta, msg: { type: string; data?: any }) {
  switch (msg.type) {
    case "subscribe": {
      // Subscribe to a conversation's live updates — verify current membership first.
      const conversationId = msg.data?.conversationId;
      if (!conversationId) return;
      // Mark as pending so a concurrent unsubscribe can cancel this in-flight check.
      meta.pendingSubscriptions.add(conversationId);
      db.select({ id: conversationParticipants.id })
        .from(conversationParticipants)
        .where(
          and(
            eq(conversationParticipants.conversationId, conversationId),
            eq(conversationParticipants.userId, meta.userId),
          ),
        )
        .limit(1)
        .then(([row]) => {
          // If unsubscribe arrived while the check was in-flight, abort.
          if (!meta.pendingSubscriptions.has(conversationId)) return;
          meta.pendingSubscriptions.delete(conversationId);
          if (!row) {
            // User is not a current participant — deny the subscription.
            logger.warn(
              { userId: meta.userId, conversationId },
              "WebSocket subscribe denied: user is not a conversation participant",
            );
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({
                type: "subscribe_error",
                data: { conversationId, reason: "not_participant" },
              }));
            }
            return;
          }
          meta.subscribedConversations.add(conversationId);
          if (!conversationSubscribers.has(conversationId)) {
            conversationSubscribers.set(conversationId, new Set());
          }
          conversationSubscribers.get(conversationId)!.add(meta.userId);
        })
        .catch((err) => {
          meta.pendingSubscriptions.delete(conversationId);
          logger.error({ err, userId: meta.userId, conversationId }, "WebSocket subscribe membership check failed");
        });
      break;
    }
    case "unsubscribe": {
      const conversationId = msg.data?.conversationId;
      if (!conversationId) return;
      // Cancel any in-flight subscribe DB check for this conversation.
      meta.pendingSubscriptions.delete(conversationId);
      meta.subscribedConversations.delete(conversationId);
      const subs = conversationSubscribers.get(conversationId);
      if (subs) {
        // Only remove if no other connections for this user are subscribed
        const userSockets = userConnections.get(meta.userId);
        const otherSubscribed = userSockets && Array.from(userSockets).some(
          (s) => s !== ws && connectionMeta.get(s)?.subscribedConversations.has(conversationId)
        );
        if (!otherSubscribed) {
          subs.delete(meta.userId);
          if (subs.size === 0) conversationSubscribers.delete(conversationId);
        }
      }
      break;
    }
    case "presence_subscribe": {
      const ids = Array.isArray(msg.data?.userIds) ? msg.data.userIds : [];
      for (const targetId of ids) {
        if (typeof targetId !== "number") continue;
        if (!presenceSubscribers.has(targetId)) presenceSubscribers.set(targetId, new Set());
        presenceSubscribers.get(targetId)!.add(meta.userId);
      }
      // Send current snapshot
      const online = ids.filter((id: unknown) => typeof id === "number" && isUserOnline(id as number));
      ws.send(JSON.stringify({ type: "presence_snapshot", data: { online } }));
      break;
    }
    case "presence_unsubscribe": {
      const ids = Array.isArray(msg.data?.userIds) ? msg.data.userIds : [];
      for (const targetId of ids) {
        if (typeof targetId !== "number") continue;
        const observers = presenceSubscribers.get(targetId);
        if (!observers) continue;
        // Only remove if no other connection of this user is still subscribed.
        // For simplicity we just remove — observer state lives at the user level
        // and re-subscribes happen on reconnect.
        observers.delete(meta.userId);
        if (observers.size === 0) presenceSubscribers.delete(targetId);
      }
      break;
    }
    case "typing": {
      // Broadcast typing indicator to other subscribers
      const conversationId = msg.data?.conversationId;
      if (!conversationId) return;
      broadcastToConversation(conversationId, {
        type: "typing",
        data: { conversationId, userId: meta.userId },
      }, meta.userId);
      break;
    }
  }
}

function cleanup(ws: WebSocket, meta: ConnectionMeta) {
  // Remove from user connections
  const sockets = userConnections.get(meta.userId);
  if (sockets) {
    sockets.delete(ws);
    if (sockets.size === 0) userConnections.delete(meta.userId);
  }

  // Unsubscribe from all conversations
  for (const convId of meta.subscribedConversations) {
    const subs = conversationSubscribers.get(convId);
    if (subs) {
      // Only remove user if no other connections are subscribed
      const userSockets = userConnections.get(meta.userId);
      const otherSubscribed = userSockets && Array.from(userSockets).some(
        (s) => connectionMeta.get(s)?.subscribedConversations.has(convId)
      );
      if (!otherSubscribed) {
        subs.delete(meta.userId);
        if (subs.size === 0) conversationSubscribers.delete(convId);
      }
    }
  }

  connectionMeta.delete(ws);

  // If this was the last socket, mark user offline and broadcast.
  const remaining = userConnections.get(meta.userId);
  if (!remaining || remaining.size === 0) {
    // Drop any presence subscriptions held by this user
    for (const [targetId, observers] of presenceSubscribers) {
      if (observers.delete(meta.userId) && observers.size === 0) {
        presenceSubscribers.delete(targetId);
      }
    }
    broadcastPresence(meta.userId, false);
  }

  logger.info({ userId: meta.userId }, "WebSocket disconnected");
}

// Broadcast a message to all subscribers of a conversation, optionally excluding a userId
export function broadcastToConversation(
  conversationId: string,
  message: { type: string; data: any },
  excludeUserId?: number
): void {
  const subscribers = conversationSubscribers.get(conversationId);
  if (!subscribers) return;

  const payload = JSON.stringify(message);
  for (const userId of subscribers) {
    if (userId === excludeUserId) continue;
    const sockets = userConnections.get(userId);
    if (sockets) {
      for (const ws of sockets) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(payload);
        }
      }
    }
  }
}

// Broadcast a message to a specific user (all their connections)
export function broadcastToUser(userId: number, message: { type: string; data: any }): void {
  const sockets = userConnections.get(userId);
  if (!sockets) return;

  const payload = JSON.stringify(message);
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  }
}

// Forcibly remove a user from a conversation's subscriber set across all
// of their active sockets. Use when the user has lost access to the
// conversation (e.g. left a group) so they stop receiving live updates.
export function forceUnsubscribeUserFromConversation(
  userId: number,
  conversationId: string,
): void {
  const sockets = userConnections.get(userId);
  if (sockets) {
    for (const ws of sockets) {
      const meta = connectionMeta.get(ws);
      meta?.subscribedConversations.delete(conversationId);
    }
  }
  const subs = conversationSubscribers.get(conversationId);
  if (subs) {
    subs.delete(userId);
    if (subs.size === 0) conversationSubscribers.delete(conversationId);
  }
}

// Check if a user is currently subscribed to a conversation (for notification suppression)
export function isUserSubscribedToConversation(userId: number, conversationId: string): boolean {
  const subs = conversationSubscribers.get(conversationId);
  return subs?.has(userId) ?? false;
}

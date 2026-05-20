import { Router, type IRouter } from "express";
import * as httpModule from "http";
import * as httpsModule from "https";
import type { LookupOptions } from "dns";
import { eq, desc, lt, and, sql, inArray, ne, notInArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { conversations, conversationParticipants, messages, messageMentions, users, userProfiles, topicMemberships } from "@workspace/db/schema";
import { createNotification } from "../shared/notifications";
import { requireAuth } from "../shared/auth";
import { requireActiveSubscription } from "../shared/subscription-gate";
import { ok, error, generateId } from "../shared/utils";
import { parsePaginationParams, buildPaginatedResponse } from "../shared/pagination";
import { resolveMediaUrl } from "../lib/objectStorage";
import { rejectUnownedPrivateMediaUrls } from "../shared/objectOwnership";
import { z } from "zod";
import { broadcastToConversation, broadcastToUser, isUserSubscribedToConversation, getOnlineUserIds, forceUnsubscribeUserFromConversation } from "../ws";
import { getBlockedUserIdsBi, isBlockedBetween, getHiddenTargets } from "../shared/safety";
import { findBlockedTerm, respondContentBlocked } from "../lib/content-filter";

const router: IRouter = Router();

const createConversationSchema = z.object({
  type: z.enum(["dm", "group"]),
  name: z.string().min(1).optional(),
  participantIds: z.array(z.number()).min(1),
});

const shareRefSchema = z.object({
  kind: z.enum(["feed_post", "past_stream", "member_profile", "course", "lesson"]),
  id: z.union([z.string(), z.number()]),
  snapshot: z.record(z.string(), z.unknown()).optional(),
});

const sendMessageSchema = z.object({
  content: z.string().min(1).optional(),
  type: z.enum(["text", "image", "video", "voice", "file", "share", "system"]).default("text"),
  mediaUrl: z.string().optional(),
  parentMessageId: z.string().optional(),
  quotedMessageId: z.string().optional(),
  mentionedUserIds: z.array(z.number().int().positive()).optional(),
  shareRef: shareRefSchema.optional(),
  fileMeta: z.object({
    name: z.string().min(1).max(255),
    size: z.number().int().nonnegative().max(25 * 1024 * 1024),
    contentType: z.string().max(255),
  }).optional(),
  voiceMeta: z.object({
    durationMs: z.number().int().positive().max(75000),
    waveform: z.array(z.number()).max(128).optional(),
  }).optional(),
});

const editMessageSchema = z.object({
  content: z.string().min(1).max(4000),
});

const EDIT_WINDOW_MS = 15 * 60 * 1000;

const reactionSchema = z.object({
  emoji: z.string().min(1).max(8),
});

const updateStateSchema = z.object({
  isPinned: z.boolean().optional(),
  isMuted: z.boolean().optional(),
  isArchived: z.boolean().optional(),
});

const renameConversationSchema = z.object({
  name: z.string().min(1).max(80),
});

// Shared participant select used everywhere a conversation is returned.
const participantColumns = {
  userId: conversationParticipants.userId,
  role: conversationParticipants.role,
  lastReadAt: conversationParticipants.lastReadAt,
  isPinned: conversationParticipants.isPinned,
  isMuted: conversationParticipants.isMuted,
  isArchived: conversationParticipants.isArchived,
  username: users.username,
  firstName: users.firstName,
  lastName: users.lastName,
  avatarUrl: userProfiles.avatarUrl,
};

async function loadParticipants(conversationId: string) {
  const rows = await db
    .select(participantColumns)
    .from(conversationParticipants)
    .innerJoin(users, eq(conversationParticipants.userId, users.id))
    .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
    .where(eq(conversationParticipants.conversationId, conversationId));

  return Promise.all(
    rows.map(async (p) => ({
      ...p,
      lastReadAt: p.lastReadAt ? p.lastReadAt.toISOString() : null,
      avatarUrl: await resolveMediaUrl(p.avatarUrl),
      online: false, // filled in by caller via getOnlineUserIds
    })),
  );
}

async function computeAndBroadcastUnreadCount(userId: number) {
  const participantRows = await db
    .select({
      conversationId: conversationParticipants.conversationId,
      lastReadAt: conversationParticipants.lastReadAt,
    })
    .from(conversationParticipants)
    .where(eq(conversationParticipants.userId, userId));

  // Skip messages from blocked senders so the unread badge matches what is
  // actually visible in message history (which already filters them out).
  const blockedSet = await getBlockedUserIdsBi(userId);
  const blockedIds = Array.from(blockedSet);

  let totalUnread = 0;
  for (const row of participantRows) {
    if (isUserSubscribedToConversation(userId, row.conversationId)) {
      continue;
    }
    const conditions = [
      eq(messages.conversationId, row.conversationId),
      sql`${messages.senderId} != ${userId}`,
    ];
    if (blockedIds.length > 0) {
      conditions.push(notInArray(messages.senderId, blockedIds));
    }
    if (row.lastReadAt) {
      conditions.push(sql`${messages.createdAt} > ${row.lastReadAt}`);
    }
    const [result] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(...conditions));
    totalUnread += result?.count || 0;
  }

  broadcastToUser(userId, {
    type: "unread_count_update",
    data: { unreadCount: totalUnread },
  });
}

// GET /messaging/conversations — list user's conversations
router.get("/messaging/conversations", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>, 20);

  // Get conversation IDs the user participates in
  const participantRows = await db
    .select({ conversationId: conversationParticipants.conversationId })
    .from(conversationParticipants)
    .where(eq(conversationParticipants.userId, userId));

  const conversationIds = participantRows.map((r) => r.conversationId);
  if (conversationIds.length === 0) {
    return res.json({ data: [], nextCursor: null, hasMore: false });
  }

  const conditions = [inArray(conversations.id, conversationIds)];
  if (cursor) {
    conditions.push(lt(conversations.lastMessageAt, new Date(cursor)));
  }

  const rows = await db
    .select()
    .from(conversations)
    .where(and(...conditions))
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.createdAt))
    .limit(limit + 1);

  const paginated = buildPaginatedResponse(rows, limit, (c) =>
    (c.lastMessageAt || c.createdAt).toISOString()
  );

  // Apple App Review 1.2: blocked DM threads stay VISIBLE in the list — the
  // ChatView shows a read-only banner and the message-history endpoint
  // already filters out incoming messages from the blocked party. We used
  // to drop the thread entirely, but that was inconsistent with the
  // read-only-banner UX (a user trying to reopen a DM would silently lose
  // it). New incoming pushes from a blocked user are suppressed elsewhere.

  // Per-row unread counts must also exclude blocked senders so the badge
  // matches what is visible in the thread.
  const listBlockedSet = await getBlockedUserIdsBi(userId);
  const listBlockedIds = Array.from(listBlockedSet);

  // Enrich with participants and unread info
  const enriched = await Promise.all(
    paginated.data.map(async (conv) => {
      const parts = await loadParticipants(conv.id);
      const onlineIds = new Set(getOnlineUserIds(parts.map((p) => p.userId)));
      for (const p of parts) p.online = onlineIds.has(p.userId);

      const myParticipant = parts.find((p) => p.userId === userId);
      const lastReadAt = myParticipant?.lastReadAt;
      let unreadCount = 0;
      const unreadConditions = [
        eq(messages.conversationId, conv.id),
        sql`${messages.senderId} != ${userId}`,
      ];
      if (lastReadAt) {
        unreadConditions.push(sql`${messages.createdAt} > ${lastReadAt}`);
      }
      if (listBlockedIds.length > 0) {
        unreadConditions.push(notInArray(messages.senderId, listBlockedIds));
      }
      const [unread] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(messages)
        .where(and(...unreadConditions));
      unreadCount = unread?.count || 0;

      return {
        ...conv,
        createdAt: conv.createdAt.toISOString(),
        lastMessageAt: conv.lastMessageAt?.toISOString() || null,
        participants: parts,
        unreadCount,
        isPinned: !!myParticipant?.isPinned,
        isMuted: !!myParticipant?.isMuted,
        isArchived: !!myParticipant?.isArchived,
      };
    })
  );

  return res.json({ data: enriched, nextCursor: paginated.nextCursor, hasMore: paginated.hasMore });
});

// GET /messaging/unread-count — total unread message count across all conversations
router.get("/messaging/unread-count", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;

  const participantRows = await db
    .select({
      conversationId: conversationParticipants.conversationId,
      lastReadAt: conversationParticipants.lastReadAt,
    })
    .from(conversationParticipants)
    .where(eq(conversationParticipants.userId, userId));

  if (participantRows.length === 0) {
    return ok(res, { unreadCount: 0 });
  }

  // Exclude blocked-sender messages (they aren't visible in history either).
  const blockedSet = await getBlockedUserIdsBi(userId);
  const blockedIds = Array.from(blockedSet);

  let totalUnread = 0;
  for (const row of participantRows) {
    if (isUserSubscribedToConversation(userId, row.conversationId)) {
      continue;
    }
    const conditions = [
      eq(messages.conversationId, row.conversationId),
      sql`${messages.senderId} != ${userId}`,
    ];
    if (blockedIds.length > 0) {
      conditions.push(notInArray(messages.senderId, blockedIds));
    }
    if (row.lastReadAt) {
      conditions.push(sql`${messages.createdAt} > ${row.lastReadAt}`);
    }
    const [result] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(...conditions));
    totalUnread += result?.count || 0;
  }

  return ok(res, { unreadCount: totalUnread });
});

// POST /messaging/conversations — create DM or group conversation
router.post("/messaging/conversations", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = createConversationSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const userId = req.user!.userId;
  const { type, name, participantIds } = parsed.data;

  // Ensure creator is included in participants
  const allParticipantIds = Array.from(new Set([userId, ...participantIds]));

  // DM deduplication: check if a DM already exists between these two users
  if (type === "dm") {
    if (allParticipantIds.length !== 2) {
      return error(res, "DM must have exactly 2 participants", 400);
    }

    const otherId = allParticipantIds.find((p) => p !== userId);
    if (otherId !== undefined && (await isBlockedBetween(userId, otherId))) {
      return error(res, "You cannot start a conversation with this user.", 403);
    }

    const existing = await db
      .select({ conversationId: conversationParticipants.conversationId })
      .from(conversationParticipants)
      .innerJoin(conversations, eq(conversationParticipants.conversationId, conversations.id))
      .where(
        and(
          eq(conversations.type, "dm"),
          inArray(conversationParticipants.userId, allParticipantIds)
        )
      );

    // Group by conversationId and find one with exactly 2 participants matching
    const convCounts: Record<string, number> = {};
    for (const row of existing) {
      convCounts[row.conversationId] = (convCounts[row.conversationId] || 0) + 1;
    }
    const existingConvId = Object.entries(convCounts).find(([, count]) => count === 2)?.[0];

    if (existingConvId) {
      const [conv] = await db.select().from(conversations).where(eq(conversations.id, existingConvId));
      const parts = await loadParticipants(existingConvId);
      const onlineIds = new Set(getOnlineUserIds(parts.map((p) => p.userId)));
      for (const p of parts) p.online = onlineIds.has(p.userId);
      const me = parts.find((p) => p.userId === userId);
      // If the viewer had previously archived this DM, un-archive it on re-open.
      if (me?.isArchived) {
        await db
          .update(conversationParticipants)
          .set({ isArchived: false })
          .where(
            and(
              eq(conversationParticipants.conversationId, existingConvId),
              eq(conversationParticipants.userId, userId),
            ),
          );
        me.isArchived = false;
      }
      return ok(res, {
        ...conv,
        createdAt: conv.createdAt.toISOString(),
        lastMessageAt: conv.lastMessageAt?.toISOString() || null,
        participants: parts,
        isPinned: !!me?.isPinned,
        isMuted: !!me?.isMuted,
        isArchived: !!me?.isArchived,
      });
    }
  }

  if (type === "group" && !name) {
    return error(res, "Group conversations require a name", 400);
  }

  if (type === "group") {
    const blockedForCreator = await getBlockedUserIdsBi(userId);
    const conflict = allParticipantIds.find((p) => p !== userId && blockedForCreator.has(p));
    if (conflict !== undefined) {
      return error(res, "This group includes a member you have blocked or who has blocked you. Remove them first.", 403);
    }
  }

  const id = generateId();
  const [conv] = await db.insert(conversations).values({
    id,
    type,
    name: type === "group" ? name : null,
    createdBy: userId,
  }).returning();

  // Add all participants
  await db.insert(conversationParticipants).values(
    allParticipantIds.map((pId) => ({
      conversationId: id,
      userId: pId,
      role: pId === userId ? "owner" : "member",
    }))
  );

  const parts = await loadParticipants(id);
  const onlineIds = new Set(getOnlineUserIds(parts.map((p) => p.userId)));
  for (const p of parts) p.online = onlineIds.has(p.userId);

  return ok(res, {
    ...conv,
    createdAt: conv.createdAt.toISOString(),
    lastMessageAt: null,
    participants: parts,
    isPinned: false,
    isMuted: false,
    isArchived: false,
  }, 201);
});

// GET /messaging/conversations/:id — get conversation with participants
router.get("/messaging/conversations/:id", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const conversationId = req.params.id;

  // Verify user is a participant
  const [participant] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId)
      )
    );

  if (!participant) return error(res, "Conversation not found", 404);

  const [conv] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!conv) return error(res, "Conversation not found", 404);

  const parts = await loadParticipants(conversationId);
  const onlineIds = new Set(getOnlineUserIds(parts.map((p) => p.userId)));
  for (const p of parts) p.online = onlineIds.has(p.userId);
  const me = parts.find((p) => p.userId === userId);

  return ok(res, {
    ...conv,
    createdAt: conv.createdAt.toISOString(),
    lastMessageAt: conv.lastMessageAt?.toISOString() || null,
    participants: parts,
    isPinned: !!me?.isPinned,
    isMuted: !!me?.isMuted,
    isArchived: !!me?.isArchived,
  });
});

// POST /messaging/conversations/:id/read — mark conversation as read
router.post("/messaging/conversations/:id/read", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const conversationId = req.params.id;

  await db
    .update(conversationParticipants)
    .set({ lastReadAt: new Date() })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId)
      )
    );

  computeAndBroadcastUnreadCount(userId).catch(() => {});

  return ok(res, { success: true });
});

// GET /messaging/conversations/:id/messages — paginated messages
router.get("/messaging/conversations/:id/messages", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const conversationId = req.params.id;

  // Verify participation
  const [participant] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId)
      )
    );

  if (!participant) return error(res, "Conversation not found", 404);

  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>, 50);

  const conditions = [
    eq(messages.conversationId, conversationId),
    sql`${messages.parentMessageId} IS NULL`, // top-level messages only
  ];
  if (cursor) {
    conditions.push(lt(messages.createdAt, new Date(cursor)));
  }

  // Apple App Review 1.2: hide messages from blocked users (symmetric).
  // For DMs this means the conversation appears empty if you blocked the other
  // party — combined with the read-only banner the client renders this gives
  // the reviewer a fully muted thread.
  const [blockedSenders, hiddenMessageIds] = await Promise.all([
    getBlockedUserIdsBi(userId),
    getHiddenTargets(userId, "message"),
  ]);
  if (blockedSenders.size > 0) {
    conditions.push(sql`${messages.senderId} NOT IN (${sql.join(Array.from(blockedSenders).map((id) => sql`${id}`), sql`, `)})`);
  }
  // Apple App Review 1.2: also exclude messages the viewer has explicitly
  // hidden via "Hide from me" so the action is honored server-side and not
  // just in the local client state.
  if (hiddenMessageIds.size > 0) {
    const hiddenList = Array.from(hiddenMessageIds);
    conditions.push(sql`${messages.id} NOT IN (${sql.join(hiddenList.map((id) => sql`${id}`), sql`, `)})`);
  }

  const rows = await db
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      senderId: messages.senderId,
      content: messages.content,
      type: messages.type,
      mediaUrl: messages.mediaUrl,
      parentMessageId: messages.parentMessageId,
      quotedMessageId: messages.quotedMessageId,
      shareRef: messages.shareRef,
      replyCount: messages.replyCount,
      reactions: messages.reactions,
      isPinnedInConversation: messages.isPinnedInConversation,
      pinnedAt: messages.pinnedAt,
      editedAt: messages.editedAt,
      deletedAt: messages.deletedAt,
      createdAt: messages.createdAt,
      senderUsername: users.username,
      senderFirstName: users.firstName,
      senderLastName: users.lastName,
      senderAvatarUrl: userProfiles.avatarUrl,
    })
    .from(messages)
    .innerJoin(users, eq(messages.senderId, users.id))
    .leftJoin(userProfiles, eq(messages.senderId, userProfiles.userId))
    .where(and(...conditions))
    .orderBy(desc(messages.createdAt))
    .limit(limit + 1);

  const paginated = buildPaginatedResponse(rows, limit, (m) => m.createdAt.toISOString());

  // Hydrate quotedMessage previews
  const quotedIds = paginated.data.map((m) => m.quotedMessageId).filter((id): id is string => !!id);
  const quotedMap = new Map<string, { id: string; content: string | null; senderId: number; senderFirstName: string | null; senderUsername: string; type: string; deletedAt: Date | null }>();
  if (quotedIds.length > 0) {
    const quotedRows = await db
      .select({
        id: messages.id,
        content: messages.content,
        senderId: messages.senderId,
        type: messages.type,
        deletedAt: messages.deletedAt,
        senderFirstName: users.firstName,
        senderUsername: users.username,
      })
      .from(messages)
      .innerJoin(users, eq(messages.senderId, users.id))
      .where(inArray(messages.id, quotedIds));
    for (const q of quotedRows) quotedMap.set(q.id, q);
  }

  // Mentions for these messages
  const msgIds = paginated.data.map((m) => m.id);
  const mentionsByMsg = new Map<string, number[]>();
  if (msgIds.length > 0) {
    const mentionRows = await db
      .select({ messageId: messageMentions.messageId, mentionedUserId: messageMentions.mentionedUserId })
      .from(messageMentions)
      .where(inArray(messageMentions.messageId, msgIds));
    for (const r of mentionRows) {
      if (!mentionsByMsg.has(r.messageId)) mentionsByMsg.set(r.messageId, []);
      mentionsByMsg.get(r.messageId)!.push(r.mentionedUserId);
    }
  }

  const resolvedData = await Promise.all(paginated.data.map(async (m) => {
    const q = m.quotedMessageId ? quotedMap.get(m.quotedMessageId) : undefined;
    return {
      ...m,
      createdAt: m.createdAt.toISOString(),
      pinnedAt: m.pinnedAt ? m.pinnedAt.toISOString() : null,
      editedAt: m.editedAt ? m.editedAt.toISOString() : null,
      deletedAt: m.deletedAt ? m.deletedAt.toISOString() : null,
      mediaUrl: await resolveMediaUrl(m.mediaUrl),
      senderAvatarUrl: await resolveMediaUrl(m.senderAvatarUrl),
      mentionedUserIds: mentionsByMsg.get(m.id) || [],
      quotedMessage: q ? {
        id: q.id,
        content: q.deletedAt ? null : q.content,
        type: q.type,
        senderId: q.senderId,
        senderName: q.senderFirstName || q.senderUsername,
        deleted: !!q.deletedAt,
      } : null,
    };
  }));

  return res.json({
    data: resolvedData,
    nextCursor: paginated.nextCursor,
    hasMore: paginated.hasMore,
  });
});

// POST /messaging/conversations/:id/messages — send message
router.post("/messaging/conversations/:id/messages", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = sendMessageSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const userId = req.user!.userId;
  const conversationId = req.params.id;
  const { content, type, mediaUrl, parentMessageId, quotedMessageId, mentionedUserIds, shareRef, fileMeta, voiceMeta } = parsed.data;

  if (!content && !mediaUrl && !shareRef) {
    return error(res, "Message must have content, media, or a share", 400);
  }

  if (content) {
    const blockedTerm = findBlockedTerm(content);
    if (blockedTerm) return respondContentBlocked(res, blockedTerm);
  }

  // Verify participation
  const [participant] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId)
      )
    );

  if (!participant) return error(res, "Conversation not found", 404);

  // Apple App Review 1.2: hard-block sending in DMs when either party blocked the other.
  // For groups, blocking is enforced by hiding messages on the recipient side instead
  // of refusing the send (so other group members continue to see the message).
  const [convForBlock] = await db.select({ type: conversations.type }).from(conversations).where(eq(conversations.id, conversationId)).limit(1);
  if (convForBlock?.type === "dm") {
    const dmParts = await db
      .select({ userId: conversationParticipants.userId })
      .from(conversationParticipants)
      .where(eq(conversationParticipants.conversationId, conversationId));
    const other = dmParts.find((p) => p.userId !== userId);
    if (other && (await isBlockedBetween(userId, other.userId))) {
      return error(res, "You cannot message this user.", 403);
    }
  }

  // If this is a thread reply, verify parent exists and belongs to same conversation
  if (parentMessageId) {
    const [parent] = await db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.id, parentMessageId),
          eq(messages.conversationId, conversationId)
        )
      );
    if (!parent) return error(res, "Parent message not found", 404);
  }

  // Validate quotedMessageId if provided
  if (quotedMessageId) {
    const [quoted] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.id, quotedMessageId), eq(messages.conversationId, conversationId)));
    if (!quoted) return error(res, "Quoted message not found", 404);
  }

  // Write-time ownership check: prevent injecting another user's private media.
  // Ownership is tracked in private_object_uploads; recipients receive short-lived
  // signed GCS URLs from the API rather than accessing this path directly.
  if (mediaUrl) {
    const ownershipErr = await rejectUnownedPrivateMediaUrls([mediaUrl], userId, req.user!.role);
    if (ownershipErr) return error(res, ownershipErr, 403);
  }

  // Validate mentioned users — must be participants
  let validMentionedUserIds: number[] = [];
  if (mentionedUserIds && mentionedUserIds.length > 0) {
    const participantRows = await db
      .select({ userId: conversationParticipants.userId })
      .from(conversationParticipants)
      .where(
        and(
          eq(conversationParticipants.conversationId, conversationId),
          inArray(conversationParticipants.userId, mentionedUserIds),
        ),
      );
    validMentionedUserIds = participantRows.map((p) => p.userId).filter((id) => id !== userId);
  }

  const id = generateId();
  const preview = (content || (shareRef ? "Shared content" : (type === "voice" ? "Voice message" : (type === "file" ? (fileMeta?.name || "File") : "Attachment")))).substring(0, 100);
  const now = new Date();

  // Build shareRef payload (with fileMeta/voiceMeta merged when present)
  let storedShareRef: Record<string, unknown> | null = null;
  if (shareRef) {
    storedShareRef = { ...shareRef };
  }
  if (fileMeta) {
    storedShareRef = { ...(storedShareRef || {}), file: fileMeta };
  }
  if (voiceMeta) {
    storedShareRef = { ...(storedShareRef || {}), voice: voiceMeta };
  }

  const [msg] = await db.insert(messages).values({
    id,
    conversationId,
    senderId: userId,
    content: content || null,
    type,
    mediaUrl: mediaUrl || null,
    parentMessageId: parentMessageId || null,
    quotedMessageId: quotedMessageId || null,
    shareRef: storedShareRef,
  }).returning();

  // Insert mentions
  if (validMentionedUserIds.length > 0) {
    await db.insert(messageMentions).values(
      validMentionedUserIds.map((uid) => ({
        messageId: id,
        conversationId,
        mentionedUserId: uid,
      })),
    ).onConflictDoNothing();
  }

  // Increment parent's replyCount if this is a thread reply
  if (parentMessageId) {
    await db
      .update(messages)
      .set({ replyCount: sql`${messages.replyCount} + 1` })
      .where(eq(messages.id, parentMessageId));
  }

  // Update conversation denormalized fields
  await db
    .update(conversations)
    .set({
      lastMessageAt: now,
      lastMessagePreview: preview,
      messageCount: sql`${conversations.messageCount} + 1`,
    })
    .where(eq(conversations.id, conversationId));

  // Update sender's lastReadAt
  await db
    .update(conversationParticipants)
    .set({ lastReadAt: now })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId)
      )
    );

  // Get sender info (including avatar) for broadcast
  const [sender] = await db
    .select({
      username: users.username,
      firstName: users.firstName,
      lastName: users.lastName,
      avatarUrl: userProfiles.avatarUrl,
    })
    .from(users)
    .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
    .where(eq(users.id, userId));

  const msgPayload = {
    ...msg,
    createdAt: msg.createdAt.toISOString(),
    editedAt: msg.editedAt ? msg.editedAt.toISOString() : null,
    deletedAt: msg.deletedAt ? msg.deletedAt.toISOString() : null,
    pinnedAt: msg.pinnedAt ? msg.pinnedAt.toISOString() : null,
    mediaUrl: await resolveMediaUrl(msg.mediaUrl),
    mentionedUserIds: validMentionedUserIds,
    senderUsername: sender?.username,
    senderFirstName: sender?.firstName,
    senderLastName: sender?.lastName,
    senderAvatarUrl: await resolveMediaUrl(sender?.avatarUrl),
  };

  // Broadcast new_message via WebSocket to conversation subscribers
  broadcastToConversation(conversationId, {
    type: "new_message",
    data: msgPayload,
  }, userId);

  // Create notification for other participants (type: 'message')
  const otherParticipants = await db
    .select({ userId: conversationParticipants.userId })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        sql`${conversationParticipants.userId} != ${userId}`
      )
    );

  const senderName = sender?.firstName
    ? `${sender.firstName} ${sender.lastName || ""}`.trim()
    : sender?.username || "Someone";

  const mentionedSet = new Set(validMentionedUserIds);

  // Apple App Review 1.2: skip notifying participants who are blocked / blocking the sender.
  const blockedFromSender = await getBlockedUserIdsBi(userId);
  for (const p of otherParticipants) {
    if (isUserSubscribedToConversation(p.userId, conversationId)) {
      continue;
    }
    if (blockedFromSender.has(p.userId)) {
      continue;
    }

    const isMention = mentionedSet.has(p.userId);
    createNotification({
      userId: p.userId,
      type: isMention ? "mention" : "message",
      title: isMention ? `${senderName} mentioned you` : `New message from ${senderName}`,
      body: preview || "Sent an attachment",
      relatedId: conversationId,
      relatedType: "conversation",
      actorId: userId,
    }).catch(() => {});
  }

  for (const p of otherParticipants) {
    computeAndBroadcastUnreadCount(p.userId).catch(() => {});
  }

  return ok(res, msgPayload, 201);
});

// GET /messaging/conversations/:cId/messages/:mId/thread — thread replies
router.get("/messaging/conversations/:cId/messages/:mId/thread", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const { cId, mId } = req.params;

  // Verify participation
  const [participant] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, cId),
        eq(conversationParticipants.userId, userId)
      )
    );

  if (!participant) return error(res, "Conversation not found", 404);

  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>, 50);

  const conditions = [eq(messages.parentMessageId, mId)];
  if (cursor) {
    conditions.push(lt(messages.createdAt, new Date(cursor)));
  }

  // Apply the same block + hide filtering as the top-level history endpoint.
  const [blockedSendersThread, hiddenMessageIdsThread] = await Promise.all([
    getBlockedUserIdsBi(userId),
    getHiddenTargets(userId, "message"),
  ]);
  if (blockedSendersThread.size > 0) {
    conditions.push(sql`${messages.senderId} NOT IN (${sql.join(Array.from(blockedSendersThread).map((id) => sql`${id}`), sql`, `)})`);
  }
  if (hiddenMessageIdsThread.size > 0) {
    conditions.push(sql`${messages.id} NOT IN (${sql.join(Array.from(hiddenMessageIdsThread).map((id) => sql`${id}`), sql`, `)})`);
  }

  const rows = await db
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      senderId: messages.senderId,
      content: messages.content,
      type: messages.type,
      mediaUrl: messages.mediaUrl,
      parentMessageId: messages.parentMessageId,
      quotedMessageId: messages.quotedMessageId,
      shareRef: messages.shareRef,
      replyCount: messages.replyCount,
      reactions: messages.reactions,
      isPinnedInConversation: messages.isPinnedInConversation,
      pinnedAt: messages.pinnedAt,
      editedAt: messages.editedAt,
      deletedAt: messages.deletedAt,
      createdAt: messages.createdAt,
      senderUsername: users.username,
      senderFirstName: users.firstName,
      senderLastName: users.lastName,
      senderAvatarUrl: userProfiles.avatarUrl,
    })
    .from(messages)
    .innerJoin(users, eq(messages.senderId, users.id))
    .leftJoin(userProfiles, eq(messages.senderId, userProfiles.userId))
    .where(and(...conditions))
    .orderBy(desc(messages.createdAt))
    .limit(limit + 1);

  const paginated = buildPaginatedResponse(rows, limit, (m) => m.createdAt.toISOString());

  const resolvedThreadData = await Promise.all(paginated.data.map(async (m) => ({
    ...m,
    createdAt: m.createdAt.toISOString(),
    pinnedAt: m.pinnedAt ? m.pinnedAt.toISOString() : null,
    editedAt: m.editedAt ? m.editedAt.toISOString() : null,
    deletedAt: m.deletedAt ? m.deletedAt.toISOString() : null,
    mentionedUserIds: [],
    quotedMessage: null,
    mediaUrl: await resolveMediaUrl(m.mediaUrl),
    senderAvatarUrl: await resolveMediaUrl(m.senderAvatarUrl),
  })));

  return res.json({
    data: resolvedThreadData,
    nextCursor: paginated.nextCursor,
    hasMore: paginated.hasMore,
  });
});

// POST /messaging/messages/:id/reactions — toggle emoji reaction
router.post("/messaging/messages/:id/reactions", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = reactionSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const userId = req.user!.userId;
  const messageId = req.params.id;
  const { emoji } = parsed.data;

  const [msg] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg) return error(res, "Message not found", 404);

  // Verify user is a participant in the conversation
  const [participant] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, msg.conversationId),
        eq(conversationParticipants.userId, userId)
      )
    );

  if (!participant) return error(res, "Not a participant", 403);

  // Toggle reaction: add or remove userId from the emoji array
  const currentReactions = (msg.reactions as Record<string, number[]>) || {};
  const emojiUsers = currentReactions[emoji] || [];
  const userIndex = emojiUsers.indexOf(userId);

  if (userIndex >= 0) {
    emojiUsers.splice(userIndex, 1);
    if (emojiUsers.length === 0) {
      delete currentReactions[emoji];
    } else {
      currentReactions[emoji] = emojiUsers;
    }
  } else {
    currentReactions[emoji] = [...emojiUsers, userId];
  }

  await db
    .update(messages)
    .set({ reactions: currentReactions })
    .where(eq(messages.id, messageId));

  // Broadcast reaction update
  broadcastToConversation(msg.conversationId, {
    type: "reaction_update",
    data: { messageId, reactions: currentReactions },
  });

  return ok(res, { messageId, reactions: currentReactions });
});

// PATCH /messaging/messages/:id — edit own message within window
router.patch("/messaging/messages/:id", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = editMessageSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);
  const userId = req.user!.userId;
  const messageId = req.params.id;

  const [msg] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg) return error(res, "Message not found", 404);
  if (msg.senderId !== userId) return error(res, "Not your message", 403);
  if (msg.deletedAt) return error(res, "Message was deleted", 400);
  if (Date.now() - new Date(msg.createdAt).getTime() > EDIT_WINDOW_MS) {
    return error(res, "Edit window has passed", 400);
  }
  if (msg.type !== "text") return error(res, "Only text messages can be edited", 400);

  // Re-run pre-publication content filter on edits so the gate cannot be
  // bypassed by sending clean text and editing in disallowed terms.
  const editHit = findBlockedTerm(parsed.data.content);
  if (editHit) return respondContentBlocked(res, editHit);

  const editedAt = new Date();
  await db
    .update(messages)
    .set({ content: parsed.data.content, editedAt })
    .where(eq(messages.id, messageId));

  broadcastToConversation(msg.conversationId, {
    type: "message_updated",
    data: {
      messageId,
      conversationId: msg.conversationId,
      content: parsed.data.content,
      editedAt: editedAt.toISOString(),
    },
  });

  return ok(res, { messageId, content: parsed.data.content, editedAt: editedAt.toISOString() });
});

// DELETE /messaging/messages/:id — soft-delete (own anytime; group owner anyone)
router.delete("/messaging/messages/:id", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const messageId = req.params.id;

  const [msg] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg) return error(res, "Message not found", 404);

  let allowed = msg.senderId === userId;
  if (!allowed) {
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, msg.conversationId));
    if (conv?.type === "group") {
      const [me] = await db
        .select()
        .from(conversationParticipants)
        .where(
          and(
            eq(conversationParticipants.conversationId, msg.conversationId),
            eq(conversationParticipants.userId, userId),
          ),
        );
      if (me?.role === "owner") allowed = true;
    }
  }
  if (!allowed) return error(res, "Cannot delete this message", 403);

  const deletedAt = new Date();
  await db
    .update(messages)
    .set({ deletedAt, content: null, mediaUrl: null, shareRef: null, isPinnedInConversation: false })
    .where(eq(messages.id, messageId));

  broadcastToConversation(msg.conversationId, {
    type: "message_deleted",
    data: { messageId, conversationId: msg.conversationId, deletedAt: deletedAt.toISOString() },
  });

  return ok(res, { messageId, deletedAt: deletedAt.toISOString() });
});

// POST /messaging/messages/:id/pin — pin a message in its conversation
router.post("/messaging/messages/:id/pin", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const messageId = req.params.id;

  const [msg] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg) return error(res, "Message not found", 404);
  if (msg.deletedAt) return error(res, "Message was deleted", 400);

  const [participant] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, msg.conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    );
  if (!participant) return error(res, "Not a participant", 403);

  const pinnedAt = new Date();
  await db
    .update(messages)
    .set({ isPinnedInConversation: true, pinnedAt, pinnedBy: userId })
    .where(eq(messages.id, messageId));

  broadcastToConversation(msg.conversationId, {
    type: "message_pinned",
    data: { messageId, conversationId: msg.conversationId, pinned: true, pinnedAt: pinnedAt.toISOString(), pinnedBy: userId },
  });

  return ok(res, { messageId, pinned: true, pinnedAt: pinnedAt.toISOString() });
});

// DELETE /messaging/messages/:id/pin — unpin
router.delete("/messaging/messages/:id/pin", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const messageId = req.params.id;

  const [msg] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg) return error(res, "Message not found", 404);

  const [participant] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, msg.conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    );
  if (!participant) return error(res, "Not a participant", 403);

  await db
    .update(messages)
    .set({ isPinnedInConversation: false, pinnedAt: null, pinnedBy: null })
    .where(eq(messages.id, messageId));

  broadcastToConversation(msg.conversationId, {
    type: "message_pinned",
    data: { messageId, conversationId: msg.conversationId, pinned: false },
  });

  return ok(res, { messageId, pinned: false });
});

// GET /messaging/conversations/:id/pinned — list pinned messages
router.get("/messaging/conversations/:id/pinned", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const conversationId = req.params.id;

  const [participant] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    );
  if (!participant) return error(res, "Not a participant", 403);

  const rows = await db
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      senderId: messages.senderId,
      content: messages.content,
      type: messages.type,
      mediaUrl: messages.mediaUrl,
      shareRef: messages.shareRef,
      pinnedAt: messages.pinnedAt,
      pinnedBy: messages.pinnedBy,
      createdAt: messages.createdAt,
      senderUsername: users.username,
      senderFirstName: users.firstName,
      senderLastName: users.lastName,
    })
    .from(messages)
    .innerJoin(users, eq(messages.senderId, users.id))
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(messages.isPinnedInConversation, true),
        sql`${messages.deletedAt} IS NULL`,
      ),
    )
    .orderBy(desc(messages.pinnedAt));

  const data = await Promise.all(rows.map(async (m) => ({
    ...m,
    pinnedAt: m.pinnedAt ? m.pinnedAt.toISOString() : null,
    createdAt: m.createdAt.toISOString(),
    mediaUrl: await resolveMediaUrl(m.mediaUrl),
  })));

  return ok(res, data);
});

// POST /messaging/messages/:id/forward — forward a message to one or more conversations
router.post("/messaging/messages/:id/forward", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const messageId = req.params.id;
  const targetIds = z.array(z.string()).min(1).max(20).safeParse(req.body?.conversationIds);
  if (!targetIds.success) return error(res, "conversationIds required", 400);

  const [src] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!src) return error(res, "Message not found", 404);
  if (src.deletedAt) return error(res, "Message was deleted", 400);

  // Verify access to source conversation
  const [srcAccess] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, src.conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    );
  if (!srcAccess) return error(res, "Source not accessible", 403);

  // Verify access to all targets
  const targets = await db
    .select({ conversationId: conversationParticipants.conversationId })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.userId, userId),
        inArray(conversationParticipants.conversationId, targetIds.data),
      ),
    );
  const allowed = new Set(targets.map((t) => t.conversationId));
  const filtered = targetIds.data.filter((id) => allowed.has(id));
  if (filtered.length === 0) return error(res, "No accessible target conversations", 403);

  const created: string[] = [];
  for (const targetConvId of filtered) {
    const newId = generateId();
    const now = new Date();
    const [newMsg] = await db.insert(messages).values({
      id: newId,
      conversationId: targetConvId,
      senderId: userId,
      content: src.content,
      type: src.type,
      mediaUrl: src.mediaUrl,
      shareRef: src.shareRef as Record<string, unknown> | null,
    }).returning();
    created.push(newId);

    const preview = (src.content || "Forwarded message").substring(0, 100);
    await db
      .update(conversations)
      .set({
        lastMessageAt: now,
        lastMessagePreview: preview,
        messageCount: sql`${conversations.messageCount} + 1`,
      })
      .where(eq(conversations.id, targetConvId));

    const [sender] = await db
      .select({
        username: users.username,
        firstName: users.firstName,
        lastName: users.lastName,
        avatarUrl: userProfiles.avatarUrl,
      })
      .from(users)
      .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
      .where(eq(users.id, userId));

    broadcastToConversation(targetConvId, {
      type: "new_message",
      data: {
        ...newMsg,
        createdAt: newMsg.createdAt.toISOString(),
        editedAt: null,
        deletedAt: null,
        pinnedAt: null,
        mediaUrl: await resolveMediaUrl(newMsg.mediaUrl),
        mentionedUserIds: [],
        quotedMessage: null,
        forwarded: true,
        senderUsername: sender?.username,
        senderFirstName: sender?.firstName,
        senderLastName: sender?.lastName,
        senderAvatarUrl: await resolveMediaUrl(sender?.avatarUrl),
      },
    });
  }

  return ok(res, { messageIds: created });
});

// PATCH /messaging/conversations/:id/state — pin/mute/archive (per-viewer)
router.patch("/messaging/conversations/:id/state", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = updateStateSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const userId = req.user!.userId;
  const conversationId = req.params.id;

  const updates: Record<string, boolean> = {};
  if (parsed.data.isPinned !== undefined) updates.isPinned = parsed.data.isPinned;
  if (parsed.data.isMuted !== undefined) updates.isMuted = parsed.data.isMuted;
  if (parsed.data.isArchived !== undefined) updates.isArchived = parsed.data.isArchived;

  if (Object.keys(updates).length === 0) {
    return error(res, "Nothing to update", 400);
  }

  // Auto-unpin when archiving
  if (updates.isArchived === true) updates.isPinned = false;

  const result = await db
    .update(conversationParticipants)
    .set(updates)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    )
    .returning();

  if (result.length === 0) return error(res, "Conversation not found", 404);

  return ok(res, {
    conversationId,
    isPinned: result[0].isPinned,
    isMuted: result[0].isMuted,
    isArchived: result[0].isArchived,
  });
});

// PATCH /messaging/conversations/:id — rename a group conversation (owner only)
router.patch("/messaging/conversations/:id", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = renameConversationSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const userId = req.user!.userId;
  const conversationId = req.params.id;

  const [conv] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!conv) return error(res, "Conversation not found", 404);
  if (conv.type !== "group") return error(res, "Only group conversations can be renamed", 400);

  const [participant] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    );
  if (!participant) return error(res, "Not a participant", 403);
  if (participant.role !== "owner") {
    return error(res, "Only the group owner can rename it", 403);
  }

  const [updated] = await db
    .update(conversations)
    .set({ name: parsed.data.name })
    .where(eq(conversations.id, conversationId))
    .returning();

  // Broadcast the rename so other participants see it live
  broadcastToConversation(conversationId, {
    type: "conversation_updated",
    data: { conversationId, name: updated.name },
  });

  return ok(res, { conversationId, name: updated.name });
});

// DELETE /messaging/conversations/:id — leave (group) or hide (DM)
router.delete("/messaging/conversations/:id", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const conversationId = req.params.id;

  const [conv] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!conv) return error(res, "Conversation not found", 404);

  const [participant] = await db
    .select()
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    );
  if (!participant) return error(res, "Conversation not found", 404);

  if (conv.type === "group") {
    // Leave the group entirely
    await db
      .delete(conversationParticipants)
      .where(
        and(
          eq(conversationParticipants.conversationId, conversationId),
          eq(conversationParticipants.userId, userId),
        ),
      );

    // Look up the user so we can render a sensible system-message author
    const [me] = await db
      .select({
        username: users.username,
        firstName: users.firstName,
        lastName: users.lastName,
      })
      .from(users)
      .where(eq(users.id, userId));

    const senderName = me?.firstName || me?.username || `User ${userId}`;
    const sysContent = `${senderName} left the conversation`;
    const [sysMsg] = await db
      .insert(messages)
      .values({
        id: generateId(),
        conversationId,
        senderId: userId,
        content: sysContent,
        type: "system",
      })
      .returning();

    await db
      .update(conversations)
      .set({
        lastMessageAt: sysMsg.createdAt,
        lastMessagePreview: sysContent.substring(0, 100),
        messageCount: sql`${conversations.messageCount} + 1`,
      })
      .where(eq(conversations.id, conversationId));

    // Broadcast both the system message (for live conv list/preview update)
    // and the participant_left event (for member-list pruning).
    broadcastToConversation(conversationId, {
      type: "new_message",
      data: {
        ...sysMsg,
        senderUsername: me?.username || null,
        senderFirstName: me?.firstName || null,
        senderLastName: me?.lastName || null,
        senderAvatarUrl: null,
        replyCount: 0,
        reactions: {},
      },
    });
    broadcastToConversation(conversationId, {
      type: "participant_left",
      data: { conversationId, userId },
    });

    // Defense-in-depth: drop the leaving user's WS subscription so they
    // stop receiving live updates for this conversation immediately.
    forceUnsubscribeUserFromConversation(userId, conversationId);
  } else {
    // DM: just archive on the viewer's side
    await db
      .update(conversationParticipants)
      .set({ isArchived: true, isPinned: false })
      .where(
        and(
          eq(conversationParticipants.conversationId, conversationId),
          eq(conversationParticipants.userId, userId),
        ),
      );
  }

  return ok(res, { conversationId, action: conv.type === "group" ? "left" : "archived" });
});

// GET /messaging/recent-contacts — most-recently-messaged members (excluding self)
router.get("/messaging/recent-contacts", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const limit = Math.min(Number(req.query.limit) || 6, 20);

  // Find the most recent DM conversations the user participates in,
  // then surface the other participant.
  const dmConvs = await db
    .select({
      conversationId: conversations.id,
      lastMessageAt: conversations.lastMessageAt,
    })
    .from(conversationParticipants)
    .innerJoin(conversations, eq(conversationParticipants.conversationId, conversations.id))
    .where(
      and(
        eq(conversationParticipants.userId, userId),
        eq(conversations.type, "dm"),
      ),
    )
    .orderBy(desc(conversations.lastMessageAt))
    .limit(limit * 2);

  const blockedSet = await getBlockedUserIdsBi(userId);
  const contacts: Array<{ id: number; username: string; firstName: string | null; lastName: string | null; avatarUrl: string | null }> = [];
  const seen = new Set<number>();
  for (const c of dmConvs) {
    if (contacts.length >= limit) break;
    const others = await db
      .select({
        id: users.id,
        username: users.username,
        firstName: users.firstName,
        lastName: users.lastName,
        avatarUrl: userProfiles.avatarUrl,
      })
      .from(conversationParticipants)
      .innerJoin(users, eq(conversationParticipants.userId, users.id))
      .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
      .where(
        and(
          eq(conversationParticipants.conversationId, c.conversationId),
          ne(conversationParticipants.userId, userId),
        ),
      );
    for (const o of others) {
      if (seen.has(o.id)) continue;
      seen.add(o.id);
      // Apple App Review 1.2: hide blocked counterparts from contact pickers.
      if (blockedSet.has(o.id)) continue;
      contacts.push({ ...o, avatarUrl: await resolveMediaUrl(o.avatarUrl) });
      if (contacts.length >= limit) break;
    }
  }

  return ok(res, contacts);
});

// GET /messaging/suggested-contacts — members from shared topics, excluding existing DM partners
router.get("/messaging/suggested-contacts", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = req.user!.userId;
  const limit = Math.min(Number(req.query.limit) || 3, 10);

  // Topics the user belongs to
  const myTopics = await db
    .select({ topicId: topicMemberships.topicId })
    .from(topicMemberships)
    .where(eq(topicMemberships.userId, userId));

  if (myTopics.length === 0) return ok(res, []);

  // Members already in a DM with this user
  const myDmConvIdRows = await db
    .select({ conversationId: conversationParticipants.conversationId })
    .from(conversationParticipants)
    .innerJoin(conversations, eq(conversationParticipants.conversationId, conversations.id))
    .where(
      and(
        eq(conversationParticipants.userId, userId),
        eq(conversations.type, "dm"),
      ),
    );
  const myDmConvIds = myDmConvIdRows.map((r) => r.conversationId);
  const excluded = new Set<number>([userId]);
  if (myDmConvIds.length > 0) {
    const partners = await db
      .select({ userId: conversationParticipants.userId })
      .from(conversationParticipants)
      .where(inArray(conversationParticipants.conversationId, myDmConvIds));
    for (const p of partners) excluded.add(p.userId);
  }

  // Apple App Review 1.2: also exclude users blocked in either direction.
  const blockedSetSugg = await getBlockedUserIdsBi(userId);
  for (const id of blockedSetSugg) excluded.add(id);

  const candidates = await db
    .select({
      id: users.id,
      username: users.username,
      firstName: users.firstName,
      lastName: users.lastName,
      avatarUrl: userProfiles.avatarUrl,
      sharedTopics: sql<number>`count(distinct ${topicMemberships.topicId})::int`,
    })
    .from(topicMemberships)
    .innerJoin(users, eq(topicMemberships.userId, users.id))
    .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
    .where(inArray(topicMemberships.topicId, myTopics.map((t) => t.topicId)))
    .groupBy(users.id, users.username, users.firstName, users.lastName, userProfiles.avatarUrl)
    .orderBy(sql`count(distinct ${topicMemberships.topicId}) desc`)
    .limit(limit + excluded.size);

  const filtered = candidates.filter((c) => !excluded.has(c.id)).slice(0, limit);
  const resolved = await Promise.all(
    filtered.map(async (c) => ({ ...c, avatarUrl: await resolveMediaUrl(c.avatarUrl) })),
  );

  return ok(res, resolved);
});

// GET /messaging/presence?ids=1,2,3 — REST fallback for presence
router.get("/messaging/presence", requireAuth, requireActiveSubscription, async (req, res) => {
  const idsParam = String(req.query.ids || "");
  const ids = idsParam
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  const online = getOnlineUserIds(ids);
  return ok(res, { online });
});

const linkPreviewCache = new Map<string, { title: string | null; description: string | null; image: string | null; fetchedAt: number }>();
const LINK_PREVIEW_TTL = 3600000;

function isPrivateIP(ip: string): boolean {
  const lowerIp = ip.toLowerCase();

  if (lowerIp.startsWith("::ffff:")) {
    const mapped = lowerIp.slice(7);
    return isPrivateIP(mapped);
  }

  const parts = ip.split(".").map(Number);
  if (parts.length === 4 && parts.every((p) => !isNaN(p) && p >= 0 && p <= 255)) {
    if (parts[0] === 127) return true;
    if (parts[0] === 10) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] === 198 && parts[1] >= 18 && parts[1] <= 19) return true;
    if (parts[0] === 240) return true;
    if (parts[0] === 255 && parts[1] === 255 && parts[2] === 255 && parts[3] === 255) return true;
  }

  if (lowerIp === "::1" || lowerIp === "::" || lowerIp === "0000:0000:0000:0000:0000:0000:0000:0001") return true;
  if (lowerIp.startsWith("fc") || lowerIp.startsWith("fd")) return true;
  if (lowerIp.startsWith("fe80")) return true;
  if (lowerIp.startsWith("::ffff:0:")) return true;
  if (lowerIp.startsWith("64:ff9b::")) return true;
  if (lowerIp.startsWith("100::")) return true;
  if (lowerIp.startsWith("2001:db8:")) return true;
  if (lowerIp.startsWith("2001:0db8:")) return true;

  return false;
}

async function validateUrlSafety(targetUrl: string): Promise<string | null> {
  try {
    const parsed = new URL(targetUrl);
    if (!["http:", "https:"].includes(parsed.protocol)) return null;
    const hostname = parsed.hostname.toLowerCase();
    const blockedSuffixes = [".internal", ".local", ".localhost", ".corp", ".lan"];
    if (hostname === "localhost" || blockedSuffixes.some((s) => hostname.endsWith(s))) return null;
    if (isPrivateIP(hostname)) return null;

    const dns = await import("dns");
    const addresses = await dns.promises.resolve4(hostname).catch(() => [] as string[]);
    const addresses6 = await dns.promises.resolve6(hostname).catch(() => [] as string[]);
    const allAddresses = [...addresses, ...addresses6];
    if (allAddresses.length === 0) return null;
    if (allAddresses.some(isPrivateIP)) return null;
    // Return the first resolved safe address so callers can pin the connection to it,
    // eliminating the DNS-rebinding TOCTOU window between validation and the actual fetch.
    return addresses[0] ?? addresses6[0] ?? null;
  } catch {
    return null;
  }
}

interface PinnedResponse {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string, family: number) => void;

async function fetchWithPinnedIp(url: string, pinnedIp: string, signal: AbortSignal): Promise<PinnedResponse> {
  const parsed = new URL(url);
  const isHttps = parsed.protocol === "https:";
  const family: 4 | 6 = pinnedIp.includes(":") ? 6 : 4;

  // Build a lookup function that always dials the pre-validated IP, bypassing OS
  // DNS resolution at connection time and closing the DNS-rebinding TOCTOU window.
  const lookup = (_hostname: string, _opts: LookupOptions, callback: LookupCallback): void => {
    callback(null, pinnedIp, family);
  };

  const agentOptions: httpModule.AgentOptions = { lookup };
  const agent = isHttps
    ? new httpsModule.Agent(agentOptions as httpsModule.AgentOptions)
    : new httpModule.Agent(agentOptions);

  const transport: typeof httpModule | typeof httpsModule = isHttps ? httpsModule : httpModule;

  return new Promise<PinnedResponse>((resolve, reject) => {
    if (signal.aborted) { reject(new Error("Aborted")); return; }

    const options: httpModule.RequestOptions = {
      hostname: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : (isHttps ? 443 : 80),
      path: (parsed.pathname || "/") + parsed.search,
      method: "GET",
      headers: { "User-Agent": "Mozilla/5.0 (compatible; LinkPreview/1.0)" },
      agent,
    };

    const req = transport.request(options, (res) => {
      const statusCode = res.statusCode ?? 0;
      const rawHeaders = res.headers;
      const responseHeaders = {
        get: (name: string): string | null => {
          const val = rawHeaders[name.toLowerCase()];
          if (Array.isArray(val)) return val[0] ?? null;
          return (val as string | undefined) ?? null;
        },
      };

      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > 200000) req.destroy();
      });
      res.on("end", () => {
        resolve({
          status: statusCode,
          ok: statusCode >= 200 && statusCode < 300,
          headers: responseHeaders,
          text: async () => body,
        });
      });
      res.on("error", reject);
    });

    req.on("error", reject);
    signal.addEventListener("abort", () => { req.destroy(); reject(new Error("Aborted")); });
    req.end();
  });
}

function extractOgFromHtml(html: string, sourceUrl: string) {
  const getMetaContent = (property: string): string | null => {
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']*)["']`, "i"),
      new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${property}["']`, "i"),
    ];
    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match?.[1]) return match[1].trim();
    }
    return null;
  };

  const title = getMetaContent("og:title") || getMetaContent("twitter:title") || html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() || null;
  const description = getMetaContent("og:description") || getMetaContent("twitter:description") || getMetaContent("description") || null;
  let image = getMetaContent("og:image") || getMetaContent("twitter:image") || null;

  if (image && !image.startsWith("http")) {
    try {
      image = new URL(image, sourceUrl).href;
    } catch {
      image = null;
    }
  }

  return { title, description, image };
}

async function fetchAndExtractOg(targetUrl: string, originalUrl: string, pinnedIp: string, depth: number = 0): Promise<{ title: string | null; description: string | null; image: string | null } | null> {
  if (depth > 3) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    // Use the pre-validated pinned IP for the connection so the hostname is never
    // re-resolved by the network stack, closing the DNS-rebinding TOCTOU window.
    const response = await fetchWithPinnedIp(targetUrl, pinnedIp, controller.signal);
    clearTimeout(timeout);

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) return null;
      const redirectUrl = new URL(location, targetUrl).href;
      // Re-validate the redirect destination and obtain a new pinned IP for it.
      const redirectPinnedIp = await validateUrlSafety(redirectUrl);
      if (!redirectPinnedIp) return null;
      return fetchAndExtractOg(redirectUrl, originalUrl, redirectPinnedIp, depth + 1);
    }

    if (!response.ok) return null;
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("text/html")) return null;
    const contentLength = parseInt(response.headers.get("content-length") || "0", 10);
    if (contentLength > 2 * 1024 * 1024) return null;
    const html = (await response.text()).substring(0, 200000);
    return extractOgFromHtml(html, originalUrl);
  } catch {
    clearTimeout(timeout);
    return null;
  }
}

router.get("/messaging/link-preview", requireAuth, requireActiveSubscription, async (req, res) => {
  const url = req.query.url as string;
  if (!url) return error(res, "URL is required", 400);

  try {
    new URL(url);
  } catch {
    return error(res, "Invalid URL", 400);
  }

  const emptyPreview = { url, title: null, description: null, image: null };

  const cached = linkPreviewCache.get(url);
  if (cached && Date.now() - cached.fetchedAt < LINK_PREVIEW_TTL) {
    return ok(res, { url, title: cached.title, description: cached.description, image: cached.image });
  }

  try {
    const pinnedIp = await validateUrlSafety(url);
    if (!pinnedIp) return ok(res, emptyPreview);

    const result = await fetchAndExtractOg(url, url, pinnedIp);
    if (!result) return ok(res, emptyPreview);

    linkPreviewCache.set(url, { ...result, fetchedAt: Date.now() });

    if (linkPreviewCache.size > 500) {
      const oldest = Array.from(linkPreviewCache.entries())
        .sort((a, b) => a[1].fetchedAt - b[1].fetchedAt)
        .slice(0, 100);
      for (const [key] of oldest) {
        linkPreviewCache.delete(key);
      }
    }

    return ok(res, { url, ...result });
  } catch {
    return ok(res, emptyPreview);
  }
});

export default router;

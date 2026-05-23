import { Router, type IRouter } from "express";
import { eq, desc, and, sql, isNull, isNotNull, lt } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  streamSessions, breakoutSessions, cards, topics, users, appSettings,
  memberRoles, userRoleAssignments,
  type BreakoutAssignments, type StreamEndedBy,
} from "@workspace/db/schema";
import { requireAuth, requireAuthWithQueryToken, requireRole } from "../shared/auth";
import { requireActiveSubscription } from "../shared/subscription-gate";
import { ok, error, generateId } from "../shared/utils";
import { parsePaginationParams, buildPaginatedResponse } from "../shared/pagination";
import { z } from "zod";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { createNotification } from "../shared/notifications";
import { isR2Configured, getRecordingPlaybackUrl, normalizeR2Key, getR2Bucket, resolveR2Key, listR2Objects, downloadR2Object } from "../lib/r2";
import { sendRecordingReadyEmail } from "../services/email";

const router: IRouter = Router();

const STALE_SESSION_HOURS = 4;
export const REAPER_GRACE_MINUTES = 2;

async function getHmsSettings() {
  const [settings] = await db.select().from(appSettings).limit(1);
  return settings;
}

function isSessionStale(startedAt: Date, viewerCount: number): boolean {
  const ageMs = Date.now() - startedAt.getTime();
  const ageHours = ageMs / (1000 * 60 * 60);
  return ageHours >= STALE_SESSION_HOURS && viewerCount === 0;
}

function isPastReaperGrace(startedAt: Date): boolean {
  const ageMs = Date.now() - startedAt.getTime();
  return ageMs >= REAPER_GRACE_MINUTES * 60 * 1000;
}

/**
 * Asks 100ms whether a room currently has any peers.
 * Returns:
 *   true  — room is confirmed empty (peers.length === 0, or 100ms returned 404 meaning the room was already torn down)
 *   false — room has at least one peer
 *   null  — could not reach 100ms (network error, 5xx, etc). Caller should NOT close the session on `null`.
 */
export async function isRoomEmptyOnHms(
  roomId: string,
  accessKey: string,
  secret: string,
): Promise<boolean | null> {
  try {
    const token = generateHmsManagementToken(accessKey, secret);
    const res = await fetch(`https://api.100ms.live/v2/active-rooms/${roomId}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    });
    if (res.status === 404) return true;
    if (!res.ok) return null;
    const body = (await res.json()) as { peers?: unknown[] };
    return Array.isArray(body.peers) ? body.peers.length === 0 : null;
  } catch {
    return null;
  }
}

/**
 * Atomically closes a stream session if it's still open. Returns true if this
 * call performed the close, false if it was already closed by another path
 * (webhook, host-end, prior reaper sweep). Callers should treat `false` as
 * "no-op, somebody beat us to it".
 */
async function endStaleSession(
  sessionId: number,
  cardId: string | null,
  executor: typeof db = db,
  endedBy: StreamEndedBy = "stale_4h",
): Promise<boolean> {
  const now = new Date();

  const closed = await executor
    .update(streamSessions)
    .set({ endedAt: now, endedBy })
    .where(
      and(
        eq(streamSessions.id, sessionId),
        isNull(streamSessions.endedAt),
      ),
    )
    .returning({ id: streamSessions.id });

  if (closed.length === 0) return false;

  await executor
    .update(breakoutSessions)
    .set({ endedAt: now })
    .where(
      and(
        eq(breakoutSessions.streamSessionId, sessionId),
        isNull(breakoutSessions.endedAt),
      ),
    );

  if (cardId) {
    await executor
      .update(cards)
      .set({ metadata: { isLive: false } })
      .where(eq(cards.id, cardId));
  }

  return true;
}

async function userHasGoLive(userId: number, userRole: string): Promise<boolean> {
  if (userRole === "admin") return true;

  const assignments = await db
    .select({ capabilities: memberRoles.capabilities })
    .from(userRoleAssignments)
    .innerJoin(memberRoles, eq(userRoleAssignments.roleId, memberRoles.id))
    .where(
      and(
        eq(userRoleAssignments.userId, userId),
        eq(userRoleAssignments.isActive, true),
        eq(memberRoles.isActive, true),
      ),
    );

  return assignments.some(
    (a) => a.capabilities && a.capabilities.includes("go_live"),
  );
}

function generateHmsToken(
  accessKey: string,
  secret: string,
  roomId: string,
  userId: string,
  role: "host" | "guest",
) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    access_key: accessKey,
    room_id: roomId,
    user_id: userId,
    role,
    type: "app",
    version: 2,
    iat: now,
    exp: now + 86400,
    jti: crypto.randomUUID(),
  };
  return jwt.sign(payload, secret, { algorithm: "HS256" });
}

const startStreamSchema = z.object({
  title: z.string().min(1).max(200),
  topicId: z.string().optional(),
});

router.post(
  "/streaming/start",
  requireAuth,
  requireActiveSubscription,
  async (req, res) => {
    const parsed = startStreamSchema.safeParse(req.body);
    if (!parsed.success) return error(res, parsed.error.errors[0].message);

    const canGoLive = await userHasGoLive(req.user!.userId, req.user!.role);
    if (!canGoLive)
      return error(res, "You do not have permission to go live", 403);

    const settings = await getHmsSettings();
    const hasRoomCodes = !!(settings?.hmsRoomCodeHost && settings?.hmsRoomCodeGuest);
    const hasLegacyKeys = !!(settings?.hmsAccessKey && settings?.hmsSecret && settings?.hmsRoomId);
    if (!hasRoomCodes && !hasLegacyKeys)
      return error(res, "HMS streaming is not configured. Set room codes in Admin → Streaming.", 400);

    let feedTopicId = parsed.data.topicId;
    if (!feedTopicId) {
      const [generalTopic] = await db
        .select()
        .from(topics)
        .where(eq(topics.slug, "general"))
        .limit(1);
      feedTopicId = generalTopic?.id;
      if (!feedTopicId) {
        const [anyTopic] = await db.select().from(topics).limit(1);
        feedTopicId = anyTopic?.id;
      }
      if (!feedTopicId) return error(res, "No topic found for stream card");
    }

    const cardId = generateId();

    // Pre-transaction HMS reclaim check. We do the network call OUTSIDE the
    // DB transaction to avoid holding row locks during a remote round-trip.
    // endStaleSession is idempotent (no-op if the row was already closed).
    const [preExisting] = await db
      .select({
        id: streamSessions.id,
        cardId: streamSessions.cardId,
        startedAt: streamSessions.startedAt,
        viewerCount: streamSessions.viewerCount,
      })
      .from(streamSessions)
      .where(isNull(streamSessions.endedAt))
      .limit(1);

    if (
      preExisting &&
      !isSessionStale(preExisting.startedAt, preExisting.viewerCount) &&
      preExisting.viewerCount === 0 &&
      isPastReaperGrace(preExisting.startedAt) &&
      settings?.hmsAccessKey &&
      settings?.hmsSecret &&
      settings?.hmsRoomId
    ) {
      const empty = await isRoomEmptyOnHms(
        settings.hmsRoomId,
        settings.hmsAccessKey,
        settings.hmsSecret,
      );
      if (empty === true) {
        await endStaleSession(preExisting.id, preExisting.cardId);
      }
    }

    try {
      await db.transaction(async (tx) => {
        const existing = await tx
          .select({
            id: streamSessions.id,
            cardId: streamSessions.cardId,
            startedAt: streamSessions.startedAt,
            viewerCount: streamSessions.viewerCount,
          })
          .from(streamSessions)
          .where(isNull(streamSessions.endedAt))
          .limit(1);

        if (existing.length > 0) {
          const stale = existing[0];
          if (isSessionStale(stale.startedAt, stale.viewerCount)) {
            await endStaleSession(stale.id, stale.cardId, tx);
          } else {
            throw new Error("STREAM_ALREADY_LIVE");
          }
        }

        await tx.insert(cards).values({
          id: cardId,
          topicId: feedTopicId,
          authorId: req.user!.userId,
          type: "live_stream",
          title: parsed.data.title,
          content: `Live stream: ${parsed.data.title}`,
          status: "published",
          visibility: "members",
          metadata: { isLive: true },
        });

        await tx
          .insert(streamSessions)
          .values({
            cardId,
            startedBy: req.user!.userId,
          });
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === "STREAM_ALREADY_LIVE") {
        return error(res, "A stream is already live", 409);
      }
      throw err;
    }

    const [session] = await db
      .select()
      .from(streamSessions)
      .where(eq(streamSessions.cardId, cardId))
      .limit(1);

    let hostToken: string | null = null;
    if (hasLegacyKeys) {
      hostToken = generateHmsToken(
        settings!.hmsAccessKey!,
        settings!.hmsSecret!,
        settings!.hmsRoomId!,
        String(req.user!.userId),
        "host",
      );
    }

    const [streamer] = await db.select({ username: users.username, firstName: users.firstName, lastName: users.lastName }).from(users).where(eq(users.id, req.user!.userId)).limit(1);
    const streamerName = streamer?.firstName ? `${streamer.firstName} ${streamer.lastName || ""}`.trim() : streamer?.username || "Someone";

    const activeUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.isActive, true),
          eq(users.signupStatus, "active"),
          isNull(users.deletedAt),
          isNull(users.bannedAt),
          sql`${users.id} != ${req.user!.userId}`,
        ),
      );

    const BATCH_SIZE = 50;
    for (let i = 0; i < activeUsers.length; i += BATCH_SIZE) {
      const batch = activeUsers.slice(i, i + BATCH_SIZE);
      await Promise.allSettled(
        batch.map((u) =>
          createNotification({
            userId: u.id,
            type: "live_stream",
            title: `${streamerName} is live: ${parsed.data.title}`,
            body: `A live stream has started: ${parsed.data.title}`,
            relatedId: cardId,
            relatedType: "card",
            actorId: req.user!.userId,
          })
        )
      );
    }

    ok(res, { session, hostToken, cardId }, 201);
  },
);

router.get("/streaming/token", requireAuth, requireActiveSubscription, async (req, res) => {
  const settings = await getHmsSettings();
  if (!settings?.hmsAccessKey || !settings?.hmsSecret || !settings?.hmsRoomId)
    return error(res, "HMS streaming is not configured", 400);

  const [activeSession] = await db
    .select()
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt))
    .limit(1);

  if (!activeSession) return error(res, "No active stream", 404);

  const isHost = activeSession.startedBy === req.user!.userId;
  const role = isHost ? "host" : "guest";

  const token = generateHmsToken(
    settings.hmsAccessKey,
    settings.hmsSecret,
    settings.hmsRoomId,
    String(req.user!.userId),
    role,
  );

  ok(res, { token, role, session: activeSession });
});

router.post("/streaming/end", requireAuth, requireActiveSubscription, async (req, res) => {
  const [activeSession] = await db
    .select()
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt))
    .limit(1);

  if (!activeSession) return error(res, "No active stream", 404);

  if (
    activeSession.startedBy !== req.user!.userId &&
    req.user!.role !== "admin"
  )
    return error(res, "Only the host or admin can end the stream", 403);

  await db
    .update(breakoutSessions)
    .set({ endedAt: new Date() })
    .where(
      and(
        eq(breakoutSessions.streamSessionId, activeSession.id),
        isNull(breakoutSessions.endedAt),
      ),
    );

  const endedBy: StreamEndedBy =
    activeSession.startedBy === req.user!.userId ? "host" : "admin";

  const [updated] = await db
    .update(streamSessions)
    .set({ endedAt: new Date(), endedBy })
    .where(
      and(
        eq(streamSessions.id, activeSession.id),
        isNull(streamSessions.endedAt),
      ),
    )
    .returning();

  if (updated && activeSession.cardId) {
    await db
      .update(cards)
      .set({ metadata: { isLive: false } })
      .where(eq(cards.id, activeSession.cardId));
  }

  // Force-close the 100ms room session server-side so the next stream always
  // gets a fresh 100ms session ID. Without this, 100ms keeps the room "active"
  // for a grace period (~40 s) after the last peer leaves. If another stream
  // starts within that window it joins the same 100ms session, and
  // beam.recording.success only fires once — so only the first DB session gets
  // a recording URL; every subsequent one is silently skipped.
  // Note: DELETE /active-rooms/{id} ends the active SESSION only — the room
  // itself (room codes, template, settings) is untouched and immediately ready
  // for the next stream. Best-effort: we always return 200 to the client even
  // if the 100ms call fails (room already empty, 100ms unreachable, etc.).
  void (async () => {
    try {
      const hmsSettings = await getHmsSettings();
      if (hmsSettings?.hmsAccessKey && hmsSettings?.hmsSecret && hmsSettings?.hmsRoomId) {
        await hmsApiCall(
          "DELETE",
          `/active-rooms/${hmsSettings.hmsRoomId}`,
          hmsSettings.hmsAccessKey,
          hmsSettings.hmsSecret,
        );
        console.log("[streaming] force-closed 100ms active room session", {
          sessionId: activeSession.id,
          roomId: hmsSettings.hmsRoomId,
        });
      }
    } catch (err) {
      // Non-fatal — room may already be empty/closed (404) or 100ms unreachable.
      console.warn("[streaming] force-close 100ms room non-fatal:", err instanceof Error ? err.message : err);
    }
  })();

  ok(res, updated ?? activeSession);
});

router.get("/streaming/status", requireAuth, requireActiveSubscription, async (_req, res) => {
  const [activeSession] = await db
    .select({
      id: streamSessions.id,
      cardId: streamSessions.cardId,
      startedBy: streamSessions.startedBy,
      viewerCount: streamSessions.viewerCount,
      peakViewers: streamSessions.peakViewers,
      startedAt: streamSessions.startedAt,
      hostFirstName: users.firstName,
      hostLastName: users.lastName,
    })
    .from(streamSessions)
    .leftJoin(users, eq(streamSessions.startedBy, users.id))
    .where(isNull(streamSessions.endedAt))
    .limit(1);

  if (activeSession && isSessionStale(activeSession.startedAt, activeSession.viewerCount)) {
    await endStaleSession(activeSession.id, activeSession.cardId);
    return ok(res, { isLive: false, session: null });
  }

  if (
    activeSession &&
    activeSession.viewerCount === 0 &&
    isPastReaperGrace(activeSession.startedAt)
  ) {
    const settings = await getHmsSettings();
    if (settings?.hmsAccessKey && settings?.hmsSecret && settings?.hmsRoomId) {
      const empty = await isRoomEmptyOnHms(
        settings.hmsRoomId,
        settings.hmsAccessKey,
        settings.hmsSecret,
      );
      if (empty === true) {
        await endStaleSession(activeSession.id, activeSession.cardId);
        return ok(res, { isLive: false, session: null });
      }
    }
  }

  const session = activeSession
    ? {
        id: activeSession.id,
        cardId: activeSession.cardId,
        viewerCount: activeSession.viewerCount,
        peakViewers: activeSession.peakViewers,
        startedAt: activeSession.startedAt,
        hostName: [activeSession.hostFirstName, activeSession.hostLastName].filter(Boolean).join(" ") || "Host",
      }
    : null;

  ok(res, { isLive: !!activeSession, session });
});

router.get(
  "/streaming/sessions",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const { limit, cursor } = parsePaginationParams(req.query);

    const conditions = [];
    if (cursor) {
      conditions.push(lt(streamSessions.startedAt, new Date(cursor)));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const rows = await db
      .select({
        id: streamSessions.id,
        cardId: streamSessions.cardId,
        startedBy: streamSessions.startedBy,
        viewerCount: streamSessions.viewerCount,
        peakViewers: streamSessions.peakViewers,
        recordingUrl: streamSessions.recordingUrl,
        startedAt: streamSessions.startedAt,
        endedAt: streamSessions.endedAt,
        endedBy: streamSessions.endedBy,
        breakoutCount: streamSessions.breakoutCount,
        hostFirstName: users.firstName,
        hostLastName: users.lastName,
        hostEmail: users.email,
      })
      .from(streamSessions)
      .leftJoin(users, eq(streamSessions.startedBy, users.id))
      .where(whereClause)
      .orderBy(desc(streamSessions.startedAt))
      .limit(limit + 1);

    const mapped = rows.map((r) => ({
      ...r,
      hostName: [r.hostFirstName, r.hostLastName].filter(Boolean).join(" ") || r.hostEmail,
    }));
    return res.json(buildPaginatedResponse(mapped, limit, (r) => r.startedAt!.toISOString()));
  },
);

router.get(
  "/streaming/health",
  requireAuth,
  requireRole("admin"),
  async (_req, res) => {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const rows = await db
      .select({ endedBy: streamSessions.endedBy })
      .from(streamSessions)
      .where(
        and(
          isNotNull(streamSessions.endedAt),
          sql`${streamSessions.endedAt} >= ${cutoff}`,
        ),
      );
    let reaperClosures = 0;
    let staleClosures = 0;
    for (const r of rows) {
      if (r.endedBy === "reaper") reaperClosures++;
      else if (r.endedBy === "stale_4h") staleClosures++;
    }
    ok(res, {
      reaperClosuresLast24h: reaperClosures,
      staleClosuresLast24h: staleClosures,
      webhookSuspect: reaperClosures > 0 || staleClosures > 0,
    });
  },
);

router.get(
  "/streaming/sessions/:sessionId/breakouts",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const sessionId = parseInt(req.params.sessionId);
    if (isNaN(sessionId)) return error(res, "Invalid session ID");

    const breakouts = await db
      .select({
        id: breakoutSessions.id,
        groupCount: breakoutSessions.groupCount,
        assignments: breakoutSessions.assignments,
        startedAt: breakoutSessions.startedAt,
        endedAt: breakoutSessions.endedAt,
      })
      .from(breakoutSessions)
      .where(eq(breakoutSessions.streamSessionId, sessionId))
      .orderBy(desc(breakoutSessions.startedAt));

    const mapped = breakouts.map((b) => {
      const assignData = b.assignments as BreakoutAssignments | null;
      const groupSizes: Record<string, number> = {};
      if (assignData?.groups) {
        for (const [key, val] of Object.entries(assignData.groups)) {
          groupSizes[key] = val.length;
        }
      }
      const durationMs = b.endedAt
        ? new Date(b.endedAt).getTime() - new Date(b.startedAt!).getTime()
        : null;
      return {
        id: b.id,
        groupCount: b.groupCount,
        groupSizes,
        startedAt: b.startedAt,
        endedAt: b.endedAt,
        durationMs,
      };
    });

    ok(res, mapped);
  },
);

router.get("/streaming/room-code", requireAuth, requireActiveSubscription, async (req, res) => {
  const settings = await getHmsSettings();
  if (!settings?.hmsRoomCodeHost || !settings?.hmsRoomCodeGuest)
    return error(res, "Streaming room codes are not configured", 400);

  const canGoLive = await userHasGoLive(req.user!.userId, req.user!.role);

  const [activeSession] = await db
    .select()
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt))
    .limit(1);

  const isHost = activeSession
    ? activeSession.startedBy === req.user!.userId
    : canGoLive;

  const roomCode = isHost
    ? settings.hmsRoomCodeHost
    : settings.hmsRoomCodeGuest;

  ok(res, {
    roomCode,
    role: isHost ? "host" : "guest",
    canGoLive,
    isLive: !!activeSession,
    session: activeSession || null,
  });
});

router.get("/streaming/breakout/peers", requireAuth, requireActiveSubscription, async (req, res) => {
  const [activeSession] = await db
    .select()
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt))
    .limit(1);
  if (!activeSession) return error(res, "No active stream", 404);

  const isStreamHost = activeSession.startedBy === req.user!.userId;
  const isAdmin = req.user!.role === "admin";
  if (!isStreamHost && !isAdmin)
    return error(res, "Only the stream host or an admin can fetch peers", 403);

  const settings = await getHmsSettings();
  if (!settings?.hmsAccessKey || !settings?.hmsSecret || !settings?.hmsRoomId)
    return error(res, "HMS credentials required", 400);

  try {
    const roomData = await hmsApiCall(
      "GET",
      `/active-rooms/${settings.hmsRoomId}`,
      settings.hmsAccessKey,
      settings.hmsSecret,
    );
    const peers: Array<{ id: string; name: string; role: string; user_id?: string }> = roomData.peers || [];
    const guests = peers
      .filter((p) => p.role === "guest")
      .map((p) => ({ id: p.id, name: p.name, userId: p.user_id || null }));
    ok(res, { peers: guests });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return error(res, `Failed to fetch peers: ${msg}`, 502);
  }
});

function generateHmsManagementToken(accessKey: string, secret: string) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    access_key: accessKey,
    type: "management",
    version: 2,
    iat: now,
    exp: now + 86400,
    jti: crypto.randomUUID(),
  };
  return jwt.sign(payload, secret, { algorithm: "HS256" });
}

async function hmsApiCall(
  method: string,
  path: string,
  accessKey: string,
  secret: string,
  body?: unknown,
) {
  const token = generateHmsManagementToken(accessKey, secret);
  const res = await fetch(`https://api.100ms.live/v2${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HMS API error (${res.status}): ${text}`);
  }
  return res.json();
}

/**
 * Persist 100ms post-call AI artefacts (transcription, summary) onto the
 * matching stream session. The webhook payload structure varies a little by
 * event type, so we normalise everything into the same shape and merge in.
 *
 * Matching strategy: we save the 100ms `session_id` once we see the first
 * AI event, then use that to resolve subsequent events. If we don't have a
 * link yet, we fall back to "the most recent ended session that doesn't have
 * a summary yet" — same pattern used for `beam.recording.success`.
 */
/** Narrowing helpers used to walk untyped 100ms webhook payloads without `any`. */
function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
function asObject(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

async function applyHmsAiArtefact(
  type: string,
  data: Record<string, unknown>,
): Promise<void> {
  const sessionObj = asObject(data.session);
  const hmsSessionId = asString(data.session_id) ?? asString(sessionObj?.id);

  let target: { id: number } | undefined;
  if (hmsSessionId) {
    // Strict path: 100ms gave us a session id. Match exactly. If we don't
    // have a row bound yet, attach to the most recent ended session that
    // (a) has no hmsSessionId yet, (b) ended within the last 24h, and
    // (c) has no summary yet. This prevents AI artefacts from clobbering an
    // unrelated older recording when events arrive out of order.
    const [byId] = await db
      .select({ id: streamSessions.id })
      .from(streamSessions)
      .where(eq(streamSessions.hmsSessionId, hmsSessionId))
      .limit(1);
    target = byId;
    if (!target) {
      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const [recent] = await db
        .select({ id: streamSessions.id })
        .from(streamSessions)
        .where(
          and(
            isNotNull(streamSessions.endedAt),
            isNull(streamSessions.hmsSessionId),
            isNull(streamSessions.summaryText),
            sql`${streamSessions.endedAt} >= ${cutoff}`,
          ),
        )
        .orderBy(desc(streamSessions.endedAt))
        .limit(1);
      target = recent;
    }
  }
  // If hmsSessionId is missing entirely, we have no safe way to match — log
  // and skip rather than risk clobbering the wrong session.
  if (!target) {
    console.warn("[hms-webhook] no matching session for AI artefact", { type, hmsSessionId });
    return;
  }

  const updates: Record<string, unknown> = {};
  if (hmsSessionId) updates.hmsSessionId = hmsSessionId;

  // Transcript URL — usually a presigned S3-style URL valid 24h.
  // Prefer the .txt variant when available since we ingest it as plain
  // text below; fall back to JSON / generic if .txt isn't given.
  const transcription = asObject(data.transcription);
  const transcriptUrl =
    asString(data.transcript_txt_presigned_url) ??
    asString(data.transcript_json_presigned_url) ??
    asString(transcription?.url);
  if (transcriptUrl) updates.transcriptUrl = transcriptUrl;

  // Task #273: ingest the transcript body so Past Streams can search and
  // render it without re-fetching every page load. We do this inline
  // (not deferred) so the same UPDATE writes both the URL and the text;
  // the search-vector trigger then indexes the text in one go. Failures
  // are logged but never break webhook processing — transcript is a
  // nice-to-have, not a must-have.
  if (transcriptUrl) {
    const fetched = await fetchTranscriptText(transcriptUrl);
    if (fetched) updates.transcriptText = fetched;
  }
  // Inline transcript text from richer payload variants (some 100ms
  // events embed the full transcript directly under `transcription.text`
  // or `data.transcript_text`).
  const inlineTranscript =
    asString(transcription?.text) ?? asString(data.transcript_text);
  if (inlineTranscript && !updates.transcriptText) {
    updates.transcriptText = inlineTranscript.slice(0, MAX_TRANSCRIPT_BYTES);
  }

  // Summary text + structured insights. 100ms ships these either nested
  // under `summary` or flat on the event payload depending on the variant.
  // As of 2026-05 the Recording Assets summary is a `sections` array:
  //   { sections: [{ title: "Short Summary", paragraph: "..." },
  //                { title: "Key Points Discussed", bullets: [...] }, ...] }
  // We parse both the sections array AND the legacy flat fields.
  const summary = asObject(data.summary) ?? data;

  let summaryText =
    asString(summary.short_summary) ??
    asString(summary.text) ??
    asString(data.summary_text);

  let keyTopics = extractStringArray(
    summary.key_topics ?? summary.topics ?? data.key_topics,
  );

  let actionItems = extractStringArray(
    summary.action_items ?? summary.actions ?? data.action_items,
  );

  // Parse the 100ms sections-format summary (Recording Assets style).
  const sectionsSource = Array.isArray(summary.sections)
    ? summary.sections
    : Array.isArray(data.sections)
      ? data.sections
      : null;
  if (sectionsSource) {
    const sectionTitles: string[] = [];
    for (const section of sectionsSource) {
      const s = asObject(section);
      if (!s) continue;
      const rawTitle = asString(s.title) ?? "";
      const title = rawTitle.toLowerCase();
      sectionTitles.push(rawTitle);

      const para = asString(s.paragraph) ?? asString(s.summary) ?? asString(s.text);
      const bullets = extractStringArray(s.bullets ?? s.points ?? s.items);

      if (title.includes("short summary") || title.includes("overview") || title.includes("summary")) {
        if (para && !summaryText) summaryText = para;
        if (!para && bullets.length > 0 && !summaryText) summaryText = bullets.join(" ");
      } else if (title.includes("key point") || title.includes("agenda") || title.includes("topic") || title.includes("discussed")) {
        if (bullets.length > 0 && keyTopics.length === 0) keyTopics = bullets;
      } else if (title.includes("action item") || title.includes("follow up") || title.includes("next step") || title.includes("follow-up")) {
        if (bullets.length > 0 && actionItems.length === 0) actionItems = bullets;
      }
    }

    // If none of the title patterns matched but we have sections with
    // paragraphs, use the first paragraph as the summary text. This
    // handles section titles we didn't anticipate.
    if (!summaryText && sectionsSource.length > 0) {
      for (const section of sectionsSource) {
        const s = asObject(section);
        if (!s) continue;
        const para = asString(s.paragraph) ?? asString(s.summary) ?? asString(s.text);
        if (para) { summaryText = para; break; }
      }
    }

    console.log("[hms-webhook] parsed sections summary", {
      type,
      sectionTitles,
      hasSummaryText: !!summaryText,
      keyTopicsCount: keyTopics.length,
      actionItemsCount: actionItems.length,
    });
  }

  if (summaryText) updates.summaryText = summaryText;
  if (keyTopics.length > 0) updates.keyTopics = keyTopics;
  if (actionItems.length > 0) updates.actionItems = actionItems;

  if (Object.keys(updates).length === 0) {
    console.warn("[hms-webhook] AI event had no usable fields", { type });
    return;
  }

  await db.update(streamSessions).set(updates).where(eq(streamSessions.id, target.id));

  // Task #273: if this AI artefact carried a summary OR a transcript and
  // the recording URL is already on file, try to post the deferred feed
  // teaser card. The helper is idempotent and double-checks ALL gating
  // conditions internally, so calling it on either signal is safe.
  if (
    (typeof updates.summaryText === "string" && updates.summaryText.length > 0) ||
    (typeof updates.transcriptText === "string" && updates.transcriptText.length > 0)
  ) {
    await tryPostRecordingTeaser(target.id);
  }
}

/**
 * Hard cap on transcript text we keep in the DB. ~5 MB is generous (a
 * 1-hour stream transcribed at 150 wpm is ~50 kB), but protects against
 * pathological 100ms payloads. Past this we truncate so the search
 * vector trigger doesn't choke on a multi-MB to_tsvector call.
 */
const MAX_TRANSCRIPT_BYTES = 5 * 1024 * 1024;

/**
 * Fetch a transcript .txt body from a 100ms presigned URL. Returns null
 * (never throws) on any failure so webhook processing never aborts on a
 * transcript hiccup. 10s timeout matches the rest of the webhook's
 * remote-call budget.
 */
async function fetchTranscriptText(url: string): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    let res: Response;
    try {
      res = await fetch(url, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      console.warn("[hms-webhook] transcript fetch non-OK", {
        status: res.status,
      });
      return null;
    }
    const text = await res.text();
    if (!text) return null;
    return text.length > MAX_TRANSCRIPT_BYTES
      ? text.slice(0, MAX_TRANSCRIPT_BYTES)
      : text;
  } catch (err) {
    console.warn("[hms-webhook] transcript fetch failed:", err);
    return null;
  }
}

/**
 * Task #273: post a single "New recording" teaser card to the feed once a
 * stream's recording is fully processed. "Fully processed" means BOTH the
 * R2/presigned recording URL and the AI summary have landed on the
 * `streamSessions` row.
 *
 * Idempotency: we check for an existing recording-teaser card whose
 * `metadata.streamSessionId` matches and bail out if one is already
 * published. Without this, the two callers (recording.success and the
 * summary event) would each post a card depending on arrival order.
 *
 * The teaser intentionally does NOT include `mediaUrls` — the spec calls for
 * "no embedded video player anywhere in the feed". Past Streams is the only
 * playback surface. The client renders a "Watch in Past Streams" CTA
 * keyed off `metadata.streamSessionId`.
 */
async function tryPostRecordingTeaser(sessionId: number): Promise<void> {
  try {
    // Race-proof: wrap the read-then-write in a transaction guarded by a
    // Postgres transaction-scoped advisory lock keyed on the sessionId.
    // 100ms can deliver `beam.recording.success` and `summary.success`
    // concurrently; without this, both branches could pass the existence
    // check before either INSERT commits and we'd publish duplicate cards.
    // The lock is automatically released at COMMIT/ROLLBACK.
    await db.transaction(async (tx) => {
      // Namespace the lock so it cannot collide with other advisory locks
      // elsewhere in the codebase. The first arg is an arbitrary 32-bit
      // namespace constant; the second is the session id.
      await tx.execute(sql`select pg_advisory_xact_lock(${0x10010273}, ${sessionId})`);

      const [session] = await tx
        .select()
        .from(streamSessions)
        .where(eq(streamSessions.id, sessionId))
        .limit(1);
      if (!session) return;
      // Readiness gate (revised after #273): the only hard requirement is a
      // playable recording URL. Summary + transcript arrive 5+ minutes later
      // (per 100ms docs: "minimum 5 minutes + 20% of recording duration"),
      // and gating the teaser on them meant no card ever appeared in the
      // immediate-post-call window. Now we post the teaser as soon as the
      // recording URL lands and BACKFILL the card's content + metadata when
      // the AI artefacts arrive (idempotent path below).
      if (!session.recordingUrl) return;
      if (!session.cardId) return;

      const [streamCard] = await tx
        .select()
        .from(cards)
        .where(eq(cards.id, session.cardId))
        .limit(1);
      if (!streamCard) return;

      const startedAt = session.startedAt;
      const endedAt = session.endedAt ?? new Date();
      const durationMs = endedAt.getTime() - startedAt.getTime();
      // Body is the AI summary when available; otherwise a minimal stub
      // that the backfill path will replace once summary.success lands.
      const body = session.summaryText ?? "Recording available — summary processing.";

      // Idempotent guard: bail if we already posted a teaser for this
      // session. We match on metadata.streamSessionId rather than a
      // separate column so the schema stays unchanged. The advisory lock
      // above guarantees this read sees any concurrent insert.
      const [existing] = await tx
        .select({ id: cards.id, content: cards.content })
        .from(cards)
        .where(
          and(
            eq(cards.type, "recording"),
            sql`${cards.metadata}->>'streamSessionId' = ${String(sessionId)}`,
            sql`${cards.metadata}->>'isTeaser' = 'true'`,
          ),
        )
        .limit(1);
      if (existing) {
        // Backfill: AI artefacts that arrive after the initial recording
        // teaser was posted refresh the card's body so the feed shows the
        // real summary instead of the stub. Skip if nothing changed.
        if (session.summaryText && existing.content !== session.summaryText) {
          await tx
            .update(cards)
            .set({ content: session.summaryText })
            .where(eq(cards.id, existing.id));
          console.log("[hms-webhook] backfilled recording teaser", {
            cardId: existing.id,
            sessionId: session.id,
          });
        }
        return;
      }

      const recordingCardId = generateId();
      await tx.insert(cards).values({
        id: recordingCardId,
        topicId: streamCard.topicId,
        authorId: streamCard.authorId,
        type: "recording",
        title: `New recording: ${streamCard.title || "Live Stream"}`,
        // The summary doubles as the card's body so the feed shows useful
        // context without a click-through. Past Streams renders the full
        // summary + key topics + transcript.
        content: body,
        mediaUrls: [],
        status: "published",
        visibility: "members",
        metadata: {
          isTeaser: true,
          streamSessionId: session.id,
          durationMs,
        },
      });
      console.log("[hms-webhook] posted recording teaser", {
        cardId: recordingCardId,
        sessionId: session.id,
        hasSummary: !!session.summaryText,
      });

      // Fire-and-forget admin email so the webhook stays fast and 100ms
      // doesn't retry on email hiccups. Scheduled inside the transaction
      // for code locality, but the actual send runs after commit returns.
      void notifyAdminRecordingReady(session.id).catch((err) => {
        console.error("[hms-webhook] failed to send recording-ready email:", err);
      });
    });
  } catch (err) {
    console.error("[hms-webhook] tryPostRecordingTeaser failed:", err);
  }
}

function extractStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed) out.push(trimmed);
    } else if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const text =
        (typeof obj.text === "string" && obj.text) ||
        (typeof obj.title === "string" && obj.title) ||
        (typeof obj.name === "string" && obj.name) ||
        (typeof obj.topic === "string" && obj.topic) ||
        (typeof obj.action === "string" && obj.action) ||
        "";
      const trimmed = text.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

const breakoutStartSchema = z.object({
  groupCount: z.number().int().min(2).max(6),
  method: z.enum(["random", "manual"]).default("random"),
  manualAssignments: z.record(z.array(z.string())).optional(),
});

router.post("/streaming/breakout/start", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = breakoutStartSchema.safeParse(req.body);
  if (!parsed.success) return error(res, parsed.error.errors[0].message);

  const settings = await getHmsSettings();
  if (!settings?.hmsAccessKey || !settings?.hmsSecret || !settings?.hmsRoomId)
    return error(res, "HMS Access Key, Secret, and Room ID are required for breakout rooms. Configure them in Admin → Streaming → Advanced Settings.", 400);

  const breakoutCodes = (settings.hmsBreakoutRoomCodes as string[]) || [];
  if (breakoutCodes.length < parsed.data.groupCount)
    return error(res, `Only ${breakoutCodes.length} breakout room codes configured, but ${parsed.data.groupCount} groups requested. Add more codes in Admin → Streaming.`, 400);

  const [activeSession] = await db
    .select()
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt))
    .limit(1);
  if (!activeSession) return error(res, "No active stream", 404);

  const isStreamHost = activeSession.startedBy === req.user!.userId;
  const isAdmin = req.user!.role === "admin";
  if (!isStreamHost && !isAdmin)
    return error(res, "Only the stream host or an admin can start breakout rooms", 403);

  const [existingBreakout] = await db
    .select()
    .from(breakoutSessions)
    .where(
      and(
        eq(breakoutSessions.streamSessionId, activeSession.id),
        isNull(breakoutSessions.endedAt),
      ),
    )
    .limit(1);
  if (existingBreakout) return error(res, "A breakout session is already active", 409);

  const { groupCount, method } = parsed.data;
  let groups: Record<string, string[]> = {};

  interface HmsPeer { id: string; name: string; role: string; user_id?: string }
  let roomData: { peers?: HmsPeer[] };
  try {
    roomData = await hmsApiCall(
      "GET",
      `/active-rooms/${settings.hmsRoomId}`,
      settings.hmsAccessKey,
      settings.hmsSecret,
    ) as { peers?: HmsPeer[] };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return error(res, `Failed to fetch room peers from HMS: ${msg}`, 502);
  }

  const peers: HmsPeer[] = roomData.peers || [];
  const guests = peers.filter((p) => p.role === "guest");
  const guestIdSet = new Set(guests.map((g) => g.id));

  if (guests.length === 0)
    return error(res, "No guests in the room to assign to breakout groups", 400);

  if (method === "manual" && parsed.data.manualAssignments) {
    const incoming = parsed.data.manualAssignments;
    const seenIds = new Set<string>();
    for (const [key, peerIds] of Object.entries(incoming)) {
      const match = key.match(/^breakout-(\d+)$/);
      if (!match || parseInt(match[1]) < 1 || parseInt(match[1]) > groupCount) {
        return error(res, `Invalid group key "${key}". Must be breakout-1 through breakout-${groupCount}`, 400);
      }
      for (const pid of peerIds) {
        if (!guestIdSet.has(pid)) {
          return error(res, `Peer "${pid}" is not a current guest in the room`, 400);
        }
        if (seenIds.has(pid)) {
          return error(res, `Peer "${pid}" is assigned to multiple groups`, 400);
        }
        seenIds.add(pid);
      }
    }
    groups = incoming;
  } else {
    const shuffled = [...guests].sort(() => Math.random() - 0.5);
    for (let i = 0; i < groupCount; i++) {
      groups[`breakout-${i + 1}`] = [];
    }
    shuffled.forEach((peer, idx) => {
      const groupKey = `breakout-${(idx % groupCount) + 1}`;
      groups[groupKey].push(peer.id);
    });
  }

  const userGroupMap: Record<string, number> = {};
  for (const [groupName, peerIds] of Object.entries(groups)) {
    const groupNum = parseInt(groupName.split("-")[1]);
    for (const peerId of peerIds) {
      const peer = peers.find((p) => p.id === peerId);
      if (peer?.user_id) {
        userGroupMap[peer.user_id] = groupNum;
      }
    }
  }

  let succeeded = 0;
  let failed = 0;
  const failures: string[] = [];

  for (const [groupName, peerIds] of Object.entries(groups)) {
    const targetRole = groupName;
    for (const peerId of peerIds) {
      try {
        await hmsApiCall(
          "POST",
          `/active-rooms/${settings.hmsRoomId}/peers/${peerId}`,
          settings.hmsAccessKey,
          settings.hmsSecret,
          { role: targetRole },
        );
        succeeded++;
      } catch (err: unknown) {
        failed++;
        const msg = err instanceof Error ? err.message : "Unknown error";
        failures.push(`${peerId}: ${msg}`);
      }
    }
  }

  if (succeeded === 0 && guests.length > 0)
    return error(res, `All peer role changes failed. Breakout not created. First error: ${failures[0] || "unknown"}`, 502);

  const assignmentData: BreakoutAssignments = { groups, userGroupMap };

  const [breakout] = await db
    .insert(breakoutSessions)
    .values({
      streamSessionId: activeSession.id,
      groupCount,
      assignments: assignmentData,
    })
    .returning();

  await db
    .update(streamSessions)
    .set({ breakoutCount: sql`${streamSessions.breakoutCount} + 1` })
    .where(eq(streamSessions.id, activeSession.id));

  ok(res, {
    breakout,
    peerCount: guests.length,
    succeeded,
    failed,
    ...(failed > 0 ? { warning: `${failed} peer(s) could not be moved to breakout roles` } : {}),
  }, 201);
});

router.post("/streaming/breakout/end", requireAuth, requireActiveSubscription, async (req, res) => {
  const [activeSession] = await db
    .select()
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt))
    .limit(1);
  if (!activeSession) return error(res, "No active stream", 404);

  const isStreamHost = activeSession.startedBy === req.user!.userId;
  const isAdmin = req.user!.role === "admin";
  if (!isStreamHost && !isAdmin)
    return error(res, "Only the stream host or an admin can end breakout rooms", 403);

  const [activeBreakout] = await db
    .select()
    .from(breakoutSessions)
    .where(
      and(
        eq(breakoutSessions.streamSessionId, activeSession.id),
        isNull(breakoutSessions.endedAt),
      ),
    )
    .limit(1);
  if (!activeBreakout) return error(res, "No active breakout session", 404);

  let roleChangesFailed = false;
  const settings = await getHmsSettings();
  if (settings?.hmsAccessKey && settings?.hmsSecret && settings?.hmsRoomId) {
    try {
      const roomData = await hmsApiCall(
        "GET",
        `/active-rooms/${settings.hmsRoomId}`,
        settings.hmsAccessKey,
        settings.hmsSecret,
      );
      const peers: Array<{ id: string; role: string }> = roomData.peers || [];
      const breakoutPeers = peers.filter((p) => p.role.startsWith("breakout-"));

      let peerFailed = 0;
      for (const peer of breakoutPeers) {
        try {
          await hmsApiCall(
            "POST",
            `/active-rooms/${settings.hmsRoomId}/peers/${peer.id}`,
            settings.hmsAccessKey,
            settings.hmsSecret,
            { role: "guest" },
          );
        } catch {
          peerFailed++;
        }
      }
      if (peerFailed > 0 && peerFailed === breakoutPeers.length) {
        roleChangesFailed = true;
      }
    } catch {
      roleChangesFailed = true;
    }
  }

  const [updated] = await db
    .update(breakoutSessions)
    .set({ endedAt: new Date() })
    .where(eq(breakoutSessions.id, activeBreakout.id))
    .returning();

  ok(res, {
    ...updated,
    ...(roleChangesFailed ? { warning: "Breakout ended in database but some peers may not have been moved back to guest role" } : {}),
  });
});

router.get("/streaming/breakout/status", requireAuth, requireActiveSubscription, async (req, res) => {
  const [activeSession] = await db
    .select()
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt))
    .limit(1);

  if (!activeSession) return ok(res, { isActive: false, myGroup: null });

  const [activeBreakout] = await db
    .select()
    .from(breakoutSessions)
    .where(
      and(
        eq(breakoutSessions.streamSessionId, activeSession.id),
        isNull(breakoutSessions.endedAt),
      ),
    )
    .limit(1);

  if (!activeBreakout) return ok(res, { isActive: false, myGroup: null });

  const assignData = activeBreakout.assignments as BreakoutAssignments | null;
  const myGroup = assignData?.userGroupMap?.[String(req.user!.userId)] ?? null;

  const isStreamHost = activeSession.startedBy === req.user!.userId;
  const isAdmin = req.user!.role === "admin";

  if (isStreamHost || isAdmin) {
    const groupSummary: Record<string, number> = {};
    if (assignData?.groups) {
      for (const [key, val] of Object.entries(assignData.groups)) {
        groupSummary[key] = val.length;
      }
    }
    ok(res, {
      isActive: true,
      myGroup,
      breakout: {
        id: activeBreakout.id,
        groupCount: activeBreakout.groupCount,
        groupSummary,
        startedAt: activeBreakout.startedAt,
      },
    });
  } else {
    ok(res, {
      isActive: true,
      myGroup,
      breakout: {
        groupCount: activeBreakout.groupCount,
        startedAt: activeBreakout.startedAt,
      },
    });
  }
});

router.post("/streaming/breakout/message", requireAuth, requireActiveSubscription, async (req, res) => {
  const { message } = req.body;
  if (!message || typeof message !== "string" || message.trim().length === 0)
    return error(res, "Message is required");

  const settings = await getHmsSettings();
  if (!settings?.hmsAccessKey || !settings?.hmsSecret || !settings?.hmsRoomId)
    return error(res, "HMS credentials required for messaging", 400);

  const [activeSession] = await db
    .select()
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt))
    .limit(1);
  if (!activeSession) return error(res, "No active stream", 404);

  const isStreamHost = activeSession.startedBy === req.user!.userId;
  const isAdmin = req.user!.role === "admin";
  if (!isStreamHost && !isAdmin)
    return error(res, "Only the stream host or an admin can broadcast messages", 403);

  try {
    await hmsApiCall(
      "POST",
      `/active-rooms/${settings.hmsRoomId}/send-message`,
      settings.hmsAccessKey,
      settings.hmsSecret,
      { message: message.trim(), type: "breakout-broadcast" },
    );
    ok(res, { sent: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return error(res, `Failed to send message: ${msg}`, 500);
  }
});

/**
 * Look up the email of the admin who should receive recording-ready
 * notifications. Prefers the explicit ADMIN_NOTIFICATION_EMAIL env var,
 * falling back to the first active admin user.
 */
async function getAdminNotificationEmail(): Promise<string | null> {
  const explicit = process.env.ADMIN_NOTIFICATION_EMAIL;
  if (explicit && explicit.includes("@")) return explicit;
  const [admin] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.role, "admin"))
    .orderBy(users.id)
    .limit(1);
  return admin?.email ?? null;
}

async function notifyAdminRecordingReady(sessionId: number): Promise<void> {
  const recipient = await getAdminNotificationEmail();
  if (!recipient) {
    console.warn("[hms-webhook] no admin recipient — skipping recording-ready email");
    return;
  }

  const [row] = await db
    .select({
      sessionId: streamSessions.id,
      cardId: streamSessions.cardId,
      recordingUrl: streamSessions.recordingUrl,
      startedAt: streamSessions.startedAt,
      endedAt: streamSessions.endedAt,
      cardTitle: cards.title,
      hostFirstName: users.firstName,
      hostLastName: users.lastName,
      hostEmail: users.email,
    })
    .from(streamSessions)
    .leftJoin(cards, eq(streamSessions.cardId, cards.id))
    .leftJoin(users, eq(streamSessions.startedBy, users.id))
    .where(eq(streamSessions.id, sessionId))
    .limit(1);
  if (!row) return;

  const hostName =
    [row.hostFirstName, row.hostLastName].filter(Boolean).join(" ") ||
    row.hostEmail ||
    "Host";
  const title = row.cardTitle || "Live Stream";
  const durationMs =
    row.endedAt && row.startedAt
      ? Math.max(0, row.endedAt.getTime() - row.startedAt.getTime())
      : null;

  // 7-day signed download link (separate from the in-app playback redirect,
  // which expires every hour). Only available when R2 is configured.
  let downloadUrl: string | null = null;
  if (isR2Configured() && row.recordingUrl) {
    try {
      downloadUrl = await getRecordingPlaybackUrl(row.recordingUrl, 7 * 24 * 3600);
    } catch (err) {
      console.error("[hms-webhook] failed to sign download URL:", err);
    }
  }

  const appBase =
    process.env.APP_PUBLIC_URL || "https://members.lionsnotsheepbrotherhood.com";
  const watchUrl = `${appBase.replace(/\/+$/, "")}/app/past-streams`;

  await sendRecordingReadyEmail(recipient, {
    title,
    hostName,
    startedAt: row.startedAt,
    durationMs,
    watchUrl,
    downloadUrl,
  });
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Members-only paginated list of past stream recordings, newest first.
 */
router.get("/streaming/recordings", requireAuth, requireActiveSubscription, async (req, res) => {
  const { limit, cursor } = parsePaginationParams(req.query);
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const topic = typeof req.query.topic === "string" ? req.query.topic.trim() : "";

  // Search uses the indexed `search_vector` tsvector column (kept in sync by
  // a row trigger over summary_text + key_topics + action_items) plus a
  // query-time `to_tsvector('english', cards.title)` so the recording title
  // is matched and ranked alongside the stored vector. We can't bake the
  // title into the stored vector because Postgres rejects to_tsvector inside
  // generated-column expressions and triggering on the cards table for a
  // denormalized copy would couple two unrelated subsystems.
  //
  // Pagination strategy:
  //   - When q is set, we order by ts_rank desc (with started_at desc as a
  //     deterministic tiebreaker) and use offset-encoded cursors.
  //   - Otherwise we keep the cheaper started_at-cursor pagination.
  const titleVector = sql`to_tsvector('english', coalesce(${cards.title}, ''))`;
  const tsQuery = sql`plainto_tsquery('english', ${q})`;
  // coalesce the stored vector to an empty tsvector before concatenation —
  // `NULL || tsvector` is NULL, which would silently drop title-only matches
  // for rows whose summary hasn't been ingested yet.
  const combinedVector = sql`(coalesce(${streamSessions.searchVector}, ''::tsvector) || ${titleVector})`;

  // For the unranked path the cursor is a JSON tuple {t,id} so ties on
  // started_at don't cause skipped or duplicated rows across pages. We
  // validate both fields so a malformed client cursor can never reach the
  // database and surface as a 500.
  // stream_sessions.id is a Postgres serial (int4), so cursor ids must fit in
  // int4 — JS Number.MAX_SAFE_INTEGER would overflow on insert/compare.
  const INT4_MAX = 2147483647;
  const SENTINEL_ID = INT4_MAX;
  let unrankedTuple: { t: Date; id: number } | null = null;
  if (!q && cursor) {
    let parsedT: string | undefined;
    let parsedId: number | undefined;
    try {
      const parsed = JSON.parse(cursor);
      if (parsed && typeof parsed.t === "string") {
        parsedT = parsed.t;
        const idNum = Number(parsed.id);
        if (
          Number.isFinite(idNum) &&
          Number.isInteger(idNum) &&
          idNum >= 0 &&
          idNum <= INT4_MAX
        ) {
          parsedId = idNum;
        }
      }
    } catch {
      // Back-compat: bare timestamp cursor emitted by older clients.
      parsedT = cursor;
      parsedId = SENTINEL_ID;
    }
    if (parsedT !== undefined) {
      const d = new Date(parsedT);
      if (!Number.isNaN(d.getTime())) {
        unrankedTuple = { t: d, id: parsedId ?? SENTINEL_ID };
      }
    }
    // If validation failed, ignore the cursor — returning page 1 is safer
    // than 500ing or showing arbitrary data.
  }

  const conditions = [isNotNull(streamSessions.recordingUrl)];
  if (q) {
    // Split into two OR'd predicates so Postgres can use the GIN index on
    // stream_sessions.search_vector for the first half. A predicate over the
    // concatenated combinedVector cannot be index-backed (the expression
    // depends on a joined column), so this matters as the dataset grows.
    conditions.push(sql`(
      ${streamSessions.searchVector} @@ ${tsQuery}
      OR ${titleVector} @@ ${tsQuery}
    )`);
  } else if (unrankedTuple) {
    conditions.push(
      sql`(${streamSessions.startedAt}, ${streamSessions.id}) < (${new Date(unrankedTuple.t)}, ${unrankedTuple.id})`,
    );
  }
  if (topic) conditions.push(sql`${topic} = ANY(${streamSessions.keyTopics})`);

  const orderBy = q
    ? sql`ts_rank(${combinedVector}, ${tsQuery}) desc, ${streamSessions.startedAt} desc, ${streamSessions.id} desc`
    : sql`${streamSessions.startedAt} desc, ${streamSessions.id} desc`;

  // For ranked search, decode the cursor as an integer offset. For unranked
  // queries the cursor is a date string consumed in the WHERE above.
  const offset = q && cursor ? Math.max(0, parseInt(cursor, 10) || 0) : 0;

  const rows = await db
    .select({
      id: streamSessions.id,
      cardId: streamSessions.cardId,
      startedAt: streamSessions.startedAt,
      endedAt: streamSessions.endedAt,
      startedBy: streamSessions.startedBy,
      title: cards.title,
      hostFirstName: users.firstName,
      hostLastName: users.lastName,
      hostEmail: users.email,
      hostUsername: users.username,
      recordingUrl: streamSessions.recordingUrl,
      summaryText: streamSessions.summaryText,
      keyTopics: streamSessions.keyTopics,
      actionItems: streamSessions.actionItems,
      // Task #273: full transcript text for the Past Streams collapsible
      // panel. Always returned; the client decides whether to render it
      // collapsed by default to keep large transcripts off-screen.
      transcriptText: streamSessions.transcriptText,
      hmsSessionId: streamSessions.hmsSessionId,
      // Whether a recording teaser card already exists in the feed for this
      // session. Used by the admin UI to show a "Post to feed" button for
      // sessions whose webhook-triggered card was never created.
      hasTeaserCard: sql<boolean>`exists(
        select 1 from "cards" rc
        where rc.type = 'recording'
        and rc.metadata->>'streamSessionId' = ${streamSessions.id}::text
        and rc.metadata->>'isTeaser' = 'true'
      )`,
    })
    .from(streamSessions)
    .leftJoin(cards, eq(streamSessions.cardId, cards.id))
    .leftJoin(users, eq(streamSessions.startedBy, users.id))
    .where(and(...conditions))
    .orderBy(orderBy)
    .limit(limit + 1)
    .offset(offset);

  const mapped = rows.map((r) => ({
    id: r.id,
    cardId: r.cardId,
    startedBy: r.startedBy,
    title: r.title || "Live Stream",
    hostName:
      [r.hostFirstName, r.hostLastName].filter(Boolean).join(" ") ||
      r.hostUsername ||
      "Host",
    hasRecording: !!r.recordingUrl,
    hasTeaserCard: r.hasTeaserCard ?? false,
    startedAt: r.startedAt?.toISOString() ?? null,
    endedAt: r.endedAt?.toISOString() ?? null,
    durationMs:
      r.endedAt && r.startedAt
        ? Math.max(0, r.endedAt.getTime() - r.startedAt.getTime())
        : null,
    playbackUrl: `/api/streaming/recordings/${r.id}/playback`,
    summaryText: r.summaryText ?? null,
    keyTopics: r.keyTopics ?? [],
    actionItems: r.actionItems ?? [],
    // Task #273: surface the full transcript so the Past Streams page
    // can render its collapsible "Full transcript" panel. Selected
    // above; the bug was forgetting to include it in the mapped payload.
    transcriptText: r.transcriptText ?? null,
    // True when the row is missing a summary but we still have an hms session
    // id we could fetch one from. The client uses this to opportunistically
    // call POST /refresh-summary on freshly-ended recordings whose webhook
    // hasn't landed yet (the endpoint is rate-limited per session, so spamming
    // it is safe).
    canRefreshSummary: !r.summaryText && !!r.hmsSessionId,
  }));
  if (q) {
    // Offset-encoded cursor for ranked results — clients hand it back
    // verbatim and we decode it as the next OFFSET above.
    return res.json(
      buildPaginatedResponse(mapped, limit, () => String(offset + limit)),
    );
  }
  // Composite (started_at, id) cursor for unranked listings — guarantees
  // stable pagination even when multiple sessions share an exact timestamp.
  return res.json(
    buildPaginatedResponse(mapped, limit, (r) =>
      JSON.stringify({ t: r.startedAt ?? new Date(0).toISOString(), id: String(r.id) }),
    ),
  );
});

router.delete("/streaming/recordings/:id", requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return error(res, "Invalid id");

  const [session] = await db
    .select({ id: streamSessions.id, startedBy: streamSessions.startedBy, cardId: streamSessions.cardId })
    .from(streamSessions)
    .where(eq(streamSessions.id, id))
    .limit(1);
  if (!session) return error(res, "Recording not found", 404);

  const isHost = session.startedBy === req.user!.userId;
  const isAdmin = req.user!.role === "admin";
  if (!isHost && !isAdmin) return error(res, "Only the host or an admin can delete recordings", 403);

  await db.delete(breakoutSessions).where(eq(breakoutSessions.streamSessionId, id));
  await db.delete(streamSessions).where(eq(streamSessions.id, id));
  if (session.cardId) {
    await db.delete(cards).where(eq(cards.id, session.cardId));
  }
  return ok(res, { deleted: true });
});

router.patch("/streaming/recordings/:id", requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return error(res, "Invalid id");

  const { title } = req.body ?? {};
  if (typeof title !== "string" || !title.trim()) return error(res, "Title is required");
  if (title.trim().length > 200) return error(res, "Title must be 200 characters or fewer");

  const [session] = await db
    .select({ id: streamSessions.id, startedBy: streamSessions.startedBy, cardId: streamSessions.cardId })
    .from(streamSessions)
    .where(eq(streamSessions.id, id))
    .limit(1);
  if (!session) return error(res, "Recording not found", 404);

  const isHost = session.startedBy === req.user!.userId;
  const isAdmin = req.user!.role === "admin";
  if (!isHost && !isAdmin) return error(res, "Only the host or an admin can edit recordings", 403);

  if (session.cardId) {
    await db.update(cards).set({ title: title.trim() }).where(eq(cards.id, session.cardId));
  }
  return ok(res, { id, title: title.trim() });
});

/**
 * Admin-only: manually trigger the recording teaser card for a session that
 * has a recordingUrl but whose card was never created (e.g. because the 100ms
 * webhook was delivered to the wrong URL).  Idempotent — safe to call even if
 * the card already exists (tryPostRecordingTeaser will just backfill content).
 */
router.post("/streaming/recordings/:id/post-to-feed", requireAuth, requireRole("admin"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return error(res, "Invalid id");

  const [session] = await db
    .select({ id: streamSessions.id, recordingUrl: streamSessions.recordingUrl, cardId: streamSessions.cardId })
    .from(streamSessions)
    .where(eq(streamSessions.id, id))
    .limit(1);
  if (!session) return error(res, "Recording not found", 404);
  if (!session.recordingUrl) {
    return ok(res, { posted: false, reason: "No recording URL yet — the 100ms recording webhook has not arrived." });
  }
  if (!session.cardId) {
    return ok(res, { posted: false, reason: "No stream card linked to this session. The session may have been started without creating a feed card." });
  }

  // Check if teaser already exists before calling tryPostRecordingTeaser
  const [existingTeaser] = await db
    .select({ id: cards.id })
    .from(cards)
    .where(
      and(
        eq(cards.type, "recording"),
        sql`${cards.metadata}->>'streamSessionId' = ${String(id)}`,
        sql`${cards.metadata}->>'isTeaser' = 'true'`,
      ),
    )
    .limit(1);

  await tryPostRecordingTeaser(id);

  const alreadyExisted = !!existingTeaser;
  console.log("[admin] manual post-to-feed triggered", { sessionId: id, alreadyExisted });
  return ok(res, { posted: true, alreadyExisted });
});

/**
 * Admin-only: return the most recent webhook events received from 100ms.
 * Resets on process restart.  Used to verify the 100ms dashboard webhook URL
 * is pointed at the correct production domain.
 */
router.get("/streaming/webhook/status", requireAuth, requireRole("admin"), (_req, res) => {
  return ok(res, {
    events: recentWebhookEvents,
    webhookUrl: "https://members.lionsnotsheepbrotherhood.com/api/streaming/webhook",
    note: "Events reset on server restart. If this list is empty after a stream, the 100ms webhook URL is likely misconfigured.",
  });
});

/**
 * REST fallback: pull the AI summary directly from 100ms if the webhook
 * hasn't landed yet. Members can hit this when opening a freshly-finished
 * recording. We cache the response onto the row so subsequent loads don't
 * re-call 100ms.
 */
// Per-session cooldowns to prevent cost-amplification abuse — each upstream
// 100ms summary fetch is billed. The two paths track timestamps in
// independent maps so they can't block each other:
//   * non-force (member auto-fallback): 5 minute cooldown
//   * force (admin regenerate):         30 second cooldown
// Sharing one map would mean an auto-fallback locks out an admin for 5min,
// or an admin force-refresh locks out the auto-fallback for 30s — both are
// surprising and break the original auto-fallback contract.
const refreshSummaryCooldown = new Map<number, number>();
const REFRESH_COOLDOWN_MS = 5 * 60 * 1000;
const adminForceRefreshCooldown = new Map<number, number>();
const ADMIN_REFRESH_COOLDOWN_MS = 30 * 1000;

// ---------------------------------------------------------------------------
// In-memory record of recent webhook events received from 100ms.
// Reset on process restart. Admins read this via GET /streaming/webhook/status
// to confirm the 100ms dashboard is pointed at the correct URL.
// ---------------------------------------------------------------------------
interface WebhookEventRecord {
  type: string;
  receivedAt: string;
  hmsSessionId?: string;
  authenticated: boolean;
}
const WEBHOOK_EVENT_MAX = 10;
const recentWebhookEvents: WebhookEventRecord[] = [];

function recordWebhookEvent(record: WebhookEventRecord): void {
  recentWebhookEvents.unshift(record);
  if (recentWebhookEvents.length > WEBHOOK_EVENT_MAX) {
    recentWebhookEvents.pop();
  }
}

router.post("/streaming/recordings/:id/refresh-summary", requireAuth, requireActiveSubscription, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return error(res, "Invalid id");

  // ?force=true bypasses the "summary already exists" early return so an
  // admin can replace a bad/old summary. Admin-gated and rate-limited
  // separately. We don't silently fall back to the non-force path on a bad
  // role — admins need a clear signal if their session has expired.
  const force = req.query.force === "true" || req.query.force === "1";
  if (force && req.user?.role !== "admin") {
    return error(res, "Admin access required to force regenerate", 403);
  }

  const [session] = await db
    .select()
    .from(streamSessions)
    .where(eq(streamSessions.id, id))
    .limit(1);
  if (!session) return error(res, "Recording not found", 404);
  // Only let members refresh real recordings — not in-progress sessions or
  // rows without a finished recording artefact.
  if (!session.recordingUrl) return error(res, "Recording not available yet", 409);

  if (!force && session.summaryText) {
    return ok(res, { summaryText: session.summaryText, refreshed: false });
  }
  if (!session.hmsSessionId) {
    return error(res, "AI summary not ready yet — try again in a few minutes", 409);
  }

  const now = Date.now();
  const cooldownMap = force ? adminForceRefreshCooldown : refreshSummaryCooldown;
  const cooldownMs = force ? ADMIN_REFRESH_COOLDOWN_MS : REFRESH_COOLDOWN_MS;
  const lastTry = cooldownMap.get(id);
  if (lastTry && now - lastTry < cooldownMs) {
    const retryMsg = force
      ? "Too many requests — try again in 30 seconds"
      : "Too many requests — try again in a few minutes";
    return error(res, retryMsg, 429);
  }
  cooldownMap.set(id, now);

  const settings = await getHmsSettings();
  if (!settings?.hmsAccessKey || !settings?.hmsSecret) {
    return error(res, "100ms credentials not configured", 500);
  }

  try {
    // Strategy:
    // 1. Call the 100ms recording-assets API — look for assets with
    //    type "summary" or "transcript" that have presigned_url or
    //    R2 paths we can download directly.
    // 2. If no dedicated summary/transcript assets found, extract the
    //    R2 prefix from stream assets and search our R2 bucket for
    //    summary/transcript files 100ms may have stored alongside
    //    recordings (e.g. summary.json, transcript.txt).

    const assets = await hmsApiCall(
      "GET",
      `/recording-assets?session_id=${session.hmsSessionId}`,
      settings.hmsAccessKey,
      settings.hmsSecret,
    ) as { data?: Array<Record<string, unknown>> };

    const assetList = Array.isArray(assets?.data) ? assets.data : Array.isArray(assets) ? assets as Record<string, unknown>[] : [];

    const r2Bucket = getR2Bucket();
    let summaryApplied = false;
    let transcriptApplied = false;

    // Collect R2 prefixes from stream assets to search for nearby files
    const r2Prefixes = new Set<string>();

    for (const asset of assetList) {
      const rawPath = typeof asset.path === "string" ? asset.path : "";
      const assetType = typeof asset.type === "string" ? asset.type : "";

      // Collect R2 prefixes for later search
      if (rawPath && r2Bucket) {
        const key = normalizeR2Key(rawPath, r2Bucket);
        const prefix = key.substring(0, key.lastIndexOf("/") + 1);
        if (prefix) r2Prefixes.add(prefix);
        // Also add the parent of the parent (session-level prefix)
        const parentPrefix = prefix.substring(0, prefix.slice(0, -1).lastIndexOf("/") + 1);
        if (parentPrefix) r2Prefixes.add(parentPrefix);
      }

      // Try presigned URL or HTTP-accessible path first
      const downloadUrl =
        (typeof asset.presigned_url === "string" ? asset.presigned_url : undefined) ??
        (typeof asset.url === "string" ? asset.url : undefined) ??
        (rawPath && /^https?:\/\//i.test(rawPath) ? rawPath : undefined);

      // For R2-scheme paths, download directly from R2
      const r2Key = rawPath && r2Bucket && /^(s3|r2):\/\//i.test(rawPath)
        ? normalizeR2Key(rawPath, r2Bucket)
        : undefined;

      if (assetType === "summary" && !summaryApplied) {
        try {
          let text: string | null = null;
          if (downloadUrl) {
            const resp = await fetch(downloadUrl);
            if (resp.ok) text = await resp.text();
          } else if (r2Key) {
            text = await downloadR2Object(r2Key);
          }
          if (text) {
            const summaryData = JSON.parse(text);
            await applyHmsAiArtefact("summary.success", {
              session_id: session.hmsSessionId,
              ...summaryData,
            });
            summaryApplied = true;
          }
        } catch (e) {
          console.warn("[refresh-summary] summary asset fetch failed:", e);
        }
      }

      if (assetType === "transcript" && !transcriptApplied) {
        try {
          let text: string | null = null;
          if (downloadUrl) {
            const resp = await fetch(downloadUrl);
            if (resp.ok) text = await resp.text();
          } else if (r2Key) {
            text = await downloadR2Object(r2Key);
          }
          if (text) {
            await applyHmsAiArtefact("transcription.success", {
              session_id: session.hmsSessionId,
              transcript_text: text,
            });
            transcriptApplied = true;
          }
        } catch (e) {
          console.warn("[refresh-summary] transcript asset fetch failed:", e);
        }
      }
    }

    // Fallback: search R2 for summary/transcript files near the recordings
    if ((!summaryApplied || !transcriptApplied) && isR2Configured() && r2Prefixes.size > 0) {
      console.log("[refresh-summary] searching R2 for summary/transcript files", {
        hmsSessionId: session.hmsSessionId,
        prefixes: [...r2Prefixes],
      });

      for (const prefix of r2Prefixes) {
        if (summaryApplied && transcriptApplied) break;
        try {
          const objects = await listR2Objects(prefix, 200);
          console.log("[refresh-summary] R2 objects under prefix", {
            prefix,
            count: objects.length,
            files: objects.map((o) => ({ key: o.key, size: o.size })),
          });

          for (const obj of objects) {
            const lowerKey = obj.key.toLowerCase();

            if (!summaryApplied && (lowerKey.endsWith("summary.json") || lowerKey.includes("summary") && lowerKey.endsWith(".json"))) {
              const text = await downloadR2Object(obj.key);
              if (text) {
                try {
                  const summaryData = JSON.parse(text);
                  await applyHmsAiArtefact("summary.success", {
                    session_id: session.hmsSessionId,
                    ...summaryData,
                  });
                  summaryApplied = true;
                  console.log("[refresh-summary] applied summary from R2", { key: obj.key });
                } catch { /* not valid JSON */ }
              }
            }

            if (!transcriptApplied && (lowerKey.endsWith("transcript.txt") || lowerKey.endsWith("transcript.json") || lowerKey.includes("transcript"))) {
              const text = await downloadR2Object(obj.key);
              if (text) {
                await applyHmsAiArtefact("transcription.success", {
                  session_id: session.hmsSessionId,
                  transcript_text: text,
                });
                transcriptApplied = true;
                console.log("[refresh-summary] applied transcript from R2", { key: obj.key });
              }
            }
          }
        } catch (e) {
          console.warn("[refresh-summary] R2 prefix search failed:", e);
        }
      }
    }

    if (!summaryApplied && !transcriptApplied) {
      return error(res, "No summary or transcript assets found for this session yet — try again later", 404);
    }
    const [updated] = await db
      .select({
        summaryText: streamSessions.summaryText,
        keyTopics: streamSessions.keyTopics,
        actionItems: streamSessions.actionItems,
        transcriptText: streamSessions.transcriptText,
      })
      .from(streamSessions)
      .where(eq(streamSessions.id, id))
      .limit(1);
    return ok(res, { ...updated, refreshed: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to fetch summary";
    return error(res, msg, 502);
  }
});

/**
 * Aggregate distinct topic chips across all recordings, ordered by frequency.
 * Used by the Past Streams page to render a quick-filter chip strip.
 */
router.get("/streaming/recordings/topics", requireAuth, requireActiveSubscription, async (_req, res) => {
  const rows = await db.execute<{ topic: string; count: number }>(sql`
    select topic, count(*)::int as count
    from (
      select unnest(key_topics) as topic
      from stream_sessions
      where recording_url is not null and key_topics is not null
    ) t
    where topic is not null and length(trim(topic)) > 0
    group by topic
    order by count desc, topic asc
    limit 24
  `);
  return res.json({ data: rows.rows ?? [] });
});

/**
 * 302-redirects to a freshly signed R2 URL (or returns the legacy URL
 * verbatim for non-R2 recordings). We never expose R2 credentials to the
 * client, and the redirect lets us swap the storage backend in future.
 */
router.get(
  "/streaming/recordings/:sessionId/playback",
  requireAuthWithQueryToken,
  requireActiveSubscription,
  async (req, res) => {
    const sessionId = Number(req.params.sessionId);
    if (!Number.isFinite(sessionId)) {
      return error(res, "Invalid session id", 400);
    }
    const [row] = await db
      .select({ recordingUrl: streamSessions.recordingUrl })
      .from(streamSessions)
      .where(eq(streamSessions.id, sessionId))
      .limit(1);
    if (!row?.recordingUrl) {
      return error(res, "Recording not found", 404);
    }

    // Stored value may be:
    //   1. an R2 object key (R2 configured, post-migration) → sign and 302
    //   2. a legacy presigned URL or external https URL → 302 verbatim
    const stored = row.recordingUrl;
    const looksLikeUrl = /^https?:\/\//i.test(stored);

    let target: string;
    if (looksLikeUrl && !isR2Configured()) {
      target = stored;
    } else {
      try {
        // normalizeR2Key strips r2:// / s3:// / bucket prefix; resolveR2Key
        // then verifies the key exists in R2 and, if not, searches the
        // parent prefix for the correct path (100ms sometimes omits an
        // intermediate directory level like the timestamp folder).
        const r2Bucket = getR2Bucket();
        const normalized = r2Bucket ? normalizeR2Key(stored, r2Bucket) : stored;
        const resolvedKey = await resolveR2Key(normalized);

        // If the resolved key differs from what we stored, persist the
        // correction so future playbacks skip the ListObjects lookup.
        if (resolvedKey !== stored) {
          await db
            .update(streamSessions)
            .set({ recordingUrl: resolvedKey })
            .where(eq(streamSessions.id, sessionId));
        }

        target = await getRecordingPlaybackUrl(resolvedKey, 3600);
      } catch (err) {
        if (looksLikeUrl) {
          target = stored;
        } else {
          console.error(
            `[streaming] failed to sign playback URL for session ${sessionId}:`,
            err,
          );
          return error(res, "Recording temporarily unavailable", 503);
        }
      }
    }

    console.log("[streaming] playback redirect", {
      sessionId,
      storedKey: stored,
      isR2: isR2Configured(),
      targetPrefix: target.slice(0, 120),
    });

    res.setHeader("Cache-Control", "no-store");
    return res.redirect(302, target);
  },
);

router.post("/streaming/webhook", async (req, res) => {
  const settings = await getHmsSettings();

  // Preferred auth: shared-secret token sent by 100ms as a custom header.
  //
  // Two header names are accepted so the operator can choose whichever
  // survives the deployment proxy intact:
  //
  //   Option A (RECOMMENDED): x-lns-webhook-secret: <HMS_WEBHOOK_SECRET>
  //     — Non-standard header names are never stripped by proxies (Replit,
  //       Cloudflare, nginx, etc.).  Set this in the 100ms dashboard under
  //       Webhook → Headers with NO "Bearer " prefix in the value.
  //
  //   Option B (legacy): Authorization: Bearer <HMS_WEBHOOK_SECRET>
  //     — Standard header; Replit's proxy has been observed stripping it on
  //       inbound POST requests, causing 401s even when the secret is correct.
  //       Kept for backward-compat but Option A is preferred.
  //
  // .trim() handles accidental trailing newlines from copy-paste into Secrets.
  const expectedSecret = (process.env.HMS_WEBHOOK_SECRET ?? "").trim();
  let authenticated = false;

  const authHeader = (req.headers["authorization"] as string | undefined) ?? "";
  const customHeader =
    (req.headers["x-lns-webhook-secret"] as string | undefined) ?? "";

  // Diagnostic log — helps admins confirm which headers actually arrive at the
  // server after passing through the deployment proxy. Logged on every request
  // so a single test-webhook click is enough to see the state in production
  // logs. First 8 chars of each value are included (safe — not enough to
  // reconstruct the secret) so we can verify the token prefix matches.
  console.log("[hms-webhook] incoming auth headers", {
    hasAuthHeader: authHeader.length > 0,
    authHeaderPrefix: authHeader ? authHeader.slice(0, 8) : "(empty)",
    hasCustomHeader: customHeader.length > 0,
    customHeaderPrefix: customHeader ? customHeader.slice(0, 8) : "(empty)",
    hasExpectedSecret: expectedSecret.length > 0,
  });

  if (expectedSecret) {
    const bearer = authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : "";
    if (
      (bearer && timingSafeStringEqual(bearer, expectedSecret)) ||
      (customHeader && timingSafeStringEqual(customHeader, expectedSecret))
    ) {
      authenticated = true;
    }
  }

  // Transitional fallback: legacy HMAC scheme using the 100ms app secret.
  // Kept for one release so a misconfigured dashboard still authenticates.
  // Logs a warning so we know to remove this path once the new header is in
  // place everywhere.
  if (!authenticated && settings?.hmsSecret) {
    const signature = req.headers["x-100ms-signature"] as string | undefined;
    if (signature) {
      const computed = crypto
        .createHmac("sha256", settings.hmsSecret)
        .update(JSON.stringify(req.body))
        .digest("hex");
      if (computed === signature) {
        authenticated = true;
        if (expectedSecret) {
          console.warn(
            "[hms-webhook] authenticated via legacy HMAC fallback — update 100ms dashboard to use x-lns-webhook-secret header instead",
          );
        }
      }
    }
  }

  if (!authenticated) {
    console.warn("[hms-webhook] unauthenticated webhook request", {
      type: req.body?.type,
      headerKeys: Object.keys(req.headers),
      hasExpectedSecret: expectedSecret.length > 0,
      hasAuthHeader: authHeader.length > 0,
      hasCustomHeader: customHeader.length > 0,
    });
    return error(res, "Unauthorized", 401);
  }

  const { type, data } = req.body;

  // Structured logging so prod log search can answer "what did 100ms send for
  // session X?" without us having to wade through opaque request-completion
  // lines. Keep the payload small — full bodies can be tens of KB on
  // transcription.success, and we only need the routing fields.
  const hmsSessionIdLog =
    typeof data?.session_id === "string"
      ? data.session_id
      : typeof data?.session?.id === "string"
        ? data.session.id
        : undefined;
  console.log("[hms-webhook] event received", {
    type,
    hmsSessionId: hmsSessionIdLog,
    roomId: typeof data?.room_id === "string" ? data.room_id : undefined,
    hasRecordingPath:
      typeof data?.recording_path === "string" || Array.isArray(data?.recording_paths),
    hasTranscriptUrl:
      typeof data?.transcript_txt_presigned_url === "string" ||
      typeof data?.transcript_json_presigned_url === "string",
    hasSummaryUrl: typeof data?.summary_json_presigned_url === "string",
    peerRole: typeof data?.role === "string" ? data.role : undefined,
  });

  // Track recent authenticated webhook events for admin diagnostics.
  recordWebhookEvent({
    type: typeof type === "string" ? type : "unknown",
    receivedAt: new Date().toISOString(),
    hmsSessionId: hmsSessionIdLog,
    authenticated: true,
  });

  // 100ms uses "beam.recording.success" for HLS-beam recordings and
  // "stream.recording.success" for composite/server-side recordings. Both
  // carry the same payload shape, so handle them identically.
  if (type === "beam.recording.success" || type === "stream.recording.success") {
    // 100ms posts the R2 object key in `recording_path` (or `recording_paths[]`)
    // when storage is configured to S3-compatible (R2). Older payloads only
    // include a presigned URL — fall back to that for legacy/unmigrated
    // configurations.
    const r2Bucket = getR2Bucket();
    const rawPath: string | undefined =
      (typeof data?.recording_path === "string" && data.recording_path) ||
      (Array.isArray(data?.recording_paths) && typeof data.recording_paths[0] === "string"
        ? data.recording_paths[0]
        : undefined) ||
      (typeof data?.recording_presigned_url === "string" && data.recording_presigned_url) ||
      (typeof data?.url === "string" && data.url) ||
      undefined;

    if (rawPath) {
      // If R2 is configured we normalise the key (strip r2:// / s3:// /
      // bucket prefix) and then resolve it against the actual bucket
      // contents. 100ms sometimes omits an intermediate directory level
      // in the recording_path it reports, so resolveR2Key does a
      // HeadObject check and, on miss, a prefix ListObjects to find the
      // real path. Otherwise we fall back to storing whatever 100ms gave
      // us (legacy, time-bombed presigned URL).
      let storedValue: string;
      if (isR2Configured() && r2Bucket) {
        const normalized = normalizeR2Key(rawPath, r2Bucket);
        storedValue = await resolveR2Key(normalized);
      } else {
        storedValue = rawPath;
      }

      const hmsSessionId =
        typeof data?.session_id === "string" ? data.session_id : undefined;

      // Prefer hard-match on hms_session_id (set by peer.join.success above)
      // so we never bind a recording to the wrong row when sessions overlap.
      // Fall back to "most recent session" only when the binding is missing
      // — typical for sessions that started before the peer.join binding
      // landed in production.
      //
      // ORDER BY started_at DESC: if multiple DB sessions share the same 100ms
      // session ID (back-to-back streams within 100ms's ~40 s grace window),
      // bind the recording to the most recently started session — it's the one
      // that was active when the recording actually ended.
      let latestSession: typeof streamSessions.$inferSelect | undefined;
      if (hmsSessionId) {
        [latestSession] = await db
          .select()
          .from(streamSessions)
          .where(eq(streamSessions.hmsSessionId, hmsSessionId))
          .orderBy(desc(streamSessions.startedAt))
          .limit(1);
      }
      if (!latestSession) {
        [latestSession] = await db
          .select()
          .from(streamSessions)
          .where(isNotNull(streamSessions.startedAt))
          .orderBy(desc(streamSessions.startedAt))
          .limit(1);
      }

      if (latestSession && !latestSession.recordingUrl) {
        await db
          .update(streamSessions)
          .set({
            recordingUrl: storedValue,
            ...(hmsSessionId ? { hmsSessionId } : {}),
          })
          .where(eq(streamSessions.id, latestSession.id));
        console.log("[hms-webhook] bound recording_url to session", {
          sessionId: latestSession.id,
          hmsSessionId,
          matchedBy: hmsSessionId ? "hmsSessionId" : "latestStartedAt",
          rawPath,
          storedValue,
        });

        // Task #273: defer the feed teaser card until BOTH the recording URL
        // AND the AI summary are present. The summary arrives in a separate
        // 100ms event (`beam.recording.summary` / `summary.success`) handled
        // by `applyHmsAiArtefact` below, which also calls
        // `tryPostRecordingTeaser`. Whichever event lands second posts the
        // card. If only the recording URL ever arrives (AI failed/disabled),
        // no card is posted — Past Streams is still the source of truth.
        await tryPostRecordingTeaser(latestSession.id);
      }
    }
  }

  if (type === "session.close.success") {
    const [activeSession] = await db
      .select()
      .from(streamSessions)
      .where(isNull(streamSessions.endedAt))
      .limit(1);

    if (activeSession) {
      await db
        .update(breakoutSessions)
        .set({ endedAt: new Date() })
        .where(
          and(
            eq(breakoutSessions.streamSessionId, activeSession.id),
            isNull(breakoutSessions.endedAt),
          ),
        );

      const hmsSessionId =
        typeof data?.session_id === "string" ? data.session_id : undefined;
      const closed = await db
        .update(streamSessions)
        .set({
          endedAt: new Date(),
          endedBy: "webhook" satisfies StreamEndedBy,
          ...(hmsSessionId ? { hmsSessionId } : {}),
        })
        .where(
          and(
            eq(streamSessions.id, activeSession.id),
            isNull(streamSessions.endedAt),
          ),
        )
        .returning({ id: streamSessions.id });

      if (closed.length > 0 && activeSession.cardId) {
        await db
          .update(cards)
          .set({ metadata: { isLive: false } })
          .where(eq(cards.id, activeSession.cardId));
      }
    }
  }

  if (type === "peer.join.success") {
    // Bind the 100ms session_id to the current active stream row at the
    // earliest possible moment. 100ms only allocates session_id when the
    // first peer joins (not when the room is created), so peer.join is the
    // first event that carries it. Without this binding, beam.recording.success
    // and the AI artefact webhooks have to fall back to fuzzy "most recent
    // unbound" matching, which silently mismatches when sessions overlap.
    const peerJoinHmsSessionId =
      typeof data?.session_id === "string" ? data.session_id : undefined;
    if (peerJoinHmsSessionId) {
      // Race-safety: bulk UPDATE WHERE ended_at IS NULL would mis-bind
      // every concurrent unbound row to the same HMS session_id. We share
      // a single 100ms room across all hosts and the launcher UI gates
      // overlapping starts, so in practice there is always 0 or 1
      // candidate row. Pick the single most recent unbound active row
      // and bind it by primary key; if the candidate set is ambiguous
      // (>1) or empty, log and bail so beam.recording.success can fall
      // back to its latest-by-startedAt heuristic.
      const candidates = await db
        .select({ id: streamSessions.id })
        .from(streamSessions)
        .where(
          and(
            isNull(streamSessions.endedAt),
            isNull(streamSessions.hmsSessionId),
          ),
        )
        .orderBy(desc(streamSessions.startedAt))
        .limit(2);
      if (candidates.length === 1) {
        await db
          .update(streamSessions)
          .set({ hmsSessionId: peerJoinHmsSessionId })
          .where(eq(streamSessions.id, candidates[0].id));
        console.log("[hms-webhook] bound hms_session_id on peer.join", {
          sessionId: candidates[0].id,
          hmsSessionId: peerJoinHmsSessionId,
        });
      } else {
        console.log("[hms-webhook] peer.join binding skipped", {
          hmsSessionId: peerJoinHmsSessionId,
          candidateCount: candidates.length,
        });
      }
    }

    if (data?.role === "guest") {
      await db
        .update(streamSessions)
        .set({
          viewerCount: sql`${streamSessions.viewerCount} + 1`,
          peakViewers: sql`GREATEST(${streamSessions.peakViewers}, ${streamSessions.viewerCount} + 1)`,
        })
        .where(isNull(streamSessions.endedAt));
    }
  }

  // 100ms post-call AI: transcription + AI summary arrive minutes after a
  // session ends. Each event references the 100ms `session_id` (and sometimes
  // a recording_path); we match it to the most recent stream session that
  // doesn't already have the corresponding artefact.
  if (
    type === "transcription.success" ||
    type === "summary.success" ||
    type === "post_call_analytics.success"
  ) {
    await applyHmsAiArtefact(type, data ?? {});

    // 100ms generates the AI summary alongside the transcript but does NOT
    // fire a separate `summary.success` webhook (confirmed via Events
    // Inspector 2026-05-03). However the `transcription.success` payload
    // includes `summary_json_presigned_url` — a presigned URL pointing to
    // the summary JSON. We fetch it inline so the summary is ingested in
    // the same pass as the transcript.
    if (type === "transcription.success") {
      const summaryUrl =
        typeof data?.summary_json_presigned_url === "string"
          ? data.summary_json_presigned_url
          : undefined;
      const summarySessionId =
        typeof data?.session_id === "string" ? data.session_id : undefined;
      if (summaryUrl && summarySessionId) {
        try {
          const resp = await fetch(summaryUrl);
          if (resp.ok) {
            const summaryData = await resp.json();
            console.log("[hms-webhook] fetched summary from presigned URL", {
              hmsSessionId: summarySessionId,
              hasSections: Array.isArray(summaryData?.sections),
              keys: Object.keys(summaryData ?? {}),
            });
            await applyHmsAiArtefact("summary.success", {
              session_id: summarySessionId,
              ...summaryData,
            });
          } else {
            console.warn("[hms-webhook] summary presigned URL returned", resp.status);
          }
        } catch (err) {
          console.warn("[hms-webhook] summary presigned URL fetch failed (non-fatal):", err);
        }
      }
    }
  }

  if (type === "peer.leave.success" && data?.role === "guest") {
    await db
      .update(streamSessions)
      .set({
        viewerCount: sql`GREATEST(${streamSessions.viewerCount} - 1, 0)`,
      })
      .where(isNull(streamSessions.endedAt));
  }

  res.status(200).json({ received: true });
});

export default router;

// ONE-TIME DATA FIX — safe to leave in; becomes a no-op after first successful run.
// Merges orphan session 16 (recording_url, no card_id) into session 15 (card_id, no
// recording_url). Both rows share the same hms_session_id and were created by the
// now-removed auto-create-on-guest-peer-join bug.
export async function fixOrphanRecordingSession(): Promise<void> {
  try {
    const [orphan] = await db
      .select({ id: streamSessions.id, recordingUrl: streamSessions.recordingUrl })
      .from(streamSessions)
      .where(and(eq(streamSessions.id, 16), isNull(streamSessions.cardId), isNotNull(streamSessions.recordingUrl)));

    if (!orphan?.recordingUrl) {
      console.log("[fix-orphan-session] no-op: session 16 not found or already cleaned up");
      return;
    }

    await db
      .update(streamSessions)
      .set({ recordingUrl: orphan.recordingUrl })
      .where(and(eq(streamSessions.id, 15), isNull(streamSessions.recordingUrl)));

    await db.delete(streamSessions).where(eq(streamSessions.id, 16));

    console.log("[fix-orphan-session] merged recording_url from session 16 → 15, deleted orphan 16");
  } catch (err) {
    console.warn("[fix-orphan-session] non-fatal:", err);
  }
}

import { and, eq, isNull, lt } from "drizzle-orm";
import { db } from "@workspace/db";
import { streamSessions, breakoutSessions, cards, appSettings } from "@workspace/db/schema";
import { isRoomEmptyOnHms, REAPER_GRACE_MINUTES } from "../routes/streaming";
import { logger } from "../lib/logger";

const REAPER_INTERVAL_MS = 60 * 1000;

/**
 * Atomically close a candidate session if it's still open. Mirrors
 * `endStaleSession` in routes/streaming.ts but lives here to avoid an import
 * cycle between routes and jobs. Returns true only if THIS call performed the
 * close — so we don't double-log when the webhook or host-end beat us to it.
 */
async function closeIfStillOpen(
  sessionId: number,
  cardId: string | null,
): Promise<boolean> {
  const now = new Date();
  const closed = await db
    .update(streamSessions)
    .set({ endedAt: now, endedBy: "reaper" })
    .where(
      and(
        eq(streamSessions.id, sessionId),
        isNull(streamSessions.endedAt),
      ),
    )
    .returning({ id: streamSessions.id });

  if (closed.length === 0) return false;

  await db
    .update(breakoutSessions)
    .set({ endedAt: now })
    .where(
      and(
        eq(breakoutSessions.streamSessionId, sessionId),
        isNull(breakoutSessions.endedAt),
      ),
    );

  if (cardId) {
    await db
      .update(cards)
      .set({ metadata: { isLive: false } })
      .where(eq(cards.id, cardId));
  }

  return true;
}

async function sweepOnce() {
  try {
    const cutoff = new Date(Date.now() - REAPER_GRACE_MINUTES * 60 * 1000);

    const candidates = await db
      .select({
        id: streamSessions.id,
        cardId: streamSessions.cardId,
        startedAt: streamSessions.startedAt,
        viewerCount: streamSessions.viewerCount,
      })
      .from(streamSessions)
      .where(
        and(
          isNull(streamSessions.endedAt),
          eq(streamSessions.viewerCount, 0),
          lt(streamSessions.startedAt, cutoff),
        ),
      );

    if (candidates.length === 0) return;

    const [settings] = await db.select().from(appSettings).limit(1);
    if (!settings?.hmsAccessKey || !settings?.hmsSecret || !settings?.hmsRoomId) return;

    for (const c of candidates) {
      const empty = await isRoomEmptyOnHms(
        settings.hmsRoomId,
        settings.hmsAccessKey,
        settings.hmsSecret,
      );
      if (empty !== true) continue;

      const didClose = await closeIfStillOpen(c.id, c.cardId);
      if (didClose) {
        logger.info(
          { sessionId: c.id, cardId: c.cardId, ageMs: Date.now() - c.startedAt.getTime() },
          "reaper:hms-confirmed-empty",
        );
      } else {
        logger.debug(
          { sessionId: c.id },
          "reaper:already-closed",
        );
      }
    }
  } catch (err) {
    logger.warn({ err }, "stream-reaper sweep failed");
  }
}

let timer: NodeJS.Timeout | null = null;

export function startStreamReaper() {
  if (timer) return;
  timer = setInterval(() => {
    void sweepOnce();
  }, REAPER_INTERVAL_MS);
  timer.unref();
  logger.info({ intervalMs: REAPER_INTERVAL_MS, graceMinutes: REAPER_GRACE_MINUTES }, "stream-reaper started");
}

export function stopStreamReaper() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

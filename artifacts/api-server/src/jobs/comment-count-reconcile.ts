import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { cards, cardComments } from "@workspace/db/schema";
import type { Logger } from "pino";

export type CommentCountDrift = {
  cardId: string;
  prev: number;
  actual: number;
  delta: number;
};

export type CommentCountReconcileResult = {
  scanned: number;
  updated: number;
  drifts: CommentCountDrift[];
};

const MAX_DRIFTS_LOGGED = 50;

/**
 * Reconcile `cards.comment_count` against the live count of non-deleted
 * `card_comments` rows.
 *
 * The cached counter is incremented on create and decremented on delete with
 * a `GREATEST(..., 0)` floor, so it stays correct in the happy path. Mid-
 * transaction crashes, manual data fixes, or future bulk operations can
 * still drift the counter away from the true value, and the user sees that
 * drift on every card. This job recomputes from `card_comments` so any
 * accumulated drift is corrected.
 *
 * Implemented as a single CTE-driven `UPDATE ... FROM` so reconciliation is
 * atomic per card and the `RETURNING` clause gives us before/after values
 * for auditing without a separate read.
 */
export async function runCommentCountReconcile(
  logger: Logger,
): Promise<CommentCountReconcileResult> {
  const startedAt = Date.now();

  const [{ scanned }] = (
    await db.execute<{ scanned: number }>(
      sql`SELECT COUNT(*)::int AS scanned FROM ${cards}`,
    )
  ).rows;

  const result = await db.execute<{
    card_id: string;
    prev: number;
    actual: number;
  }>(sql`
    WITH actual AS (
      SELECT ${cardComments.cardId} AS card_id, COUNT(*)::int AS cnt
        FROM ${cardComments}
       WHERE ${cardComments.deletedAt} IS NULL
       GROUP BY ${cardComments.cardId}
    ),
    drifts AS (
      SELECT c.id AS card_id,
             c.comment_count AS prev,
             COALESCE(a.cnt, 0) AS new_count
        FROM ${cards} c
   LEFT JOIN actual a ON a.card_id = c.id
       WHERE c.comment_count IS DISTINCT FROM COALESCE(a.cnt, 0)
    )
    UPDATE ${cards} AS c
       SET comment_count = drifts.new_count
      FROM drifts
     WHERE c.id = drifts.card_id
    RETURNING c.id AS card_id, drifts.prev AS prev, drifts.new_count AS actual
  `);

  const drifts: CommentCountDrift[] = result.rows.map((r) => ({
    cardId: r.card_id,
    prev: Number(r.prev),
    actual: Number(r.actual),
    delta: Number(r.actual) - Number(r.prev),
  }));

  const durationMs = Date.now() - startedAt;

  if (drifts.length === 0) {
    logger.info(
      { scanned, durationMs },
      "comment-count reconcile: no drift detected",
    );
  } else {
    logger.info(
      {
        scanned,
        updated: drifts.length,
        durationMs,
        sample: drifts.slice(0, MAX_DRIFTS_LOGGED),
        truncated: drifts.length > MAX_DRIFTS_LOGGED,
      },
      "comment-count reconcile: corrected drifted counters",
    );
  }

  return { scanned, updated: drifts.length, drifts };
}

const RECONCILE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const INITIAL_DELAY_MS = 5 * 60 * 1000;

let interval: NodeJS.Timeout | null = null;
let initialTimeout: NodeJS.Timeout | null = null;
let inFlight = false;

/**
 * Serialise reconcile invocations so a slow run (e.g. as the cards table
 * grows) cannot stack on top of itself, regardless of whether it was
 * triggered by the scheduler or by the admin endpoint. Returns the
 * reconcile result, or `null` if a previous run was still active and this
 * call was skipped.
 */
export async function triggerCommentCountReconcile(
  logger: Logger,
  label: string,
): Promise<CommentCountReconcileResult | null> {
  if (inFlight) {
    logger.warn(
      { label },
      "comment-count reconcile skipped: previous run still in flight",
    );
    return null;
  }
  inFlight = true;
  try {
    return await runCommentCountReconcile(logger);
  } finally {
    inFlight = false;
  }
}

export function startCommentCountReconcile(logger: Logger): void {
  if (interval || initialTimeout) return;
  initialTimeout = setTimeout(() => {
    initialTimeout = null;
    triggerCommentCountReconcile(logger, "initial").catch((err) =>
      logger.error({ err }, "comment-count reconcile failed (initial)"),
    );
    interval = setInterval(() => {
      triggerCommentCountReconcile(logger, "scheduled").catch((err) =>
        logger.error({ err }, "comment-count reconcile failed (scheduled)"),
      );
    }, RECONCILE_INTERVAL_MS);
    interval.unref();
  }, INITIAL_DELAY_MS);
  initialTimeout.unref();
}

export function stopCommentCountReconcile(): void {
  if (initialTimeout) {
    clearTimeout(initialTimeout);
    initialTimeout = null;
  }
  if (interval) {
    clearInterval(interval);
    interval = null;
  }
}

import { lt, and, isNotNull, isNull, eq, inArray, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  users,
  userProfiles,
  cards,
  cardComments,
  messages,
  userBlocks,
  contentHides,
  legalDocumentAcceptances,
} from "@workspace/db/schema";
import type { Logger } from "pino";

const GRACE_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;

export async function runHardDeleteSweep(logger: Logger): Promise<{ processed: number }> {
  const cutoff = new Date(Date.now() - GRACE_PERIOD_MS);
  const due = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        isNotNull(users.deletionRequestedAt),
        isNull(users.deletedAt),
        lt(users.deletionRequestedAt, cutoff),
      ),
    );
  if (due.length === 0) return { processed: 0 };

  const ids = due.map((r) => r.id);
  const now = new Date();

  for (const id of ids) {
    const anonEmail = `deleted-${id}-${now.getTime()}@deleted.invalid`;
    await db
      .update(users)
      .set({
        email: anonEmail,
        username: null,
        firstName: null,
        lastName: null,
        passwordHash: "",
        twoFactorSecret: null,
        twoFactorEnabled: false,
        emailVerified: false,
        emailVerificationToken: null,
        isActive: false,
        deletedAt: now,
        deletionSnapshot: null,
      })
      .where(eq(users.id, id));
  }

  await db
    .update(userProfiles)
    .set({
      bio: null,
      avatarUrl: null,
      location: null,
      website: null,
      latitude: null,
      longitude: null,
      showOnMap: false,
      introVideoUrl: null,
      interests: null,
      lookingFor: null,
      haveToOffer: null,
      instagramUrl: null,
      twitterUrl: null,
      linkedinUrl: null,
    })
    .where(inArray(userProfiles.userId, ids));

  await db
    .update(cards)
    .set({ status: "deleted", title: null, content: null, mediaUrls: [], updatedAt: now })
    .where(inArray(cards.authorId, ids));

  // Reconcile cards.commentCount before deleting comment rows so feed
  // counts stay accurate.
  const affectedCards = await db
    .selectDistinct({ cardId: cardComments.cardId })
    .from(cardComments)
    .where(inArray(cardComments.authorId, ids));
  await db.delete(cardComments).where(inArray(cardComments.authorId, ids));
  for (const { cardId } of affectedCards) {
    await db
      .update(cards)
      .set({
        commentCount: sql`(SELECT COUNT(*)::int FROM ${cardComments} WHERE ${cardComments.cardId} = ${cardId})`,
      })
      .where(eq(cards.id, cardId));
  }

  await db
    .update(messages)
    .set({ deletedAt: now, content: null, mediaUrl: null, shareRef: null, isPinnedInConversation: false })
    .where(inArray(messages.senderId, ids));

  await db.delete(userBlocks).where(inArray(userBlocks.blockerId, ids));
  await db.delete(userBlocks).where(inArray(userBlocks.blockedId, ids));
  await db.delete(contentHides).where(inArray(contentHides.userId, ids));
  await db.delete(legalDocumentAcceptances).where(inArray(legalDocumentAcceptances.userId, ids));

  logger.info({ count: ids.length, ids }, "hard-delete sweep: anonymized accounts past 7-day grace");
  return { processed: ids.length };
}

let interval: NodeJS.Timeout | null = null;
let initialTimeout: NodeJS.Timeout | null = null;

export function startHardDeleteSweep(logger: Logger): void {
  if (interval || initialTimeout) return;
  const intervalMs = 6 * 60 * 60 * 1000;
  initialTimeout = setTimeout(() => {
    initialTimeout = null;
    runHardDeleteSweep(logger).catch((err) => logger.error({ err }, "hard-delete sweep failed (initial)"));
    interval = setInterval(() => {
      runHardDeleteSweep(logger).catch((err) => logger.error({ err }, "hard-delete sweep failed"));
    }, intervalMs);
    interval.unref();
  }, 60_000);
  initialTimeout.unref();
}

export function stopHardDeleteSweep(): void {
  if (initialTimeout) {
    clearTimeout(initialTimeout);
    initialTimeout = null;
  }
  if (interval) {
    clearInterval(interval);
    interval = null;
  }
}

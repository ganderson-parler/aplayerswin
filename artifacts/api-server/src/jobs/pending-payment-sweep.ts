import { createHash } from "node:crypto";
import { and, eq, lt, isNull, inArray, or, sql, count } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  users,
  userProfiles,
  userSubscriptions,
  productPurchases,
  legalDocumentAcceptances,
  passwordResetTokens,
  referralCodes,
  referralLedger,
  referralClicks,
} from "@workspace/db/schema";
import type { Logger } from "pino";

/**
 * SHA-256(lowercased email) — short prefix used in the sweep audit log so
 * we can correlate complaints / manual investigations against a deletion
 * event without writing raw PII to disk.
 */
function hashEmailForAudit(email: string): string {
  return createHash("sha256")
    .update(email.trim().toLowerCase())
    .digest("hex")
    .slice(0, 16);
}

/**
 * Pending-payment sweep (Task #259).
 *
 * Hard-deletes accounts that registered via the public web signup form
 * but never completed payment within 7 days. Such accounts have:
 *   - users.signup_status = 'pending_payment'
 *   - users.created_at < now - 7 days
 *   - no row in user_subscriptions  (never paid Stripe / IAP)
 *   - no row in product_purchases   (never bought a one-off product)
 *   - users.complimentary_access = false
 *
 * Why hard delete (not anonymise like the deletion-grace sweep)?
 *   - These users never reached the paid product. There is no member
 *     content (cards, comments, messages) authored by them to keep
 *     attribution for, because the gate prevented every member-only
 *     write the moment registration finished. A hard delete is both
 *     safe and the right thing to do for App Review hygiene.
 *
 * Cascade order matters because user_profiles + legal_document_acceptances
 * have FK references back to users. We delete the dependent rows first.
 */

const SWEEP_DAYS = 7;
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const INITIAL_DELAY_MS = 90_000;

/**
 * Subquery: ids of users who actually paid (via subscription, IAP, or
 * one-off product). We exclude these from the sweep no matter what
 * their signup_status says, as a defence-in-depth check.
 */
function paidUserIdsSubquery() {
  return sql`(
    SELECT user_id FROM user_subscriptions
    UNION
    SELECT user_id FROM product_purchases
  )`;
}

export async function findPendingSweepCandidates(cutoff: Date): Promise<number[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.signupStatus, "pending_payment"),
        eq(users.complimentaryAccess, false),
        lt(users.createdAt, cutoff),
        isNull(users.deletedAt),
        sql`${users.id} NOT IN ${paidUserIdsSubquery()}`,
      ),
    );
  return rows.map((r) => r.id);
}

export async function deletePendingUsersById(
  ids: number[],
): Promise<{ deletedCount: number; emailHashes: string[] }> {
  if (ids.length === 0) return { deletedCount: 0, emailHashes: [] };
  // Defensive double-check inside the transaction so a race with a
  // late-arriving payment cannot delete a paying customer. Returns the
  // number of users actually deleted (post re-check, may be less than the
  // candidate input length) plus the truncated email-hash list for audit.
  let deletedCount = 0;
  let emailHashes: string[] = [];
  await db.transaction(async (tx) => {
    const safeRows = await tx
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(
        and(
          inArray(users.id, ids),
          eq(users.signupStatus, "pending_payment"),
          eq(users.complimentaryAccess, false),
          sql`${users.id} NOT IN ${paidUserIdsSubquery()}`,
        ),
      );
    const safeIds = safeRows.map((r) => r.id);
    if (safeIds.length === 0) return;

    await purgeUserOwnedFkRowsTx(tx, safeIds);
    await tx.delete(users).where(inArray(users.id, safeIds));
    deletedCount = safeIds.length;
    emailHashes = safeRows.map((r) => hashEmailForAudit(r.email));
  });
  return { deletedCount, emailHashes };
}

/**
 * Delete (or null out) every row that has a non-cascading FK to
 * `users.id` for the given pending-user ids. MUST run inside the same
 * transaction as the final `delete(users)` so a partial failure rolls
 * back cleanly and a paying customer can never be half-deleted.
 *
 * Without this step the parent DELETE raises a foreign_key_violation
 * (PG 23503) the moment a pending user has any of:
 *   - a `referral_ledger` row (created by the public register handler
 *     when a referral code is supplied — extremely common)
 *   - a `referral_clicks.converted_user_id` set (set by register when a
 *     tracked click cookie is present — common)
 *   - a `referral_codes` row (rare for pending — gated — but safe)
 *   - a `password_reset_tokens` row (possible if they tried "forgot
 *     password" without finishing checkout)
 *   - a `legal_document_acceptances` row (always present after register)
 *   - a `user_profiles` row (always present after register)
 *
 * Tables NOT touched here either have ON DELETE CASCADE
 * (push_subscriptions, member_reports) or cannot exist for a pending
 * user because the subscription gate blocks every member-only write
 * (cards, comments, likes, votes, messages, stream_sessions, etc.).
 */
async function purgeUserOwnedFkRowsTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  ids: number[],
): Promise<void> {
  if (ids.length === 0) return;
  // Order matters: delete child rows before parent rows. referral_ledger
  // and referral_clicks reference users (not referral_codes), so they
  // must go before referral_codes.
  await tx
    .update(referralClicks)
    .set({ convertedUserId: null, convertedAt: null })
    .where(inArray(referralClicks.convertedUserId, ids));
  await tx
    .delete(referralLedger)
    .where(or(inArray(referralLedger.referredUserId, ids), inArray(referralLedger.referrerId, ids)));
  await tx.delete(referralCodes).where(inArray(referralCodes.userId, ids));
  await tx.delete(passwordResetTokens).where(inArray(passwordResetTokens.userId, ids));
  await tx
    .delete(legalDocumentAcceptances)
    .where(inArray(legalDocumentAcceptances.userId, ids));
  await tx.delete(userProfiles).where(inArray(userProfiles.userId, ids));
}

export async function runPendingPaymentSweep(logger: Logger): Promise<{ processed: number }> {
  const cutoff = new Date(Date.now() - SWEEP_DAYS * 24 * 60 * 60 * 1000);
  const ids = await findPendingSweepCandidates(cutoff);
  if (ids.length === 0) {
    // Always emit a heartbeat audit line — even on zero-candidate runs —
    // so operators can confirm the scheduled sweep is firing on cadence
    // and not silently failing.
    logger.info(
      { candidates: 0, processed: 0, sweepDays: SWEEP_DAYS, deletedEmailHashes: [] },
      `pending-payment sweep: 0 candidates older than ${SWEEP_DAYS} days`,
    );
    return { processed: 0 };
  }

  const { deletedCount, emailHashes } = await deletePendingUsersById(ids);
  // Single-line summary — count + truncated SHA-256 email hashes — so
  // operators can audit / correlate complaints without raw PII on disk.
  logger.info(
    {
      candidates: ids.length,
      processed: deletedCount,
      sweepDays: SWEEP_DAYS,
      deletedEmailHashes: emailHashes,
    },
    `pending-payment sweep: hard-deleted ${deletedCount} account(s) older than ${SWEEP_DAYS} days that never paid`,
  );
  return { processed: deletedCount };
}

/**
 * Admin "Delete now" path: hard-delete a SINGLE pending_payment user
 * regardless of age, with the same defensive payment guard as the
 * sweep. Returns false if the row no longer matches (already paid, was
 * comped, or already deleted).
 */
export async function deletePendingMember(
  userId: number,
  logger?: Logger,
): Promise<boolean> {
  let deleted = false;
  let emailHash: string | null = null;
  await db.transaction(async (tx) => {
    const safe = await tx
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(
        and(
          eq(users.id, userId),
          eq(users.signupStatus, "pending_payment"),
          eq(users.complimentaryAccess, false),
          sql`${users.id} NOT IN ${paidUserIdsSubquery()}`,
        ),
      )
      .limit(1);
    if (safe.length === 0) return;

    await purgeUserOwnedFkRowsTx(tx, [userId]);
    await tx.delete(users).where(eq(users.id, userId));
    deleted = true;
    emailHash = hashEmailForAudit(safe[0].email);
  });
  if (deleted && logger) {
    logger.info(
      { userId, deletedEmailHashes: [emailHash], processed: 1, manual: true },
      "pending-payment sweep: admin manual delete of 1 pending account",
    );
  }
  return deleted;
}

/**
 * Counts for the admin members tab badge:
 *   total           — every signup_status='pending_payment' row
 *   sweepEligible   — subset that the next nightly sweep will delete
 *                     (older than 7 days, no payment, not comp)
 */
export async function countPendingMembers(): Promise<{ total: number; sweepEligible: number }> {
  const [{ value: total }] = await db
    .select({ value: count() })
    .from(users)
    .where(and(eq(users.signupStatus, "pending_payment"), isNull(users.deletedAt)));

  const cutoff = new Date(Date.now() - SWEEP_DAYS * 24 * 60 * 60 * 1000);
  const eligibleIds = await findPendingSweepCandidates(cutoff);
  return { total: Number(total), sweepEligible: eligibleIds.length };
}

let interval: NodeJS.Timeout | null = null;
let initialTimeout: NodeJS.Timeout | null = null;

export function startPendingPaymentSweep(logger: Logger): void {
  if (interval || initialTimeout) return;
  initialTimeout = setTimeout(() => {
    initialTimeout = null;
    runPendingPaymentSweep(logger).catch((err) =>
      logger.error({ err }, "pending-payment sweep failed (initial)"),
    );
    interval = setInterval(() => {
      runPendingPaymentSweep(logger).catch((err) =>
        logger.error({ err }, "pending-payment sweep failed"),
      );
    }, SWEEP_INTERVAL_MS);
    interval.unref();
  }, INITIAL_DELAY_MS);
  initialTimeout.unref();
}

export function stopPendingPaymentSweep(): void {
  if (initialTimeout) {
    clearTimeout(initialTimeout);
    initialTimeout = null;
  }
  if (interval) {
    clearInterval(interval);
    interval = null;
  }
}

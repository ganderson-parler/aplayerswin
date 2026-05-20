import type { Request, Response, NextFunction } from "express";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { db } from "@workspace/db";
import { users, userSubscriptions } from "@workspace/db/schema";

/**
 * Hard subscription gate (Task #259).
 *
 * Non-admin, non-comp users without an active/trialing subscription
 * cannot reach the member-facing data APIs (feed, member directory,
 * messaging, streaming, notifications). They get 403 with a
 * machine-readable code so the client can route them to either the
 * checkout (`needsSignup`) or the recovery banner on /app/billing
 * (`needsRecovery`).
 *
 * The middleware always runs **after** `requireAuth` so `req.user` is
 * present.
 *
 * Bypass when ANY of:
 *   - role === 'admin'
 *   - users.complimentary_access === true
 *   - latest user_subscriptions.status in {'active','trialing'}
 *
 * Otherwise responds 403:
 *   {
 *     error: "Active subscription required",
 *     code: "SUBSCRIPTION_REQUIRED",
 *     requiresSubscription: true,
 *     subscriptionStatus: <string|null>,
 *     signupStatus: 'pending_payment'|'active',
 *   }
 *
 * In-memory TTL cache (30 s) keeps the gate cheap on hot paths.
 * Webhooks / IAP verification call `invalidateSubscriptionGateCache`
 * the moment a payment lands so users are unblocked within a single
 * round-trip.
 */

type GateState = {
  bypass: boolean;
  signupStatus: string;
  subscriptionStatus: string | null;
  // Reason captured for client-side messaging when bypass=false.
  reason: "needs_signup" | "needs_recovery" | null;
};

const GATE_TTL_MS = 30 * 1000;
const cache = new Map<number, { expiresAt: number; state: GateState }>();

const ENTITLED_STATUSES = new Set(["active", "trialing"]);

export function invalidateSubscriptionGateCache(userId: number): void {
  cache.delete(userId);
}

async function loadGateState(userId: number): Promise<GateState> {
  const cached = cache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached.state;

  const [user] = await db
    .select({
      role: users.role,
      complimentaryAccess: users.complimentaryAccess,
      signupStatus: users.signupStatus,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!user) {
    // Unknown user (extremely rare race — JWT outlived the row). Treat
    // as not entitled; the route's own auth/state checks will likely
    // 401 first.
    const state: GateState = {
      bypass: false,
      signupStatus: "active",
      subscriptionStatus: null,
      reason: "needs_signup",
    };
    cache.set(userId, { expiresAt: Date.now() + GATE_TTL_MS, state });
    return state;
  }

  if (user.role === "admin" || user.complimentaryAccess) {
    const state: GateState = {
      bypass: true,
      signupStatus: user.signupStatus ?? "active",
      subscriptionStatus: null,
      reason: null,
    };
    cache.set(userId, { expiresAt: Date.now() + GATE_TTL_MS, state });
    return state;
  }

  // We pick the most recently-created subscription so a cancelled-then-
  // re-subscribed user is treated by the latest record. The schema enforces
  // one row per user via a UNIQUE(user_id) constraint, but we explicitly
  // ORDER BY + LIMIT 1 so any data drift (manual fixes, imports, future
  // schema changes) cannot make entitlement non-deterministic.
  const subs = await db
    .select({ status: userSubscriptions.status })
    .from(userSubscriptions)
    .where(eq(userSubscriptions.userId, userId))
    .orderBy(desc(userSubscriptions.createdAt), desc(userSubscriptions.id))
    .limit(1);

  const subscriptionStatus = subs.length > 0 ? subs[0].status : null;
  const isEntitled = subscriptionStatus !== null && ENTITLED_STATUSES.has(subscriptionStatus);

  let reason: GateState["reason"] = null;
  if (!isEntitled) {
    // No subscription row at all → user has never paid. Anything else
    // means we previously had one (cancelled / past_due / unpaid /
    // incomplete / paused / inBillingRetry / etc.) and the user needs
    // to *recover* rather than start fresh.
    reason = subs.length === 0 ? "needs_signup" : "needs_recovery";
  }

  const state: GateState = {
    bypass: isEntitled,
    signupStatus: user.signupStatus ?? "active",
    subscriptionStatus,
    reason,
  };
  cache.set(userId, { expiresAt: Date.now() + GATE_TTL_MS, state });
  return state;
}

export async function requireActiveSubscription(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const userId = req.user?.userId;
  if (!userId) {
    // requireAuth should run before us; if it didn't, fail closed.
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const state = await loadGateState(userId);
    if (state.bypass) {
      next();
      return;
    }

    res.status(403).json({
      error: "Active subscription required",
      code: "SUBSCRIPTION_REQUIRED",
      requiresSubscription: true,
      subscriptionStatus: state.subscriptionStatus,
      signupStatus: state.signupStatus,
      reason: state.reason,
    });
  } catch (err) {
    req.log?.error?.({ err, userId }, "Subscription gate failed; denying request");
    res.status(503).json({ error: "Subscription gate unavailable, please retry" });
  }
}

/**
 * Given a list of candidate user ids, returns the subset that are
 * "entitled" — admins, complimentary-access accounts, or users with a
 * `user_subscriptions` row in `active`/`trialing`. Mirrors the same
 * three-way rule that `loadGateState` applies to the *caller*, but
 * applied to *result rows* so non-paying accounts can be filtered out
 * of member-facing list responses.
 *
 * Implemented as one batched users select (admin/comp matches) plus
 * one batched user_subscriptions select (entitled-status matches),
 * unioned in memory. Always two queries regardless of input size.
 *
 * Returns an empty Set for an empty input.
 */
export async function filterEntitledUserIds(userIds: number[]): Promise<Set<number>> {
  const entitled = new Set<number>();
  if (userIds.length === 0) return entitled;

  const [byUser, bySub] = await Promise.all([
    db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          inArray(users.id, userIds),
          or(eq(users.role, "admin"), eq(users.complimentaryAccess, true)),
        ),
      ),
    db
      .select({ userId: userSubscriptions.userId })
      .from(userSubscriptions)
      .where(
        and(
          inArray(userSubscriptions.userId, userIds),
          inArray(userSubscriptions.status, [...ENTITLED_STATUSES]),
        ),
      ),
  ]);

  for (const row of byUser) entitled.add(row.id);
  for (const row of bySub) entitled.add(row.userId);
  return entitled;
}

/**
 * Idempotent flip from `pending_payment` → `active`. Called from the
 * Stripe webhook (checkout.session.completed / invoice.payment_succeeded
 * / customer.subscription.updated when entitled), Apple IAP verify,
 * Google IAP verify, and the admin complimentary-access toggle.
 *
 * Always invalidates the gate cache so the user is unblocked on their
 * next request.
 */
export async function markUserSignupActive(userId: number): Promise<void> {
  await db
    .update(users)
    .set({ signupStatus: "active" })
    .where(eq(users.id, userId));
  invalidateSubscriptionGateCache(userId);
}

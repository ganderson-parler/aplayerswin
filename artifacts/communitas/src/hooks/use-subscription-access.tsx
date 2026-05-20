import { useQuery } from "@tanstack/react-query";
import { billingApi } from "@/lib/billing-api";
import { useAuth } from "@/hooks/use-auth";

export type SubscriptionAccessState =
  | { status: "loading" }
  | { status: "allowed" }
  | { status: "needsSignup" }
  | { status: "needsRecovery"; source: string | null };

// While `status` is still `active`/`trialing`, a true `inBillingRetry` flag is
// the Apple grace window — the user must keep access. Recovery only triggers
// when the server has actually moved them out of an active state.
const ACTIVE_STATUSES = new Set(["active", "trialing"]);

// `cancelled` belongs in recovery (not signup) — the user already had a
// subscription, so we want forced billing flow with logout/delete affordances,
// not the new-customer /checkout funnel.
const RECOVERY_STATUSES = new Set([
  "past_due",
  "unpaid",
  "incomplete",
  "incomplete_expired",
  "cancelled",
]);

// Single shared cache key so every component that calls this hook (the
// gate, the billing page, future surfaces) reads the same response and
// invalidations propagate. Aligned with billingApi.getSubscription so it
// can be invalidated centrally on plan changes / IAP confirmations.
export const SUBSCRIPTION_ACCESS_QUERY_KEY = ["billing", "subscription"] as const;

type SubResponse = {
  subscription: { status: string; source: string | null; inBillingRetry?: boolean | null } | null;
  entitlements: { source: string | null; expiresAt: string | null } | null;
};

export function useSubscriptionAccess(): SubscriptionAccessState {
  const { user, isLoading: authLoading } = useAuth();

  // Bypass paths that don't need a /billing/subscription roundtrip:
  //   - admin role (platform operator)
  //   - server-authoritative complimentary_access flag from /auth/me
  // These are checked BEFORE the network query is enabled so a comp user
  // is never accidentally bounced to /checkout while the request is in
  // flight or if entitlements are absent/stale.
  const userComp = !!(user as unknown as { complimentaryAccess?: boolean } | null)?.complimentaryAccess;
  const userIsAdmin = user?.role === "admin";
  const allowedFromAuth = !!user && (userIsAdmin || userComp);

  const { data, isPending, isError } = useQuery<SubResponse>({
    queryKey: SUBSCRIPTION_ACCESS_QUERY_KEY,
    queryFn: () => billingApi.getSubscription() as Promise<SubResponse>,
    // Only hit the network when we actually need a subscription decision.
    enabled: !authLoading && !!user && !allowedFromAuth,
    staleTime: 30_000,
    retry: false,
  });

  if (authLoading) return { status: "loading" };

  // Pass-through when there is no user. ProtectedRoute (which wraps this
  // gate) will issue the /auth redirect — if we returned `loading` here
  // the unauthenticated visitor would spin forever instead.
  if (!user) return { status: "allowed" };

  if (allowedFromAuth) return { status: "allowed" };

  if (isPending) return { status: "loading" };

  // On error, fall through to the new-customer funnel so the user can
  // recover by signing up / paying again rather than getting stuck.
  if (isError || !data) return { status: "needsSignup" };

  const sub = data.subscription;
  const ent = data.entitlements;

  const compEntitlement =
    ent && ent.source === "complimentary" &&
    (!ent.expiresAt || new Date(ent.expiresAt) > new Date());
  if (compEntitlement) return { status: "allowed" };

  // Active/trialing always passes — including Apple's `inBillingRetry`
  // grace window where the server keeps `status='active'` but flags
  // that a renewal is being retried.
  if (sub && ACTIVE_STATUSES.has(sub.status)) return { status: "allowed" };

  if (sub && RECOVERY_STATUSES.has(sub.status)) {
    return { status: "needsRecovery", source: sub.source };
  }

  return { status: "needsSignup" };
}

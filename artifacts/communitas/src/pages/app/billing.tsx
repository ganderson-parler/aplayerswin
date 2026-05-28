import { useState, useEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import { billingApi } from "@/lib/billing-api";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  CreditCard, Loader2, Star, CheckCircle, Crown, ArrowRight, Calendar, AlertTriangle, LogOut, Trash2, XCircle, RotateCcw,
} from "lucide-react";
import { format } from "date-fns";
import { EmptyState } from "@/components/ui/empty-state";
import { isNativePlatform, platform, isIOS, isAndroid } from "@/lib/capacitor";
import { restoreIapPurchases } from "@/lib/iap-restore";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// True only when running inside the Capacitor iOS shell. App Review requires
// that the in-app recovery affordance for IAP customers deep-link into the
// platform's subscription manager — not pop a web Stripe portal.
const isIosNative = isNativePlatform && platform === "ios";

// Apple's documented in-app deep link to the user's subscription manager.
// Try the native deep link first; if the page is still here a moment
// later (e.g. iOS Simulator, or no Subscriptions sheet handler) fall
// back to the public https URL so the experience never feels broken.
function openAppStoreSubscriptions() {
  window.location.href = APP_STORE_SUBSCRIPTIONS_URL;
  setTimeout(() => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      window.location.href = "https://apps.apple.com/account/subscriptions";
    }
  }, 1200);
}

// `itms-apps://` opens the App Store app directly on iOS; the http(s)
// equivalent shows a "Open in App Store?" prompt and is rejected by App
// Review for in-app recovery flows.
const APP_STORE_SUBSCRIPTIONS_URL = "itms-apps://apps.apple.com/account/subscriptions";

function isRecoveryMode(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("recover") === "1";
}

type Plan = {
  id: number; name: string; description: string | null;
  priceMonthly: number; priceAnnual: number;
  features: string[] | null;
  isFeatured: boolean; isActive: boolean;
};

type Subscription = {
  id: number; planId: number; source: string; status: string; inBillingRetry?: boolean;
  billingInterval: string | null;
  currentPeriodStart: string | null; currentPeriodEnd: string | null;
  cancelledAt: string | null;
};

type Entitlement = {
  planLevel: string; features: Record<string, unknown>; source: string;
  expiresAt: string | null;
};

export default function BillingPage() {
  const { toast } = useToast();
  const { logout, user } = useAuth();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [currentPlan, setCurrentPlan] = useState<Plan | null>(null);
  const [entitlements, setEntitlements] = useState<Entitlement | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkingOut, setCheckingOut] = useState<number | null>(null);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [interval, setInterval] = useState<"monthly" | "annual">("monthly");
  const [restoring, setRestoring] = useState(false);
  const recoveryMode = isRecoveryMode();
  // App Review 3.1.1: Restore Purchases must be reachable from the
  // account/billing surface on every IAP-using platform.
  const isStoreNative = isNativePlatform && (isIOS || isAndroid);
  const restoreStoreName = isIOS ? "App Store" : "Google Play";

  // Complimentary/admin access: derived after data loads so it covers
  // both the server-authoritative user flag AND the entitlements row.
  // Either source is sufficient — no paywall should be shown to these users.
  const isComped =
    user?.role === "admin" ||
    !!(user as unknown as { complimentaryAccess?: boolean } | null)?.complimentaryAccess ||
    (entitlements?.source === "complimentary" &&
      (!entitlements.expiresAt || new Date(entitlements.expiresAt) > new Date()));

  const handleRestorePurchases = async () => {
    setRestoring(true);
    try {
      const allPlans = await billingApi.listPlans();
      const result = await restoreIapPurchases(allPlans);
      if (result.unavailable) {
        toast({
          variant: "destructive",
          description: `Restore is only available inside the ${restoreStoreName} version of the app.`,
        });
      } else if (result.lastError && result.restoredCount === 0) {
        // StoreKit returned receipts but our backend rejected all of
        // them — surface the real failure rather than the misleading
        // "no purchases" copy.
        toast({
          variant: "destructive",
          description: `Restore failed: ${result.lastError}`,
        });
      } else if (result.restoredCount === 0) {
        toast({
          description: `No previous purchases were found on this ${restoreStoreName} account.`,
        });
      } else {
        toast({
          description: `Restored ${result.restoredCount} purchase${result.restoredCount === 1 ? "" : "s"}. Refreshing your membership…`,
        });
        await loadData();
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Restore failed";
      toast({ variant: "destructive", description: msg });
    } finally {
      setRestoring(false);
    }
  };

  const loadData = async () => {
    setLoading(true);
    try {
      const [plansData, subData] = await Promise.all([
        billingApi.listPlans(),
        billingApi.getSubscription(),
      ]);
      setPlans(plansData);
      setSubscription(subData.subscription);
      setCurrentPlan(subData.plan);
      setEntitlements(subData.entitlements);
    } catch {
      toast({ variant: "destructive", description: "Failed to load billing info" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadData(); }, []);

  const formatPrice = (cents: number) => `$${(cents / 100).toFixed(2)}`;

  const handleOpenPortal = async () => {
    setOpeningPortal(true);
    try {
      const result = await billingApi.createPortalSession();
      if (result.url) {
        window.location.href = result.url;
      } else {
        toast({ variant: "destructive", description: "Could not open billing portal" });
      }
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setOpeningPortal(false);
    }
  };

  const handleOpenPortalNewTab = async () => {
    setOpeningPortal(true);
    const tab = window.open("", "_blank");
    try {
      const result = await billingApi.createPortalSession();
      if (result.url && tab) {
        tab.location.href = result.url;
      } else if (result.url) {
        window.location.href = result.url;
      } else {
        tab?.close();
        toast({ variant: "destructive", description: "Could not open billing portal" });
      }
    } catch (e: any) {
      tab?.close();
      toast({ variant: "destructive", description: e.message });
    } finally {
      setOpeningPortal(false);
    }
  };

  const handleManageStoreSubscription = () => {
    const source = subscription?.source;
    if (source === "apple_iap") {
      openAppStoreSubscriptions();
    } else if (source === "google_play") {
      const pkg = (import.meta.env.VITE_ANDROID_PACKAGE_NAME as string | undefined) || "";
      const url = pkg
        ? `https://play.google.com/store/account/subscriptions?package=${encodeURIComponent(pkg)}`
        : "https://play.google.com/store/account/subscriptions";
      window.location.href = url;
    }
  };

  const handleCancelSubscription = async () => {
    setCancelling(true);
    try {
      const result = await billingApi.cancelSubscription();
      // Optimistic pending-cancel: keep entitled status, stamp cancelledAt.
      setSubscription((prev) => prev ? {
        ...prev,
        cancelledAt: new Date().toISOString(),
        currentPeriodEnd: result.currentPeriodEnd ?? prev.currentPeriodEnd,
      } : prev);
      setConfirmCancelOpen(false);
      toast({ description: "Subscription cancelled. You'll keep access until your renewal date." });
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message || "Could not cancel subscription" });
    } finally {
      setCancelling(false);
    }
  };

  const handleResumeSubscription = async () => {
    setResuming(true);
    try {
      const result = await billingApi.resumeSubscription();
      setSubscription((prev) => prev ? {
        ...prev,
        status: result.status,
        cancelledAt: null,
      } : prev);
      toast({ description: "Subscription resumed. You're all set." });
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message || "Could not resume subscription" });
    } finally {
      setResuming(false);
    }
  };

  const handleCheckout = async (planId: number) => {
    // On iOS native, always use the StoreKit/IAP flow — never Stripe.
    // Apple guideline 3.1.1 prohibits directing iOS users to external
    // payment processors for in-app purchases.
    if (isIosNative) {
      window.location.href = `/checkout?forceIosPaywall=1&planId=${planId}&interval=${interval}`;
      return;
    }
    setCheckingOut(planId);
    try {
      const result = await billingApi.checkout({ planId, interval });
      if (result.url) {
        window.location.href = result.url;
      } else {
        toast({ description: "Checkout session created" });
      }
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setCheckingOut(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  // Recovery affordance routes by SUBSCRIPTION SOURCE, not platform.
  // A Stripe-source member who opens the iOS app to recover should be
  // sent to the Stripe portal (where their subscription actually lives)
  // — sending them to App Store → Subscriptions would show no Lions
  // Not Sheep entry and confuse them. Conversely an IAP-source member
  // on web (rare, but possible during cross-device login) must still
  // be sent to their store. Only when there's no subscription record
  // at all do we fall back to the platform default.
  const isIapSource = subscription?.source === "apple_iap" || subscription?.source === "google_play";
  const isStripeSource = subscription?.source === "stripe";
  const useStoreRecovery = isIapSource || (!isStripeSource && isIosNative);

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <header className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <p className="text-muted-foreground">Manage your subscription and unlock premium features.</p>
        </div>
        {isStoreNative && (
          <Button
            variant="outline"
            size="sm"
            onClick={handleRestorePurchases}
            disabled={restoring}
            className="gap-2 shrink-0"
            data-testid="button-restore-purchases-billing"
          >
            {restoring ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <RotateCcw className="w-4 h-4" />
            )}
            Restore Purchases
          </Button>
        )}
      </header>

      {recoveryMode && (
        <div className="bg-amber-500/10 border-2 border-amber-500/50 rounded-xl p-5 space-y-4" data-testid="recovery-banner">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="flex-1">
              <h3 className="text-base font-semibold text-foreground mb-1">
                Update payment to continue
              </h3>
              <p className="text-sm text-muted-foreground">
                Your subscription is no longer active. Restore your payment method to regain access to the Den, or sign out / delete your account.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {useStoreRecovery ? (
              <Button
                onClick={() => {
                  // Route by source first; fall back to App Store on
                  // iOS-native when source is missing/unknown.
                  if (subscription?.source === "google_play") {
                    handleManageStoreSubscription();
                    return;
                  }
                  openAppStoreSubscriptions();
                }}
                className="gap-2"
                data-testid="button-recovery-iap"
              >
                <CreditCard className="w-4 h-4" />
                {subscription?.source === "google_play" ? "Manage in Play Store" : "Manage in App Store"}
              </Button>
            ) : (
              <Button onClick={handleOpenPortal} disabled={openingPortal} className="gap-2" data-testid="button-recovery-update">
                {openingPortal ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
                Update payment method
              </Button>
            )}
            <Button variant="outline" onClick={() => logout()} className="gap-2" data-testid="button-recovery-logout">
              <LogOut className="w-4 h-4" /> Log out
            </Button>
            <Button
              variant="ghost"
              onClick={() => { window.location.href = "/app/account-delete"; }}
              className="gap-2 text-destructive hover:text-destructive"
              data-testid="button-recovery-delete"
            >
              <Trash2 className="w-4 h-4" /> Delete account
            </Button>
          </div>
        </div>
      )}

      {!recoveryMode && subscription && (
        ["past_due", "unpaid", "incomplete", "incomplete_expired"].includes(subscription.status) ||
        subscription.inBillingRetry === true
      ) && (
        <div className="bg-destructive/10 border border-destructive/40 rounded-xl p-5 flex items-start gap-4">
          <div className="shrink-0 mt-0.5">
            <AlertTriangle className="w-5 h-5 text-destructive" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-base font-semibold text-foreground mb-1">
              Your last payment didn't go through
            </h3>
            {subscription.source === "apple_iap" ? (
              <>
                <p className="text-sm text-muted-foreground mb-4">
                  Your Apple subscription renewal failed. Apple is retrying — open your App Store
                  subscription settings to update your payment method. Your access will be
                  restored as soon as the next attempt succeeds.
                </p>
                <Button onClick={handleManageStoreSubscription} className="gap-2">
                  <CreditCard className="w-4 h-4" />
                  Manage in App Store
                </Button>
              </>
            ) : subscription.source === "google_play" ? (
              <>
                <p className="text-sm text-muted-foreground mb-4">
                  Your Google Play subscription renewal failed. Google is retrying — open your
                  Play Store subscription settings to update your payment method. Your access
                  will be restored as soon as the next attempt succeeds.
                </p>
                <Button onClick={handleManageStoreSubscription} className="gap-2">
                  <CreditCard className="w-4 h-4" />
                  Manage in Play Store
                </Button>
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground mb-4">
                  Your card was declined or expired. Update your payment method below and we'll
                  automatically retry the charge — your access will be restored as soon as it succeeds.
                </p>
                <Button
                  onClick={handleOpenPortal}
                  disabled={openingPortal}
                  className="gap-2"
                  variant="default"
                >
                  {openingPortal ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CreditCard className="w-4 h-4" />
                  )}
                  Update payment method
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {!recoveryMode && subscription && currentPlan && (() => {
        const isStripe = subscription.source === "stripe";
        const isIap = subscription.source === "apple_iap" || subscription.source === "google_play";
        // Pending-cancel: scheduled but still entitled. Excludes IAP
        // refund/expiry rows that legitimately set status="cancelled".
        const periodEndDate = subscription.currentPeriodEnd ? new Date(subscription.currentPeriodEnd) : null;
        const pendingCancel =
          !!subscription.cancelledAt &&
          (subscription.status === "active" || subscription.status === "trialing") &&
          !!periodEndDate && periodEndDate.getTime() > Date.now();
        const periodEndLabel = subscription.currentPeriodEnd
          ? format(new Date(subscription.currentPeriodEnd), "MMM d, yyyy")
          : null;
        return (
          <div className="bg-card border border-primary/20 rounded-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <Crown className="w-5 h-5 text-primary" />
                  <h2 className="text-xl font-semibold text-foreground">{currentPlan.name}</h2>
                  <Badge variant={subscription.status === "active" ? "default" : "secondary"}>
                    {pendingCancel ? "cancels soon" : subscription.status}
                  </Badge>
                </div>
                {currentPlan.description && (
                  <p className="text-muted-foreground text-sm mb-1">{currentPlan.description}</p>
                )}
                <p
                  className="text-xs text-muted-foreground mb-3"
                  data-testid="text-billing-source"
                >
                  Billed through{" "}
                  {subscription.source === "apple_iap"
                    ? "Apple"
                    : subscription.source === "google_play"
                      ? "Google Play"
                      : "Stripe (web)"}
                </p>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                  {subscription.billingInterval && (
                    <span className="capitalize">{subscription.billingInterval} billing</span>
                  )}
                  {periodEndLabel && (
                    <span className="flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5" />
                      {pendingCancel ? `Cancels on ${periodEndLabel}` : `Renews ${periodEndLabel}`}
                    </span>
                  )}
                </div>
              </div>
              <div className="text-right">
                <p className="text-2xl font-bold text-foreground">
                  {formatPrice(subscription.billingInterval === "annual" ? currentPlan.priceAnnual : currentPlan.priceMonthly)}
                </p>
                <p className="text-xs text-muted-foreground">
                  /{subscription.billingInterval === "annual" ? "year" : "month"}
                </p>
              </div>
            </div>

            {pendingCancel && (
              <div className="flex items-start gap-2 text-sm bg-amber-500/10 border border-amber-500/30 rounded-lg p-3">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <p className="text-foreground/90">
                  Your subscription is set to cancel{periodEndLabel ? ` on ${periodEndLabel}` : ""}.
                  You'll keep full access until then. Resume anytime before that date to keep your membership.
                </p>
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-1">
              {isStripe && (
                <Button
                  variant="outline"
                  onClick={handleOpenPortalNewTab}
                  disabled={openingPortal}
                  className="gap-2"
                  data-testid="button-manage-billing"
                >
                  {openingPortal ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
                  Manage billing
                </Button>
              )}
              {isStripe && pendingCancel && (
                <Button
                  onClick={handleResumeSubscription}
                  disabled={resuming}
                  className="gap-2"
                  data-testid="button-resume-subscription"
                >
                  {resuming ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                  Resume subscription
                </Button>
              )}
              {isStripe && !pendingCancel && (
                <Button
                  variant="ghost"
                  onClick={() => setConfirmCancelOpen(true)}
                  className="gap-2 text-destructive hover:text-destructive"
                  data-testid="button-cancel-subscription"
                >
                  <XCircle className="w-4 h-4" />
                  Cancel subscription
                </Button>
              )}
              {isIap && (
                <Button
                  variant="outline"
                  onClick={handleManageStoreSubscription}
                  className="gap-2"
                  data-testid="button-manage-store-subscription"
                >
                  <CreditCard className="w-4 h-4" />
                  {subscription.source === "apple_iap" ? "Manage in App Store" : "Manage in Play Store"}
                </Button>
              )}
            </div>
          </div>
        );
      })()}

      <AlertDialog open={confirmCancelOpen} onOpenChange={setConfirmCancelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel your subscription?</AlertDialogTitle>
            <AlertDialogDescription>
              {subscription?.currentPeriodEnd ? (
                <>You'll keep full access until <strong>{format(new Date(subscription.currentPeriodEnd), "MMM d, yyyy")}</strong>, then your membership will end and you'll lose access to member-only features. You can resume anytime before that date.</>
              ) : (
                <>Your membership will end at the close of your current billing period. You can resume anytime before then.</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelling}>Keep my membership</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleCancelSubscription(); }}
              disabled={cancelling}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-cancel"
            >
              {cancelling ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
              Yes, cancel
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Comped / admin users: show access confirmation, hide all paywall UI */}
      {!recoveryMode && isComped && !subscription && (
        <div className="bg-card border border-primary/20 rounded-xl p-6 flex items-start gap-4">
          <Crown className="w-6 h-6 text-primary shrink-0 mt-0.5" />
          <div>
            <h3 className="text-lg font-semibold text-foreground mb-1">Complimentary Access</h3>
            <p className="text-muted-foreground text-sm">
              Your account has been granted full access. No subscription is required.
            </p>
          </div>
        </div>
      )}

      {!recoveryMode && !isComped && !subscription && (
        <div className="bg-muted/50 border border-border rounded-xl p-6 text-center">
          <CreditCard className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
          <h3 className="text-lg font-medium text-foreground mb-1">No active subscription</h3>
          <p className="text-muted-foreground text-sm">Choose a plan below to unlock premium features.</p>
        </div>
      )}

      {!recoveryMode && !isComped && (<div>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-semibold text-foreground">Available Plans</h2>
          {plans.some(p => p.priceAnnual > 0) && (
            <div className="flex gap-1 bg-muted p-1 rounded-lg">
              <button
                onClick={() => setInterval("monthly")}
                className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all ${
                  interval === "monthly" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"
                }`}
              >
                Monthly
              </button>
              <button
                onClick={() => setInterval("annual")}
                className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all ${
                  interval === "annual" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"
                }`}
              >
                Annual
                <span className="ml-1 text-xs text-primary">Save ~15%</span>
              </button>
            </div>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {plans.map((plan) => {
            const isCurrentPlan = subscription?.planId === plan.id;
            const price = (interval === "annual" && plan.priceAnnual > 0) ? plan.priceAnnual : plan.priceMonthly;

            return (
              <div
                key={plan.id}
                className={`bg-card border rounded-xl p-6 relative ${
                  plan.isFeatured ? "border-primary/50 ring-1 ring-primary/20" : "border-border"
                }`}
              >
                {plan.isFeatured && (
                  <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                    <Badge className="gap-1 bg-primary text-primary-foreground">
                      <Star className="w-3 h-3" /> Most Popular
                    </Badge>
                  </div>
                )}

                <div className="mb-4">
                  <h3 className="text-lg font-semibold text-foreground">{plan.name}</h3>
                  {plan.description && (
                    <p className="text-sm text-muted-foreground mt-1">{plan.description}</p>
                  )}
                </div>

                <div className="mb-4">
                  <span className="text-3xl font-bold text-foreground">{formatPrice(price)}</span>
                  <span className="text-muted-foreground text-sm">/{interval === "annual" ? "year" : "month"}</span>
                </div>

                {plan.features && plan.features.length > 0 && (
                  <ul className="space-y-2 mb-6">
                    {plan.features.map((f, i) => (
                      <li key={`${f}-${i}`} className="flex items-start gap-2 text-sm">
                        <CheckCircle className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                        <span className="text-muted-foreground">{f}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {isCurrentPlan ? (
                  <Button disabled className="w-full gap-2">
                    <CheckCircle className="w-4 h-4" /> Current Plan
                  </Button>
                ) : (
                  <Button
                    onClick={() => handleCheckout(plan.id)}
                    disabled={checkingOut === plan.id}
                    className="w-full gap-2"
                    variant={plan.isFeatured ? "default" : "outline"}
                  >
                    {checkingOut === plan.id ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ArrowRight className="w-4 h-4" />
                    )}
                    {subscription ? "Switch Plan" : "Get Started"}
                  </Button>
                )}
              </div>
            );
          })}
        </div>

        {plans.length === 0 && (
          <EmptyState
            icon={CreditCard}
            title="No plans available yet"
            description="Subscription plans are on the way. Check back soon."
          />
        )}
      </div>)}
    </div>
  );
}

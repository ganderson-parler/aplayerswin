import { useState, useEffect, useRef, useMemo } from "react";
import { useLocation, useSearch } from "wouter";
import { loadStripe } from "@stripe/stripe-js";
import { Elements, CardElement, useStripe, useElements } from "@stripe/react-stripe-js";
import { useAuth } from "@/hooks/use-auth";
import { billingApi, BillingApiError } from "@/lib/billing-api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Loader2, Shield, CheckCircle, CreditCard, Eye, EyeOff,
  ShieldCheck, RotateCcw,
  Crown, Users, Zap, ChevronLeft,
} from "lucide-react";
import { usePlatformSettings, resolveLogoSrc } from "@/hooks/use-platform-settings";

import { getApiBaseUrl, isNativePlatform, isIOS, isAndroid } from "@/lib/capacitor";
import { legalApi } from "@/lib/safety-api";
import { restoreIapPurchases } from "@/lib/iap-restore";
import { useToast } from "@/hooks/use-toast";
import { Checkbox } from "@/components/ui/checkbox";
import { Link } from "wouter";

type Plan = {
  id: number;
  name: string;
  description: string | null;
  priceMonthly: number;
  priceAnnual: number;
  features: string[] | null;
  isFeatured: boolean;
  isActive: boolean;
  appleProductIdMonthly?: string | null;
  appleProductIdAnnual?: string | null;
  googleProductIdMonthly?: string | null;
  googleProductIdAnnual?: string | null;
};

const STRIPE_KEY = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY;

const stripePromise = STRIPE_KEY
  ? (async () => {
      try {
        const resp = await fetch(`${getApiBaseUrl()}api/billing/config`);
        const json = await resp.json();
        const connectedAccountId = json?.data?.connectedAccountId;
        return loadStripe(STRIPE_KEY, connectedAccountId ? { stripeAccount: connectedAccountId } : {});
      } catch {
        return loadStripe(STRIPE_KEY);
      }
    })()
  : null;

function formatPrice(cents: number) {
  const dollars = cents / 100;
  const hasCents = cents % 100 !== 0;
  return `$${dollars.toFixed(hasCents ? 2 : 0)}`;
}

const SUPPORT_EMAIL = "support@lionsnotsheepden.com";

// When /billing/checkout-confirm 500s with `retryable: true`, Stripe has
// already taken the customer's money and the webhook backstop is racing
// us to provision the user from the same pending_checkouts row. Poll the
// endpoint a handful of times before giving up so the typical flow
// recovers silently instead of showing a generic "Something went wrong".
const CONFIRM_POLL_ATTEMPTS = 10;
const CONFIRM_POLL_INTERVAL_MS = 3000;
const PAYMENT_TAKEN_BUT_PENDING_MSG =
  `Your payment went through, but we're still finalizing your account. ` +
  `Please refresh in a minute — if you still can't sign in, contact ${SUPPORT_EMAIL} ` +
  `with your email address and we'll sort it out.`;

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function confirmCheckoutWithRetry(
  data: { subscriptionId: string; checkoutToken: string },
  onAttempt?: (attempt: number, total: number) => void,
): Promise<{ token: string }> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= CONFIRM_POLL_ATTEMPTS; attempt++) {
    try {
      onAttempt?.(attempt, CONFIRM_POLL_ATTEMPTS);
      return await billingApi.checkoutConfirm(data);
    } catch (err) {
      lastErr = err;
      const retryable = err instanceof BillingApiError && err.retryable;
      if (!retryable || attempt === CONFIRM_POLL_ATTEMPTS) {
        throw err;
      }
      await sleep(CONFIRM_POLL_INTERVAL_MS);
    }
  }
  throw lastErr;
}

const PLAN_BENEFITS: [string, string][] = [
  ["elite", "Unlock your full potential with VIP access."],
  ["pro", "Accelerate your growth with advanced resources."],
  ["den", "Build the foundation. Start your transformation."],
];

function getPlanBenefit(planName: string): string {
  const key = planName.toLowerCase();
  for (const [match, benefit] of PLAN_BENEFITS) {
    if (key.includes(match)) return benefit;
  }
  return "Transform every area of your life.";
}

function FoundingMemberBanner() {
  return (
    <div className="flex items-center justify-center gap-2 text-sm text-primary bg-primary/5 border border-primary/15 rounded-lg px-4 py-2.5">
      <Users className="w-4 h-4 shrink-0" />
      <span className="font-medium">Founding member enrollment is open — lock in your rate today.</span>
    </div>
  );
}

function HeroSection({ logoSrc, appName }: { logoSrc: string; appName: string }) {
  return (
    <div className="text-center mb-10 space-y-6">
      <img
        src={logoSrc}
        alt={appName}
        className="h-14 md:h-16 mx-auto"

      />

      <div className="space-y-3">
        <h1 className="text-4xl md:text-5xl font-bold text-foreground font-serif leading-[1.1] tracking-tight">
          Stop Following.<br />
          <span className="text-primary">Start Leading.</span>
        </h1>
        <p className="text-lg text-muted-foreground max-w-xl mx-auto leading-relaxed">
          Join a Den of men committed to mastering every area of life.
          No excuses. No shortcuts. Just results.
        </p>
      </div>

      <FoundingMemberBanner />
    </div>
  );
}

function GuaranteeBadge({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center gap-3 rounded-xl border border-primary/20 bg-primary/5 p-3 ${className}`}>
      <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
        <RotateCcw className="w-5 h-5 text-primary" />
      </div>
      <div>
        <p className="text-sm font-semibold text-foreground">30-Day Money-Back Guarantee</p>
        <p className="text-xs text-muted-foreground">Not for you? Get a full refund, no questions asked.</p>
      </div>
    </div>
  );
}

function ValueSidebar({ plan, interval, hasAnnual }: { plan: Plan; interval: "monthly" | "annual"; hasAnnual: boolean }) {
  const price = interval === "monthly" ? plan.priceMonthly : plan.priceAnnual;

  return (
    <div className="space-y-5">
      <div className="bg-card border border-border rounded-xl p-5">
        <div className="flex items-start justify-between mb-4">
          <div>
            <h3 className="text-lg font-bold text-foreground font-serif">{plan.name}</h3>
            {plan.description && (
              <p className="text-sm text-muted-foreground mt-0.5">{plan.description}</p>
            )}
          </div>
          <div className="text-right shrink-0 ml-3">
            <p className="text-2xl font-bold text-foreground">{formatPrice(price)}</p>
            <p className="text-xs text-muted-foreground">/{interval === "annual" ? "yr" : "mo"}</p>
            {!hasAnnual && (
              <p className="text-xs text-muted-foreground mt-0.5">Billed monthly</p>
            )}
          </div>
        </div>

        {plan.features && plan.features.length > 0 && (
          <div className="border-t border-border pt-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">What's Included</p>
            <ul className="space-y-2">
              {plan.features.map((f, i) => (
                <li key={`${f}-${i}`} className="flex items-start gap-2 text-sm">
                  <CheckCircle className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                  <span className="text-foreground/80">{f}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <GuaranteeBadge />

      <div className="flex items-center justify-center gap-3 text-muted-foreground/60">
        <ShieldCheck className="w-4 h-4" />
        <span className="text-[11px]">256-bit SSL Encryption</span>
        <span className="text-border">|</span>
        <span className="text-[11px]">Powered by Stripe</span>
      </div>
    </div>
  );
}

function CheckoutForm({
  plan,
  interval,
  isLoggedIn,
}: {
  plan: Plan;
  interval: "monthly" | "annual";
  isLoggedIn: boolean;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const { login } = useAuth();
  const [, setLocation] = useLocation();

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [cardComplete, setCardComplete] = useState(false);
  // After Stripe takes the payment, we transition to a "finalizing" state
  // while we poll /billing/checkout-confirm. We surface a calm
  // "Finalizing your account..." message in this window instead of the
  // generic "Processing..." so customers know their payment is locked in
  // even when the confirm step takes a moment.
  const [finalizingMsg, setFinalizingMsg] = useState("");
  const [paymentTakenButPending, setPaymentTakenButPending] = useState(false);

  // Pre-fetch the three current legal-document versions on mount with
  // bundled fallback so the agreement checkbox is always actionable
  // even on a flaky network. Mirrors the native form below.
  const [agreeToTerms, setAgreeToTerms] = useState(false);
  const [cocVersion, setCocVersion] = useState<string | null>(null);
  const [termsVersion, setTermsVersion] = useState<string | null>(null);
  const [privacyVersion, setPrivacyVersion] = useState<string | null>(null);

  useEffect(() => {
    if (isLoggedIn) return;
    let cancelled = false;
    Promise.all([
      legalApi.getWithFallback("coc"),
      legalApi.getWithFallback("terms"),
      legalApi.getWithFallback("privacy"),
    ]).then(([coc, terms, privacy]) => {
      if (cancelled) return;
      setCocVersion(coc.version);
      setTermsVersion(terms.version);
      setPrivacyVersion(privacy.version);
    });
    return () => {
      cancelled = true;
    };
  }, [isLoggedIn]);

  const price = interval === "monthly" ? plan.priceMonthly : plan.priceAnnual;
  const priceLabel = `${formatPrice(price)}/${interval === "annual" ? "yr" : "mo"}`;

  const canSubmit = isLoggedIn
    ? cardComplete && !submitting
    : cardComplete && !!email && !!password && agreeToTerms && !!cocVersion && !!termsVersion && !!privacyVersion && !submitting;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements) return;

    setSubmitting(true);
    setErrorMsg("");
    setPaymentTakenButPending(false);
    setFinalizingMsg("");

    try {
      const intentData: {
        planId: number;
        interval: string;
        email?: string;
        password?: string;
        firstName?: string;
        lastName?: string;
        phone?: string;
        acceptedCodeOfConductVersion?: string;
        acceptedTermsVersion?: string;
        acceptedPrivacyVersion?: string;
      } = {
        planId: plan.id,
        interval,
      };

      if (!isLoggedIn) {
        intentData.email = email;
        intentData.password = password;
        intentData.firstName = firstName;
        intentData.lastName = lastName;
        if (phone) intentData.phone = phone;
        if (!cocVersion || !termsVersion || !privacyVersion) {
          throw new Error("Could not load the legal documents. Please try again in a moment.");
        }
        if (!agreeToTerms) {
          throw new Error("You must agree to the Terms of Use, Privacy Policy, and Code of Conduct to continue.");
        }
        intentData.acceptedCodeOfConductVersion = cocVersion;
        intentData.acceptedTermsVersion = termsVersion;
        intentData.acceptedPrivacyVersion = privacyVersion;
      }

      const intent = await billingApi.checkoutIntent(intentData);

      const cardElement = elements.getElement(CardElement);
      if (!cardElement) {
        setErrorMsg("Card input not found");
        setSubmitting(false);
        return;
      }

      const { error: stripeError, paymentIntent } = await stripe.confirmCardPayment(
        intent.clientSecret,
        {
          payment_method: {
            card: cardElement,
            billing_details: {
              name: isLoggedIn ? undefined : `${firstName} ${lastName}`.trim() || undefined,
              email: isLoggedIn ? undefined : email,
            },
          },
        }
      );

      if (stripeError) {
        setErrorMsg(stripeError.message || "Payment failed");
        setSubmitting(false);
        return;
      }

      if (paymentIntent?.status === "succeeded") {
        // Past this point the customer has been charged. Any subsequent
        // failure must NOT show a generic error — see the polling helper
        // and the catch branch below.
        setFinalizingMsg("Payment received. Finalizing your account...");
        try {
          const confirm = await confirmCheckoutWithRetry(
            {
              subscriptionId: intent.subscriptionId,
              checkoutToken: intent.checkoutToken,
            },
            (attempt, total) => {
              if (attempt > 1) {
                setFinalizingMsg(
                  `Payment received. Finalizing your account... (${attempt}/${total})`,
                );
              }
            },
          );

          login(confirm.token);
          setLocation("/onboarding");
        } catch (confirmErr: any) {
          // Treat any failure that happens AFTER Stripe charged the card
          // as "payment-taken-but-pending" unless it is an explicit,
          // user-actionable error such as the 409 email-conflict case.
          // This is safe because the Stripe webhook backstop will still
          // create the account if it hasn't already.
          const status = confirmErr instanceof BillingApiError ? confirmErr.status : 0;
          if (status === 409) {
            // Existing account collision — the customer should log in.
            setErrorMsg(
              confirmErr.message ||
                "An account with this email already exists. Please log in.",
            );
          } else {
            setPaymentTakenButPending(true);
            setErrorMsg(PAYMENT_TAKEN_BUT_PENDING_MSG);
          }
        }
      } else {
        setErrorMsg("Payment was not completed. Please try again.");
      }
    } catch (err: any) {
      // Pre-charge failures (checkout-intent, Stripe setup) — generic
      // message is fine here because nothing has been billed yet.
      setErrorMsg(err.message || "Something went wrong");
    } finally {
      setSubmitting(false);
      setFinalizingMsg("");
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {!isLoggedIn && (
        <div className="space-y-4">
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs font-bold">1</span>
            Create Your Account
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="checkout-first-name" className="block text-sm font-medium text-muted-foreground mb-1.5">First Name</label>
              <input
                id="checkout-first-name"
                type="text"
                autoComplete="given-name"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                className="w-full px-3 py-2.5 bg-background border border-border rounded-lg text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-colors"
                placeholder="John"
              />
            </div>
            <div>
              <label htmlFor="checkout-last-name" className="block text-sm font-medium text-muted-foreground mb-1.5">Last Name</label>
              <input
                id="checkout-last-name"
                type="text"
                autoComplete="family-name"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                className="w-full px-3 py-2.5 bg-background border border-border rounded-lg text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-colors"
                placeholder="Doe"
              />
            </div>
          </div>
          <div>
            <label htmlFor="checkout-email" className="block text-sm font-medium text-muted-foreground mb-1.5">Email *</label>
            <input
              id="checkout-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2.5 bg-background border border-border rounded-lg text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-colors"
              placeholder="john@example.com"
            />
          </div>
          <div>
            <label htmlFor="checkout-phone" className="block text-sm font-medium text-muted-foreground mb-1.5">Phone (optional)</label>
            <input
              id="checkout-phone"
              type="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full px-3 py-2.5 bg-background border border-border rounded-lg text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-colors"
              placeholder="+1 (555) 123-4567"
            />
          </div>
          <div>
            <label htmlFor="checkout-password" className="block text-sm font-medium text-muted-foreground mb-1.5">Password *</label>
            <div className="relative">
              <input
                id="checkout-password"
                type={showPassword ? "text" : "password"}
                required
                minLength={8}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2.5 pr-10 bg-background border border-border rounded-lg text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-colors"
                placeholder="Min. 8 characters"
              />
              <button
                type="button"
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
          <div className="border-b border-border" />
        </div>
      )}

      <div className="space-y-4">
        <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
          <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs font-bold">
            {isLoggedIn ? "1" : "2"}
          </span>
          Payment Details
        </h3>
        <div className="bg-background border border-border rounded-lg p-4">
          <CardElement
            options={{
              style: {
                base: {
                  fontSize: "16px",
                  color: "#e2e8f0",
                  fontFamily: "'Barlow', system-ui, sans-serif",
                  "::placeholder": { color: "#64748b" },
                  iconColor: "#e2e8f0",
                },
                invalid: { color: "#ef4444", iconColor: "#ef4444" },
              },
            }}
            onChange={(e) => setCardComplete(e.complete)}
          />
        </div>
      </div>

      {!isLoggedIn && (
        <div className="space-y-2">
          <label className="flex items-start gap-3 text-sm text-muted-foreground cursor-pointer">
            <Checkbox
              checked={agreeToTerms}
              onCheckedChange={(v) => setAgreeToTerms(v === true)}
              className="mt-0.5"
              disabled={!cocVersion || !termsVersion || !privacyVersion}
              data-testid="checkbox-web-agree-terms"
            />
            <span>
              I agree to the{" "}
              <Link href="/legal/terms" className="text-primary underline">Terms of Use</Link>,{" "}
              <Link href="/legal/privacy" className="text-primary underline">Privacy Policy</Link>, and the{" "}
              <Link href="/legal/code-of-conduct" className="text-primary underline">Community Code of Conduct</Link>.
              I understand that abuse, harassment, or objectionable content is not tolerated and may
              result in account suspension.
            </span>
          </label>
        </div>
      )}

      {finalizingMsg && !errorMsg && (
        <div
          role="status"
          data-testid="checkout-finalizing"
          className="bg-primary/10 border border-primary/30 rounded-lg p-3 text-primary text-sm flex items-start gap-2"
        >
          <Loader2 className="w-4 h-4 animate-spin shrink-0 mt-0.5" />
          <span>{finalizingMsg}</span>
        </div>
      )}

      {errorMsg && (
        paymentTakenButPending ? (
          <div
            role="alert"
            data-testid="checkout-payment-pending"
            className="bg-amber-500/10 border border-amber-500/40 rounded-lg p-4 text-foreground text-sm space-y-2"
          >
            <p className="font-semibold text-amber-200 flex items-center gap-2">
              <CheckCircle className="w-4 h-4" />
              Payment received
            </p>
            <p className="text-foreground/90">{errorMsg}</p>
            <p>
              <a
                href={`mailto:${SUPPORT_EMAIL}`}
                className="text-primary underline font-medium"
                data-testid="checkout-pending-support-email"
              >
                Email {SUPPORT_EMAIL}
              </a>
            </p>
          </div>
        ) : (
          <div role="alert" className="bg-destructive/10 border border-destructive/30 rounded-lg p-3 text-destructive text-sm">
            {errorMsg}
          </div>
        )
      )}

      <Button
        type="submit"
        disabled={!canSubmit || paymentTakenButPending}
        className="w-full h-12 text-base font-bold gap-2 uppercase tracking-wide"
        size="lg"
      >
        {submitting ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin" />
            {finalizingMsg ? "Finalizing..." : "Processing..."}
          </>
        ) : (
          <>
            <Zap className="w-4 h-4" />
            Become a Lion — {priceLabel}
          </>
        )}
      </Button>

      <div className="flex flex-col items-center gap-2">
        <div className="flex items-center justify-center gap-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-1">
            <Shield className="w-3.5 h-3.5" /> Secure payment
          </span>
          <span className="flex items-center gap-1">
            <RotateCcw className="w-3.5 h-3.5" /> 30-day guarantee
          </span>
        </div>
        <span className="text-xs text-muted-foreground/60">Cancel anytime &middot; Powered by Stripe</span>
      </div>
    </form>
  );
}

function NativeCheckoutForm({
  plan,
  interval,
  isLoggedIn,
  forceIos = false,
}: {
  plan: Plan;
  interval: "monthly" | "annual";
  isLoggedIn: boolean;
  /**
   * Render the iOS App Store variant even on a non-native runtime.
   * Used by the App Store screenshot capture script
   * (`screenshots-appstore.ts`) to produce the still paywall image
   * Apple App Review requires in the IAP product Review Information
   * slot — see `app-store-assets/README.md`.
   */
  forceIos?: boolean;
}) {
  const { login } = useAuth();
  const [, setLocation] = useLocation();

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [agreeToTerms, setAgreeToTerms] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState("");
  const [appleStorePrice, setAppleStorePrice] = useState<string | null>(null);
  const { toast } = useToast();

  // `forceIos` is the screenshot-capture escape hatch (see CheckoutPage).
  const effectiveIsIOS = isIOS || forceIos;

  // StoreKit is intentionally NOT initialized on page mount.
  // store.initialize() triggers processPendingTransactions which re-delivers
  // any unfinished cancelled transaction from a previous session. Initializing
  // early (before the user taps Subscribe) means the stale event is delivered
  // with no way to distinguish it from a genuine cancellation. Instead, we
  // initialize lazily inside handleNativePurchase, immediately before registering
  // event handlers, so orderCalledAt is always set before cancelledHandler is
  // registered — making the 800ms stale-event guard reliable.

  // Apple App Review 1.2 / 5.1.1(v): legal acceptance must be sent with the
  // registration payload, and the server records the CoC acceptance in the
  // same transaction as user creation. We pre-fetch the current version on
  // mount instead of inside the submit handler so the user sees a clear
  // load/retry state next to the agreement checkbox rather than tapping
  // Subscribe and getting a red error banner.
  // Pre-fetch the current version of every legal document so we can
  // submit all three to /api/auth/register at signup time. We use the
  // bundled-fallback variant: if the API is down (or the device is
  // offline) we still know which version we shipped with the binary,
  // and that same version is seeded server-side at boot — so the
  // checkbox is ALWAYS actionable. Apple App Review rejected this
  // screen once for surfacing a destructive amber error banner above
  // the Subscribe button when the CoC fetch failed (task #238).
  const [cocVersion, setCocVersion] = useState<string | null>(null);
  const [termsVersion, setTermsVersion] = useState<string | null>(null);
  const [privacyVersion, setPrivacyVersion] = useState<string | null>(null);

  useEffect(() => {
    if (isLoggedIn) return;
    let cancelled = false;
    Promise.all([
      legalApi.getWithFallback("coc"),
      legalApi.getWithFallback("terms"),
      legalApi.getWithFallback("privacy"),
    ]).then(([coc, terms, privacy]) => {
      if (cancelled) return;
      setCocVersion(coc.version);
      setTermsVersion(terms.version);
      setPrivacyVersion(privacy.version);
    });
    return () => {
      cancelled = true;
    };
  }, [isLoggedIn]);

  const price = interval === "monthly" ? plan.priceMonthly : plan.priceAnnual;
  const priceLabel = appleStorePrice ?? `${formatPrice(price)}/${interval === "annual" ? "yr" : "mo"}`;
  const storeName = effectiveIsIOS ? "App Store" : "Google Play";
  const periodLabel = interval === "annual" ? "year" : "month";

  const canSubmit = isLoggedIn
    ? !submitting
    : !!(email && password) && agreeToTerms && !!cocVersion && !!termsVersion && !!privacyVersion && !submitting;

  const handleNativePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    // ?forceIosPaywall=1 is a screenshot-only preview. Refuse to
    // submit on web so we never POST /api/auth/register from the
    // capture script or a curious user pasting the URL.
    if (forceIos && !isNativePlatform) {
      setErrorMsg(
        "This page is a paywall preview. Open the iOS app to complete your purchase.",
      );
      return;
    }

    setSubmitting(true);
    setErrorMsg("");

    try {
      let userToken: string | undefined;

      if (!isLoggedIn) {
        const baseUrl = getApiBaseUrl();
        const usernameFromEmail = email.split("@")[0].replace(/[^a-zA-Z0-9_]/g, "").slice(0, 25) || `user${Date.now()}`;
        const username = usernameFromEmail.length < 3 ? `${usernameFromEmail}${Date.now().toString().slice(-4)}` : usernameFromEmail;

        // Versions were pre-loaded on mount with bundled-fallback so
        // they are always present by this point, but guard anyway in
        // case state went stale between render and click.
        if (!cocVersion || !termsVersion || !privacyVersion) {
          throw new Error("Could not load the legal documents. Please try again in a moment.");
        }
        if (!agreeToTerms) {
          throw new Error("You must agree to the Terms of Use, Privacy Policy, and Code of Conduct to continue.");
        }

        const res = await fetch(`${baseUrl}api/auth/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email,
            username,
            password,
            firstName: firstName || undefined,
            lastName: lastName || undefined,
            phone: phone || undefined,
            acceptedTerms: true,
            acceptedCodeOfConductVersion: cocVersion,
            acceptedTermsVersion: termsVersion,
            acceptedPrivacyVersion: privacyVersion,
          }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Registration failed");
        userToken = json.data?.token;
        if (userToken) login(userToken);
      }

      const productId = effectiveIsIOS
        ? (interval === "monthly" ? plan.appleProductIdMonthly : plan.appleProductIdAnnual)
        : (interval === "monthly" ? plan.googleProductIdMonthly : plan.googleProductIdAnnual);

      if (!productId) {
        throw new Error("This plan is not configured for in-app purchases. Please contact support.");
      }

      const cdv = (window as any).CdvPurchase;
      if (!cdv || !cdv.store) {
        throw new Error("In-app purchase plugin not available. Please update the app.");
      }

      const store = cdv.store;
      const platform = effectiveIsIOS ? cdv.Platform.APPLE_APPSTORE : cdv.Platform.GOOGLE_PLAY;

      toast({ description: "Opening App Store checkout…" });

      // Lazy StoreKit initialization — the root fix for the stale-transaction
      // cancel toast. store.initialize() fires processPendingTransactions
      // internally, re-delivering any unfinished cancelled transaction from a
      // previous session. When initialization happened at page mount (useEffect),
      // the stale event arrived before any handler was registered, leaving the
      // transaction unfinished. On Subscribe tap, store.order() caused StoreKit
      // to re-deliver it, cancelledHandler fired, and the toast appeared.
      //
      // Fix: initialize here, on Subscribe tap. We set orderCalledAt = Date.now()
      // BEFORE registering cancelledHandler. Any stale event that replays when
      // the handler registers fires with elapsed ~0 ms — well inside the 800 ms
      // guard — and is silently discarded. Genuine user cancellations arrive
      // >800 ms later (after the payment sheet animates in).

      await new Promise<void>((resolve, reject) => {
        let approvedFired = false;
        let orderCalledAt = 0;

        const verifyHandler = async (transaction: any) => {
          // Guard: if orderCalledAt is still 0, store.order() hasn't been called yet.
          // This means the transaction is a stale replay from processPendingTransactions
          // (fired during store.initialize()). Sending it to the backend would kill the
          // promise before the Apple payment sheet can appear. Finish it silently so
          // StoreKit clears it and the new store.order() call can proceed cleanly.
          if (!transaction) return;
          if (orderCalledAt === 0) {
            console.warn("[IAP] verifyHandler: skipping pre-order stale tx", transaction.transactionId ?? transaction.nativePurchase?.transactionIdentifier ?? "(no id)");
            try { await store.finish(transaction); } catch { /* best-effort */ }
            return;
          }
          approvedFired = true;
          // CdvPurchase v13: store.when().approved() passes a Transaction
          // directly, not a Receipt. Previous code did receipt.transactions?.[0]
          // which was always undefined — causing a silent early return, leaving
          // store.finish() uncalled and the promise hanging forever (Build 20 bug).
          try {
            if (effectiveIsIOS) {
              // Log the full transaction so we can see every field including nativePurchase.
              console.warn("[IAP] verifyHandler: full transaction=", JSON.stringify(transaction));
              // transaction.transactionId can be "0" — a CdvPurchase sentinel value
              // delivered immediately after store.order() is accepted. When it is "0"
              // we must NOT use it; instead look inside nativePurchase for the real
              // StoreKit identifier, which is set on the same object.
              const rawTxId = transaction.transactionId;
              const nativeTxId =
                transaction.nativePurchase?.transactionIdentifier
                || transaction.nativePurchase?.originalTransactionId;
              // Prefer nativePurchase ID if rawTxId is the "0" sentinel.
              const txId = (String(rawTxId) === "0")
                ? (nativeTxId && String(nativeTxId) !== "0" ? nativeTxId : "0")
                : (rawTxId || nativeTxId);
              console.warn("[IAP] verifyHandler: rawTxId=", rawTxId, "nativeTxId=", nativeTxId, "resolved txId=", txId);
              if (!txId) throw new Error("No transaction ID available from App Store.");
              if (String(txId) === "0") {
                // Both rawTxId and nativePurchase returned "0" — the real transaction
                // ID is not yet available. Return without finishing so the promise
                // stays open. CdvPurchase will fire approved again (via updated/finished
                // callbacks) once the real ID is set by StoreKit.
                console.warn("[IAP] verifyHandler: txId=0 and nativePurchase also empty — returning without finish");
                approvedFired = false;
                return;
              }
              await billingApi.verifyAppleIap({ transactionId: txId, productId });
            } else {
              const token = transaction.purchaseToken || transaction.nativePurchase?.purchaseToken;
              if (!token) throw new Error("No purchase token available from Google Play.");
              await billingApi.verifyGoogleIap({
                purchaseToken: token,
                productId,
                orderId: transaction.nativePurchase?.orderId,
              });
            }
            await store.finish(transaction);
          } catch (verifyErr: any) {
            console.warn("[IAP] verifyHandler error:", verifyErr?.message);
            reject(verifyErr);
          }
        };

        const finishedHandler = () => {
          store.off(verifyHandler);
          store.off(finishedHandler);
          store.off(cancelledHandler);
          resolve();
        };

        // cancelledHandler is defined here but registered ONLY after store.order()
        // is accepted with no immediate error (see placeOrder below).
        //
        // Root-cause explanation: stale cancelled transactions from previous
        // sessions are re-delivered by StoreKit during store.initialize()
        // (processPendingTransactions) and again when store.order() is called.
        // Any handler registered before store.order() resolves will receive
        // these stale events — and no timing guard is reliable because iOS
        // re-delivers unfinished transactions on every app foreground, which
        // can happen many seconds after orderCalledAt is set.
        //
        // Fix: keep the handler unregistered until store.order() resolves with
        // no error. At that moment all stale events have been delivered to an
        // empty listener queue and are gone. Only genuine post-payment-sheet
        // cancellations can fire after that point.
        const cancelledHandler = (transaction?: any) => {
          if (transaction) {
            try { store.finish(transaction); } catch { /* best-effort */ }
          }

          console.warn("[IAP] cancelledHandler fired", Date.now() - orderCalledAt, "ms after order, approvedFired=", approvedFired);

          // iOS 18.3–18.5 bug: StoreKit fires cancelled after a successful
          // purchase because Apple shows an email opt-in dialog that the plugin
          // misreads as a cancellation. If approved already fired the purchase
          // went through — ignore this event.
          if (approvedFired) {
            console.warn("[IAP] cancelled ignored — approved already fired (iOS 18.3–18.5 bug)");
            return;
          }

          store.off(cancelledHandler);
          setTimeout(() => {
            if (approvedFired) {
              console.warn("[IAP] cancelled ignored — approved fired within grace period");
              return;
            }
            store.off(verifyHandler);
            store.off(finishedHandler);
            reject(new Error("Purchase cancelled."));
          }, 400);
        };

        store.register([{ id: productId, type: cdv.ProductType.PAID_SUBSCRIPTION, platform }]);
        store.initialize([{ platform, options: { needAppReceipt: false } }])
          .then(() => {
            const storeProduct = store.get(productId, platform);
            console.warn("[IAP] store.get():", storeProduct ? storeProduct.id : "null");
            if (!storeProduct) {
              reject(new Error("Could not load product from store. Please try again."));
              return;
            }
            const offer = storeProduct.getOffer();
            console.warn("[IAP] getOffer():", offer ? "ok" : "null");
            if (!offer) {
              reject(new Error("No offer available for this product."));
              return;
            }

            store.when().approved(verifyHandler);
            store.when().finished(finishedHandler);
            // cancelledHandler intentionally NOT registered here — see above.

            let orderAttempt = 0;
            const placeOrder = () => {
              orderAttempt++;
              orderCalledAt = Date.now();
              console.warn("[IAP] store.order() calling at", orderCalledAt, "attempt", orderAttempt);
              store.order(offer).then((immediateErr: any) => {
                if (!immediateErr) {
                  // Order accepted — payment sheet is now showing (or about to).
                  // All stale events have already been delivered to an empty
                  // queue. Safe to register cancelled handler now.
                  console.warn("[IAP] store.order() accepted — registering cancelled handler");
                  store.when().cancelled(cancelledHandler);
                  return;
                }
                const elapsed = Date.now() - orderCalledAt;
                console.warn("[IAP] store.order() failed at", elapsed, "ms:", immediateErr?.message, immediateErr?.code);
                // If a stale transaction caused an immediate cancel rejection,
                // drain local transactions and retry once.
                const looksStale =
                  elapsed < 1000 &&
                  ((immediateErr.message ?? "").toLowerCase().includes("cancel") ||
                    immediateErr.code === 1001);
                if (looksStale && orderAttempt === 1) {
                  console.warn("[IAP] looks stale — draining localTransactions and retrying");
                  const txns: any[] = (store as any).localTransactions ?? [];
                  txns.forEach((t: any) => { try { store.finish(t); } catch { /* best-effort */ } });
                  setTimeout(placeOrder, 300);
                  return;
                }
                store.off(verifyHandler);
                store.off(finishedHandler);
                reject(new Error(immediateErr.message || String(immediateErr.code) || "Purchase failed. Please try again."));
              });
            };
            placeOrder();
          })
          .catch((initErr: any) => {
            console.warn("[IAP] store.initialize() failed:", initErr?.message, initErr?.code);
            reject(new Error(initErr?.message || "Store initialization failed. Please try again."));
          });
      });

      setLocation("/onboarding");
    } catch (err: any) {
      const msg: string = err?.message || "Something went wrong";
      if (msg.toLowerCase().includes("cancel")) {
        toast({ description: "Purchase cancelled — tap Subscribe to try again." });
        setErrorMsg("");
      } else {
        setErrorMsg(msg);
        toast({ variant: "destructive", description: msg });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleNativePurchase} className="space-y-5">
      {!isLoggedIn && (
        <div className="space-y-4">
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs font-bold">1</span>
            Create Your Account
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="native-first-name" className="block text-sm font-medium text-muted-foreground mb-1.5">First Name</label>
              <input
                id="native-first-name"
                type="text"
                autoComplete="given-name"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                className="w-full px-3 py-2.5 bg-background border border-border rounded-lg text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-colors"
                placeholder="John"
              />
            </div>
            <div>
              <label htmlFor="native-last-name" className="block text-sm font-medium text-muted-foreground mb-1.5">Last Name</label>
              <input
                id="native-last-name"
                type="text"
                autoComplete="family-name"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                className="w-full px-3 py-2.5 bg-background border border-border rounded-lg text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-colors"
                placeholder="Doe"
              />
            </div>
          </div>
          <div>
            <label htmlFor="native-email" className="block text-sm font-medium text-muted-foreground mb-1.5">Email *</label>
            <input
              id="native-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2.5 bg-background border border-border rounded-lg text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-colors"
              placeholder="john@example.com"
            />
          </div>
          <div>
            <label htmlFor="native-phone" className="block text-sm font-medium text-muted-foreground mb-1.5">Phone (optional)</label>
            <input
              id="native-phone"
              type="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full px-3 py-2.5 bg-background border border-border rounded-lg text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-colors"
              placeholder="+1 (555) 123-4567"
            />
          </div>
          <div>
            <label htmlFor="native-password" className="block text-sm font-medium text-muted-foreground mb-1.5">Password *</label>
            <div className="relative">
              <input
                id="native-password"
                type={showPassword ? "text" : "password"}
                required
                minLength={8}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2.5 pr-10 bg-background border border-border rounded-lg text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary transition-colors"
                placeholder="Min. 8 characters"
              />
              <button
                type="button"
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
          <div className="border-b border-border" />
        </div>
      )}

      <div className="space-y-4">
        <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
          <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs font-bold">
            {isLoggedIn ? "1" : "2"}
          </span>
          Subscribe via {storeName}
        </h3>
        <p className="text-sm text-muted-foreground">
          Your subscription will be managed through the {storeName}. You can cancel anytime from your device settings.
        </p>
      </div>

      {!isLoggedIn && (
        <div className="space-y-2">
          <label className="flex items-start gap-3 text-sm text-muted-foreground cursor-pointer">
            <Checkbox
              checked={agreeToTerms}
              onCheckedChange={(v) => setAgreeToTerms(v === true)}
              className="mt-0.5"
              disabled={!cocVersion || !termsVersion || !privacyVersion}
              data-testid="checkbox-agree-terms"
            />
            <span>
              I agree to the{" "}
              <Link href="/legal/terms" className="text-primary underline">Terms of Use</Link>,{" "}
              <Link href="/legal/privacy" className="text-primary underline">Privacy Policy</Link>, and the{" "}
              <Link href="/legal/code-of-conduct" className="text-primary underline">Community Code of Conduct</Link>.
              I understand that abuse, harassment, or objectionable content is not tolerated and may
              result in account suspension.
            </span>
          </label>

        </div>
      )}

      {errorMsg && (
        <div role="alert" className="bg-destructive/10 border border-destructive/30 rounded-lg p-3 text-destructive text-sm">
          {errorMsg}
        </div>
      )}

      <Button
        type="submit"
        disabled={!canSubmit}
        className="w-full h-12 text-base font-bold gap-2 uppercase tracking-wide"
        size="lg"
      >
        {submitting ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin" />
            Processing...
          </>
        ) : (
          <>
            <Zap className="w-4 h-4" />
            Subscribe — {priceLabel}
          </>
        )}
      </Button>

      <div className="flex flex-col items-center gap-2">
        <div className="flex items-center justify-center gap-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-1">
            <Shield className="w-3.5 h-3.5" /> Secure payment
          </span>
          <span className="flex items-center gap-1">
            <RotateCcw className="w-3.5 h-3.5" /> 30-day guarantee
          </span>
        </div>
        <span className="text-xs text-muted-foreground/60">Cancel anytime &middot; Managed by {storeName}</span>
      </div>

      {/*
        App Review Guideline 3.1.2 (auto-renewable subscriptions):
          - Title of subscription, length of subscription, price.
          - Functional Restore Purchases mechanism.
          - Functional Terms of Use and Privacy Policy links.
          - Standard auto-renewal disclosure language.
        All must be visible on the paywall — not hidden behind a tap or
        a modal. We render this block on iOS and Android (the "App Store"
        copy auto-swaps to "Google Play" via storeName) so the same
        disclosure satisfies Apple AND Google's analogous requirement.
      */}
      <div className="border-t border-border pt-4 mt-4 space-y-3">
        <div className="text-center">
          <p className="text-sm font-semibold text-foreground">
            {plan.name} &middot; {priceLabel}
          </p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Auto-renewing {periodLabel}ly subscription
          </p>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={async () => {
            if (!isLoggedIn) {
              const m = "Please sign in first, then tap Restore Purchases to re-link your subscription.";
              setRestoreMsg(m);
              toast({ description: m });
              return;
            }
            setRestoring(true);
            setRestoreMsg("");
            try {
              const allPlans = await billingApi.listPlans();
              const result = await restoreIapPurchases(allPlans);
              if (result.unavailable) {
                const m = `Restore is only available inside the ${storeName} version of the app.`;
                setRestoreMsg(m);
                toast({ variant: "destructive", description: m });
              } else if (result.lastError && result.restoredCount === 0) {
                const m = `Restore failed: ${result.lastError}`;
                setRestoreMsg(m);
                toast({ variant: "destructive", description: m });
              } else if (result.restoredCount === 0) {
                const m = "No previous purchases were found on this Apple ID / Google account.";
                setRestoreMsg(m);
                toast({ description: m });
              } else {
                const m = `Restored ${result.restoredCount} purchase${result.restoredCount === 1 ? "" : "s"}. Your access has been re-linked.`;
                setRestoreMsg(m);
                toast({ description: m });
                // Refresh subscription entitlement before navigating so
                // /app's subscription gate sees the restored access.
                try {
                  await billingApi.getSubscription();
                } catch {
                  /* the gate will refetch on mount */
                }
                setLocation("/app");
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : "Restore failed";
              setRestoreMsg(msg);
              toast({ variant: "destructive", description: msg });
            } finally {
              setRestoring(false);
            }
          }}
          disabled={restoring}
          className="w-full gap-2"
          data-testid="button-restore-purchases-checkout"
        >
          {restoring ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <RotateCcw className="w-4 h-4" />
          )}
          Restore Purchases
        </Button>

        {restoreMsg && (
          <p
            role="status"
            className="text-xs text-center text-muted-foreground"
            data-testid="text-restore-purchases-message"
          >
            {restoreMsg}
          </p>
        )}

        <p className="text-[11px] leading-relaxed text-muted-foreground/80 text-center">
          Payment is charged to your {storeName} account at confirmation. Your
          subscription automatically renews each {periodLabel} at {priceLabel} unless
          auto-renew is turned off at least 24&nbsp;hours before the end of the
          current period. You can manage or cancel your subscription anytime in
          your {storeName} account settings.
        </p>

        <div className="flex items-center justify-center gap-4 text-xs">
          <Link
            href="/legal/terms"
            className="text-muted-foreground underline hover:text-foreground"
            data-testid="link-paywall-terms"
          >
            Terms of Use
          </Link>
          <span className="text-muted-foreground/40">&middot;</span>
          <Link
            href="/legal/privacy"
            className="text-muted-foreground underline hover:text-foreground"
            data-testid="link-paywall-privacy"
          >
            Privacy Policy
          </Link>
        </div>
      </div>
    </form>
  );
}

function IntervalToggle({
  interval,
  setInterval,
  size = "default",
}: {
  interval: "monthly" | "annual";
  setInterval: (v: "monthly" | "annual") => void;
  size?: "default" | "sm";
}) {
  const base = size === "sm" ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm";
  return (
    <div className="flex gap-1 bg-card border border-border p-1 rounded-lg w-fit" role="group" aria-label="Billing interval">
      <button
        type="button"
        aria-pressed={interval === "monthly"}
        onClick={() => setInterval("monthly")}
        className={`${base} rounded-md font-medium transition-all ${
          interval === "monthly"
            ? "bg-primary text-primary-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        }`}
      >
        Monthly
      </button>
      <button
        type="button"
        aria-pressed={interval === "annual"}
        onClick={() => setInterval("annual")}
        className={`${base} rounded-md font-medium transition-all ${
          interval === "annual"
            ? "bg-primary text-primary-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        }`}
      >
        Annual
        <span className="ml-1.5 opacity-80">Save ~15%</span>
      </button>
    </div>
  );
}

function NativeBackToSignInHeader({ onBack }: { onBack: () => void }) {
  if (!isNativePlatform) return null;
  return (
    <div
      className="sticky top-0 z-30 bg-black/95 backdrop-blur border-b border-border/60"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1 px-3 h-12 text-sm font-medium text-foreground active:opacity-60"
        data-testid="button-checkout-back-to-signin"
      >
        <ChevronLeft className="w-5 h-5" />
        Sign in
      </button>
    </div>
  );
}

export default function CheckoutPage() {
  const searchString = useSearch();
  const { user, isLoading: authLoading, logout } = useAuth();
  const [, setLocation] = useLocation();
  const handleBackToSignIn = () => {
    if (user) {
      logout();
      return;
    }
    setLocation("/auth");
  };
  const { brand } = usePlatformSettings();
  const brandSettings = { logoSrc: resolveLogoSrc(brand.logoUrl), appName: brand.appName };
  const [plans, setPlans] = useState<Plan[]>([]);
  const [selectedPlan, setSelectedPlan] = useState<Plan | null>(null);
  const [interval, setInterval] = useState<"monthly" | "annual">("monthly");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const params = useMemo(() => new URLSearchParams(searchString), [searchString]);

  // True when the active plan (or any plan, before one is selected) has a
  // non-zero annual price configured. Controls toggle visibility and guards
  // the ?interval=annual query param.
  const hasAnnual = useMemo(() => {
    if (selectedPlan) return (selectedPlan.priceAnnual ?? 0) > 0;
    return plans.some((p) => (p.priceAnnual ?? 0) > 0);
  }, [plans, selectedPlan]);

  // If the user selects a plan that has no annual pricing while already on
  // the annual tab, silently fall back to monthly.
  useEffect(() => {
    if (!hasAnnual && interval === "annual") setInterval("monthly");
  }, [hasAnnual, interval]);

  // `?forceIosPaywall=1` makes the page render the iOS App Store
  // paywall variant in any browser. The screenshot capture script
  // (`screenshots-appstore.ts`) sets this so it can produce the still
  // PNG Apple App Review requires in the IAP product Review Information
  // slot — see `app-store-assets/README.md`. There is no harm in users
  // hitting this URL by hand: the Subscribe button will refuse with
  // "In-app purchase plugin not available" because CdvPurchase is
  // missing on web, and Restore reports "only available inside the
  // App Store version of the app".
  const forceIosPaywall = params.get("forceIosPaywall") === "1";
  const useNativeForm = isNativePlatform || forceIosPaywall;

  useEffect(() => {
    const load = async () => {
      try {
        const data = await billingApi.listPlans();
        setPlans(data);

        const planParam = params.get("plan");
        const intervalParam = params.get("interval");

        let resolvedPlan: Plan | null = null;
        if (planParam) {
          const planId = parseInt(planParam);
          const found = data.find((p: Plan) => p.id === planId);
          if (found) { setSelectedPlan(found); resolvedPlan = found; }
          else setLoadError("Plan not found");
        } else if (data.length === 1) {
          setSelectedPlan(data[0]);
          resolvedPlan = data[0];
        }

        // Only honour ?interval=annual when the resolved plan (or any plan
        // when none is pre-selected) actually has a non-zero annual price.
        if (intervalParam === "annual") {
          const annualAvailable = resolvedPlan
            ? (resolvedPlan.priceAnnual ?? 0) > 0
            : data.some((p: Plan) => (p.priceAnnual ?? 0) > 0);
          if (annualAvailable) setInterval("annual");
        }
      } catch {
        setLoadError("Failed to load plans");
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [params]);

  if (loading) {
    return (
      <div className="h-full bg-black flex flex-col">
        <NativeBackToSignInHeader onBack={handleBackToSignIn} />
        <div className="flex-1 flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
        </div>
      </div>
    );
  }

  if (!stripePromise && !useNativeForm) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center p-4">
        <div className="bg-card border border-border rounded-xl p-8 max-w-md text-center">
          <CreditCard className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h2 className="text-xl font-semibold text-foreground mb-2">Payment Not Available</h2>
          <p className="text-muted-foreground text-sm">
            Stripe is not configured. Please contact support.
          </p>
        </div>
      </div>
    );
  }

  if (loadError && plans.length === 0) {
    return (
      <div className="h-full bg-black flex flex-col">
        <NativeBackToSignInHeader onBack={handleBackToSignIn} />
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-xl p-8 max-w-md text-center">
            <CreditCard className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
            <h2 className="text-xl font-semibold text-foreground mb-2">Unavailable</h2>
            <p className="text-muted-foreground text-sm">{loadError}</p>
          </div>
        </div>
      </div>
    );
  }

  if (!selectedPlan) {
    return (
      <div className="h-full overflow-y-auto bg-black">
        <NativeBackToSignInHeader onBack={handleBackToSignIn} />
        <div className="max-w-4xl mx-auto px-4 py-10 md:py-14 pb-16">
          <HeroSection logoSrc={brandSettings.logoSrc} appName={brandSettings.appName} />

          {!isNativePlatform && !authLoading && !user && (
            <div className="text-center -mt-4 mb-8 text-sm text-muted-foreground">
              Already a member?{" "}
              <Link href="/auth" className="text-primary font-medium hover:underline" data-testid="link-signin-from-checkout">
                Sign in
              </Link>
            </div>
          )}

          {hasAnnual && (
            <div className="flex justify-center mb-8">
              <IntervalToggle interval={interval} setInterval={setInterval} />
            </div>
          )}

          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 max-w-3xl mx-auto">
            {plans.map((plan) => {
              const price = interval === "monthly" ? plan.priceMonthly : plan.priceAnnual;
              return (
                <div
                  key={plan.id}
                  className={`group bg-card border rounded-xl p-6 relative cursor-pointer transition-all duration-200 hover:shadow-lg hover:-translate-y-0.5 ${
                    plan.isFeatured
                      ? "border-primary ring-1 ring-primary/30 shadow-md shadow-primary/5"
                      : "border-border hover:border-primary/40"
                  }`}
                  onClick={() => setSelectedPlan(plan)}
                >
                  {plan.isFeatured && (
                    <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                      <Badge className="gap-1 bg-primary text-primary-foreground text-xs px-3 shadow-sm">
                        <Crown className="w-3 h-3" />
                        Most Popular
                      </Badge>
                    </div>
                  )}
                  <h3 className="text-lg font-bold text-foreground mb-0.5 font-serif">{plan.name}</h3>
                  <p className="text-sm text-primary/80 font-medium italic mb-1">{getPlanBenefit(plan.name)}</p>
                  {plan.description && (
                    <p className="text-sm text-muted-foreground mb-4 leading-relaxed">{plan.description}</p>
                  )}
                  <div className="mb-5">
                    <span className="text-4xl font-bold text-foreground tracking-tight">{formatPrice(price)}</span>
                    <span className="text-muted-foreground text-sm ml-1">
                      /{interval === "annual" ? "yr" : "mo"}
                    </span>
                  </div>
                  {plan.features && plan.features.length > 0 && (
                    <ul className="space-y-2 mb-6">
                      {plan.features.map((f, i) => (
                        <li key={`${f}-${i}`} className="flex items-start gap-2 text-sm">
                          <CheckCircle className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                          <span className="text-foreground/80">{f}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <Button
                    className="w-full font-semibold group-hover:shadow-sm transition-all"
                    variant={plan.isFeatured ? "default" : "outline"}
                  >
                    {plan.isFeatured ? "Get Started" : "Select Plan"}
                  </Button>
                </div>
              );
            })}
          </div>

          <div className="mt-10 max-w-md mx-auto">
            <GuaranteeBadge />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-black">
      <NativeBackToSignInHeader onBack={handleBackToSignIn} />
      <div className="max-w-5xl mx-auto px-4 py-8 md:py-12 pb-16">
        <div className="text-center mb-8">
          <img
            src={brandSettings.logoSrc}
            alt={brandSettings.appName}
            className="h-10 md:h-12 mx-auto mb-3"
    
          />
          <h1 className="text-2xl md:text-3xl font-bold text-foreground font-serif">
            Complete Your Membership
          </h1>
          {plans.length > 1 && (
            <button
              onClick={() => setSelectedPlan(null)}
              className="text-sm text-primary hover:underline mt-2 inline-block"
            >
              Change plan
            </button>
          )}
          {!isNativePlatform && !authLoading && !user && (
            <div className="mt-2 text-sm text-muted-foreground">
              Already a member?{" "}
              <Link href="/auth" className="text-primary font-medium hover:underline" data-testid="link-signin-from-checkout-form">
                Sign in
              </Link>
            </div>
          )}
        </div>

        {hasAnnual && (
          <div className="flex justify-center mb-4">
            <IntervalToggle interval={interval} setInterval={setInterval} size="sm" />
          </div>
        )}

        <div className="max-w-md mx-auto mb-6">
          <FoundingMemberBanner />
        </div>

        <div className="grid lg:grid-cols-[340px_1fr] gap-6 items-start">
          <div className="hidden lg:block sticky top-8">
            <ValueSidebar plan={selectedPlan} interval={interval} hasAnnual={hasAnnual} />
          </div>

          <div className="lg:hidden">
            <div className="bg-card border border-border rounded-xl p-4 mb-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-foreground font-serif">{selectedPlan.name}</h3>
                  {selectedPlan.description && (
                    <p className="text-xs text-muted-foreground">{selectedPlan.description}</p>
                  )}
                </div>
                <div className="text-right shrink-0 ml-3">
                  <p className="text-xl font-bold text-foreground">
                    {formatPrice(interval === "monthly" ? selectedPlan.priceMonthly : selectedPlan.priceAnnual)}
                  </p>
                  <p className="text-xs text-muted-foreground">/{interval === "annual" ? "yr" : "mo"}</p>
                  {!hasAnnual && (
                    <p className="text-xs text-muted-foreground mt-0.5">Billed monthly</p>
                  )}
                </div>
              </div>
              {selectedPlan.features && selectedPlan.features.length > 0 && (
                <div className="mt-3 pt-3 border-t border-border">
                  <div className="flex flex-wrap gap-2">
                    {selectedPlan.features.map((f, i) => (
                      <span key={`${f}-${i}`} className="inline-flex items-center gap-1 text-xs text-foreground/70 bg-background rounded-full px-2 py-0.5">
                        <CheckCircle className="w-3 h-3 text-primary" />
                        {f}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <GuaranteeBadge className="mb-4" />
          </div>

          <div className="bg-card border border-border rounded-xl p-5 md:p-6">
            {useNativeForm ? (
              <NativeCheckoutForm
                plan={selectedPlan}
                interval={interval}
                isLoggedIn={!!user}
                forceIos={forceIosPaywall}
              />
            ) : stripePromise ? (
              <Elements stripe={stripePromise}>
                <CheckoutForm plan={selectedPlan} interval={interval} isLoggedIn={!!user} />
              </Elements>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

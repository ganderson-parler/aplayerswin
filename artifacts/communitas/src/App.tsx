import { Switch, Route, Router as WouterRouter, Redirect, useLocation } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { AuthProvider, useAuth } from "@/hooks/use-auth";
import { useSubscriptionAccess } from "@/hooks/use-subscription-access";
import { PlatformSettingsProvider } from "@/hooks/use-platform-settings";
import { BrandStyleInjector } from "@/components/BrandStyleInjector";
import { MobileAppBanner } from "@/components/MobileAppBanner";
import { hideSplashScreen } from "@/lib/native-init";
import { isNativePlatform, getApiBaseUrl } from "@/lib/capacitor";
import { shouldPlayIntro, markIntroPlayed } from "@/components/intro/intro-state";
import { useIOSEdgeSwipeBack } from "@/hooks/use-ios-edge-swipe-back";
import { ThemeProvider, useTheme, type ThemeMode } from "@/contexts/ThemeContext";

const AnimatedIntro = lazy(() => import("@/components/intro/AnimatedIntro"));
import { WebSocketProvider } from "@/contexts/WebSocketContext";
import { usePushNotifications } from "@/hooks/use-push-notifications";
import { useDeepLinks } from "@/hooks/use-deep-links";
import NotFound from "@/pages/not-found";

import { AppShell } from "@/components/layout/AppShell";
import { AdminShell } from "@/components/layout/AdminShell";
import { RouteErrorBoundary } from "@/components/ErrorBoundary";

import LoginPage from "@/pages/auth/login";
import RegisterPage from "@/pages/auth/register";
import ForgotPasswordPage from "@/pages/auth/forgot-password";
import ResetPasswordPage from "@/pages/auth/reset-password";
import ForceChangePasswordPage from "@/pages/auth/force-change-password";

import AppFeed from "@/pages/app/feed";
import MemberDirectory from "@/pages/app/members";
import MessagesPage from "@/pages/app/messages";
import ProfilePage from "@/pages/app/profile";
import AppSettings from "@/pages/app/settings";
import CoursesPage from "@/pages/app/courses";
import BillingPage from "@/pages/app/billing";
import AccountDeletePage from "@/pages/app/account-delete";
import ReferralsPage from "@/pages/app/referrals";
import StreamPage from "@/pages/app/stream";
import PastStreamsPage from "@/pages/app/past-streams";
import MemberProfilePage from "@/pages/app/member-profile";
import MemberMapPage from "@/pages/app/map";
import CheckoutPage from "@/pages/checkout";
import OnboardingPage from "@/pages/onboarding";

import AdminDashboardPage from "@/pages/admin/dashboard";
import AdminMembersPage from "@/pages/admin/members";
import AdminMemberDetailPage from "@/pages/admin/member-detail";
import AdminContentPage from "@/pages/admin/content";
import AdminRolesPage from "@/pages/admin/roles";
import AdminSettingsPage from "@/pages/admin/settings";
import AdminTopicsPage from "@/pages/admin/topics";
import AdminCoursesPage from "@/pages/admin/courses";
import AdminBillingPage from "@/pages/admin/billing";
import AdminReferralsPage from "@/pages/admin/referrals";
import AdminStreamingPage from "@/pages/admin/streaming";
import AdminIntegrationsPage from "@/pages/admin/integrations";
import AdminEmailPage from "@/pages/admin/email";
import AdminAgentsPage from "@/pages/admin/agents";
import AdminInboundPage from "@/pages/admin/inbound";
import AdminSupportReportsPage from "@/pages/admin/support-reports";
import AdminSafetyPage from "@/pages/admin/safety";
import AdminLegalPage from "@/pages/admin/legal";

import CodeOfConductPage from "@/pages/legal/code-of-conduct";
import TermsPage from "@/pages/legal/terms";
import PrivacyPage from "@/pages/legal/privacy";
import { CodeOfConductGate } from "@/components/safety/CodeOfConductGate";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function ProtectedRoute({ children, adminOnly = false }: { children: React.ReactNode; adminOnly?: boolean }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-primary/30 border-t-primary rounded-full animate-spin" />
      </div>
    );
  }

  if (!user) {
    return <Redirect to="/auth" />;
  }

  if ((user as { mustChangePassword?: boolean }).mustChangePassword) {
    return <Redirect to="/auth/force-change-password" />;
  }

  if (adminOnly && user.role !== "admin") {
    return <Redirect to="/app" />;
  }

  return <>{children}</>;
}

function AuthRoute({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-primary/30 border-t-primary rounded-full animate-spin" />
      </div>
    );
  }

  if (user) {
    return <Redirect to="/app" />;
  }

  return <>{children}</>;
}

const ROUTE_LABELS: Record<string, string> = {
  "/app": "the home feed",
  "/app/messages": "messages",
  "/app/courses": "courses",
  "/app/billing": "billing",
  "/app/referrals": "referrals",
  "/app/stream": "the stream",
  "/app/past-streams": "past streams",
  "/app/map": "the map",
  "/app/members": "the directory",
  "/app/profile": "your profile",
  "/app/settings": "settings",
  "/admin": "the admin dashboard",
  "/admin/members": "admin members",
  "/admin/content": "admin content",
  "/admin/topics": "admin topics",
  "/admin/courses": "admin courses",
  "/admin/billing": "admin billing",
  "/admin/referrals": "admin referrals",
  "/admin/streaming": "admin streaming",
  "/admin/integrations": "admin integrations",
  "/admin/email": "admin email",
  "/admin/agents": "admin agents",
  "/admin/inbound": "admin inbound",
  "/admin/support-reports": "support reports",
  "/admin/roles": "admin roles",
  "/admin/legal": "admin legal",
  "/admin/settings": "admin settings",
};

function routeLabelFromLocation() {
  if (typeof window === "undefined") return "this page";
  const path = window.location.pathname.replace(import.meta.env.BASE_URL.replace(/\/$/, ""), "");
  if (ROUTE_LABELS[path]) return ROUTE_LABELS[path];
  // Strip dynamic segments (e.g. /app/members/42 -> /app/members)
  const trimmed = path.replace(/\/[^/]+$/, "");
  return ROUTE_LABELS[trimmed] ?? "this page";
}

function RouteThemeEnforcer() {
  const [location] = useLocation();
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    const isAdmin = location === "/admin" || location.startsWith("/admin/");
    if (isAdmin) {
      document.documentElement.classList.add("dark");
    } else {
      if (resolvedTheme === "dark") {
        document.documentElement.classList.add("dark");
      } else {
        document.documentElement.classList.remove("dark");
      }
    }
  }, [location, resolvedTheme]);

  return null;
}

function ThemeSync() {
  const { user } = useAuth();
  const { setTheme } = useTheme();
  const syncedRef = useRef(false);

  useEffect(() => {
    if (!user || syncedRef.current) return;
    syncedRef.current = true;
    const token = localStorage.getItem("lns_auth_token");
    if (!token) return;
    fetch(`${getApiBaseUrl()}api/users/me/appearance`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => r.json())
      .then((json) => {
        const pref = json?.data?.themePreference as ThemeMode | undefined;
        if (pref === "light" || pref === "dark" || pref === "system") {
          setTheme(pref);
        }
      })
      .catch(() => {});
  }, [user, setTheme]);

  return null;
}

function NativeSetup() {
  usePushNotifications();
  useDeepLinks();
  return null;
}

function RcSetup() {
  const { user } = useAuth();
  useEffect(() => {
    import("@/lib/revenuecat").then(({ initRevenueCat }) => {
      initRevenueCat(user ? String(user.id) : undefined).catch((err) => {
        console.warn("[RevenueCat] init error:", err);
      });
    });
  }, [user?.id]);
  return null;
}

function AppRoutes() {
  return (
    <ProtectedRoute>
      <WebSocketProvider>
        <NativeSetup />
        <CodeOfConductGate />
        <AppShell>
          <RouteErrorBoundary routeLabel={routeLabelFromLocation()}>
            <Switch>
              <Route path="/app" component={AppFeed} />
              <Route path="/app/messages" component={MessagesPage} />
              <Route path="/app/courses" component={CoursesPage} />
              <Route path="/app/billing" component={BillingPage} />
              <Route path="/app/account-delete" component={AccountDeletePage} />
              <Route path="/app/referrals" component={ReferralsPage} />
              <Route path="/app/stream" component={StreamPage} />
              <Route path="/app/past-streams" component={PastStreamsPage} />
              <Route path="/app/map" component={MemberMapPage} />
              <Route path="/app/members/:id" component={MemberProfilePage} />
              <Route path="/app/members" component={MemberDirectory} />
              <Route path="/app/profile" component={ProfilePage} />
              <Route path="/app/settings" component={AppSettings} />
              <Route component={NotFound} />
            </Switch>
          </RouteErrorBoundary>
        </AppShell>
      </WebSocketProvider>
    </ProtectedRoute>
  );
}

function AdminRoutes() {
  return (
    <ProtectedRoute adminOnly>
      <AdminShell>
        <RouteErrorBoundary routeLabel={routeLabelFromLocation()}>
        <Switch>
          <Route path="/admin" component={AdminDashboardPage} />
          <Route path="/admin/members/:id" component={AdminMemberDetailPage} />
          <Route path="/admin/members" component={AdminMembersPage} />
          <Route path="/admin/content" component={AdminContentPage} />
          <Route path="/admin/topics" component={AdminTopicsPage} />
          <Route path="/admin/courses" component={AdminCoursesPage} />
          <Route path="/admin/billing" component={AdminBillingPage} />
          <Route path="/admin/referrals" component={AdminReferralsPage} />
          <Route path="/admin/streaming" component={AdminStreamingPage} />
          <Route path="/admin/integrations" component={AdminIntegrationsPage} />
          <Route path="/admin/email" component={AdminEmailPage} />
          <Route path="/admin/agents" component={AdminAgentsPage} />
          <Route path="/admin/inbound" component={AdminInboundPage} />
          <Route path="/admin/support-reports" component={AdminSupportReportsPage} />
          <Route path="/admin/safety" component={AdminSafetyPage} />
          <Route path="/admin/legal" component={AdminLegalPage} />
          <Route path="/admin/roles" component={AdminRolesPage} />
          <Route path="/admin/settings" component={AdminSettingsPage} />
          <Route component={NotFound} />
        </Switch>
        </RouteErrorBoundary>
      </AdminShell>
    </ProtectedRoute>
  );
}

function AppRouter() {
  const [location] = useLocation();
  useIOSEdgeSwipeBack("[data-ios-edge-swipe-target]");

  if (location === "/") {
    return <Redirect to="/auth" />;
  }

  if (location === "/auth/register") {
    return <Redirect to="/checkout" />;
  }

  if (location === "/auth/forgot") {
    return <Route path="/auth/forgot" component={ForgotPasswordPage} />;
  }

  if (location === "/auth/reset-password") {
    return <Route path="/auth/reset-password" component={ResetPasswordPage} />;
  }

  if (location === "/auth/force-change-password") {
    return <Route path="/auth/force-change-password" component={ForceChangePasswordPage} />;
  }

  if (location === "/auth") {
    return (
      <AuthRoute>
        <Switch>
          <Route path="/auth" component={LoginPage} />
        </Switch>
      </AuthRoute>
    );
  }

  if (location.startsWith("/legal")) {
    return (
      <Switch>
        <Route path="/legal/code-of-conduct" component={CodeOfConductPage} />
        <Route path="/legal/terms" component={TermsPage} />
        <Route path="/legal/privacy" component={PrivacyPage} />
        <Route component={NotFound} />
      </Switch>
    );
  }

  if (location.startsWith("/checkout")) {
    return <Route path="/checkout" component={CheckoutPage} />;
  }

  if (location.startsWith("/onboarding")) {
    return (
      <ProtectedRoute>
        <Route path="/onboarding" component={OnboardingPage} />
      </ProtectedRoute>
    );
  }

  if (location.startsWith("/admin")) {
    return (
      <RequireActiveSubscription>
        <OnboardingGate>
          <AdminRoutes />
        </OnboardingGate>
      </RequireActiveSubscription>
    );
  }

  if (location.startsWith("/app")) {
    return (
      <RequireActiveSubscription>
        <OnboardingGate>
          <AppRoutes />
        </OnboardingGate>
      </RequireActiveSubscription>
    );
  }

  return <NotFound />;
}

/**
 * Redirects new members (onboardingCompletedAt is null on their profile) to
 * the /onboarding wizard. Existing members were backfilled at server boot
 * and therefore fall straight through. /auth, /legal, /checkout, and
 * /onboarding itself are all matched higher up in AppRouter so they never
 * reach this gate.
 */
/**
 * Hard subscription gate. Members without an active subscription cannot
 * reach Home/Map/Messages/More/Profile/Settings. Whitelisted paths:
 * - /app/billing — recovery + plan management
 * - /auth, /legal, /checkout, /onboarding — handled higher up in AppRouter
 *
 * Admins always pass (handled inside the hook).
 */
// Paths a member without an active subscription is still allowed to reach.
// /app/billing      — recovery + plan re-selection
// /app/account-delete — dedicated, gated-but-whitelisted exit path so the
//                       "Delete account" affordance in the recovery banner
//                       cannot loop the user back to /app/billing?recover=1
const SUBSCRIPTION_WHITELIST = new Set([
  "/app/billing",
  "/app/account-delete",
]);

function RequireActiveSubscription({ children }: { children: React.ReactNode }) {
  const access = useSubscriptionAccess();
  const [location] = useLocation();

  // Whitelist billing so users can recover or pick a plan. We must compare
  // against the *pathname* — wouter's location includes the querystring
  // (e.g. "/app/billing?recover=1"), and a string-equality check against
  // bare paths would otherwise reject the recovery URL and trap the user.
  const pathnameOnly = location.split("?")[0];
  if (SUBSCRIPTION_WHITELIST.has(pathnameOnly)) {
    return <>{children}</>;
  }

  if (access.status === "loading") {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-primary/30 border-t-primary rounded-full animate-spin" />
      </div>
    );
  }

  if (access.status === "needsSignup") {
    return <Redirect to="/checkout" />;
  }

  if (access.status === "needsRecovery") {
    return <Redirect to="/app/billing?recover=1" />;
  }

  return <>{children}</>;
}

function OnboardingGate({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading || !user) return <>{children}</>;
  // PRODUCT INTENT: admins are exempt from the member-facing onboarding
  // wizard. They are platform operators, not members, so the gate is
  // role-driven for admins regardless of the timestamp.
  if (user.role === "admin") return <>{children}</>;
  // For members, both a missing profile row and an unset timestamp count
  // as "not yet onboarded". Migration 007 also creates profile rows for
  // any orphan legacy users so this is a defense-in-depth check.
  if (!user.profile?.onboardingCompletedAt) {
    return <Redirect to="/onboarding" />;
  }
  return <>{children}</>;
}

function SplashController({ deferred }: { deferred: boolean }) {
  const { isLoading } = useAuth();

  useEffect(() => {
    if (!isNativePlatform) return;
    if (isLoading) return;
    if (deferred) return;
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        hideSplashScreen();
      });
    });
    return () => cancelAnimationFrame(id);
  }, [isLoading, deferred]);

  return null;
}

function IntroOverlay({ onComplete }: { onComplete: () => void }) {
  const { isLoading } = useAuth();
  const hidSplashRef = useRef(false);

  const handleMounted = useCallback(() => {
    if (hidSplashRef.current) return;
    hidSplashRef.current = true;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (isNativePlatform) hideSplashScreen({ immediate: true });
      });
    });
  }, []);

  // Safety net: if the lazy intro chunk fails to load (offline cold launch,
  // corrupt asset, etc.) within 3s, abort the intro so the app is never stuck
  // behind the native splash.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (hidSplashRef.current) return;
      onComplete();
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [onComplete]);

  return (
    <Suspense
      fallback={
        <div className="fixed inset-0 z-[100] bg-background flex items-center justify-center">
          <div className="w-8 h-8 border-4 border-primary/30 border-t-primary rounded-full animate-spin" />
        </div>
      }
    >
      <AnimatedIntro
        onComplete={onComplete}
        onMounted={handleMounted}
        holdForReadiness={isLoading}
      />
    </Suspense>
  );
}

function App() {
  const [introVisible, setIntroVisible] = useState(
    () => isNativePlatform && shouldPlayIntro(),
  );

  const handleIntroComplete = useCallback(() => {
    markIntroPlayed();
    setIntroVisible(false);
  }, []);

  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <AuthProvider>
              <RouteThemeEnforcer />
              <ThemeSync />
              <PlatformSettingsProvider>
                <BrandStyleInjector />
                <RcSetup />
                <SplashController deferred={introVisible} />
                <MobileAppBanner />
                <div data-ios-edge-swipe-target className="h-full">
                  <AppRouter />
                </div>
                {introVisible && <IntroOverlay onComplete={handleIntroComplete} />}
              </PlatformSettingsProvider>
            </AuthProvider>
          </WouterRouter>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

export default App;

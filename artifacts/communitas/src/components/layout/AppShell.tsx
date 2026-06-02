import { ReactNode, useState, useEffect, createContext, useContext } from "react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import {
  Home,
  Users,
  User,
  Settings,
  LogOut,
  Library,
  MessageCircle,
  BookOpen,
  CreditCard,
  Link2,
  Radio,
  Video,
  Map,
  MoreHorizontal,
  ChevronLeft,
  ChevronRight,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NotificationDropdown } from "@/components/app/NotificationDropdown";
import { EmailVerificationBanner } from "@/components/app/EmailVerificationBanner";
import { useUnreadMessages } from "@/hooks/use-unread-messages";
import { lmsApi } from "@/lib/lms-api";
import { usePlatformSettings } from "@/hooks/use-platform-settings";
import { AppLogo } from "@/components/AppLogo";

const FULL_WIDTH_ROUTES = ["/app/map", "/app/messages", "/app/members", "/app/stream"];

const SidebarContext = createContext({ collapsed: false });
export function useSidebar() {
  return useContext(SidebarContext);
}

function getPageTitle(path: string): string | null {
  if (path === "/app") return null;
  if (path.startsWith("/app/messages")) return "Messages";
  if (path.startsWith("/app/map")) return "Map";
  if (path.startsWith("/app/courses")) return "Courses";
  if (path.startsWith("/app/members")) return "Directory";
  if (path.startsWith("/app/billing")) return "Membership";
  if (path.startsWith("/app/past-streams")) return "Past Streams";
  if (path.startsWith("/app/stream")) return "Live";
  if (path.startsWith("/app/referrals")) return "Referrals";
  if (path.startsWith("/app/profile")) return "Profile";
  if (path.startsWith("/app/settings")) return "Settings";
  return null;
}

function isRouteActive(location: string, href: string): boolean {
  if (href === "/app") return location === "/app";
  return location.startsWith(href);
}

/**
 * True when the member is in the hard subscription-gate forced-recovery
 * flow (Task #259). In this state we must hide every "back to the app"
 * affordance — desktop sidebar nav, mobile bottom tabs, and the user-menu
 * deep links — so a lapsed member cannot tap a tab, get bounced back to
 * /app/billing?recover=1, and feel trapped. Only the brand header,
 * Log out, and Delete account remain reachable.
 */
function useIsForcedRecovery(location: string): boolean {
  const pathname = location.split("?")[0];
  // /app/account-delete is the dedicated whitelisted exit route reached
  // *from* recovery, so it must wear the same minimal chrome.
  if (pathname === "/app/account-delete") return true;
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("recover") === "1";
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const [location] = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  // On iPad-sized viewports (768–1024px) the sidebar must always show with
  // text labels. Touch users have no hover state to decode icon-only nav, and
  // Apple Guideline 4 explicitly requires every supported device to be usable.
  const [isIPadViewport, setIsIPadViewport] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia("(min-width: 768px) and (max-width: 1024px)").matches;
  });
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px) and (max-width: 1024px)");
    const update = () => setIsIPadViewport(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // On iPad always show expanded sidebar; on desktop respect user preference.
  const effectiveCollapsed = isIPadViewport ? false : collapsed;
  const [hasActiveCourses, setHasActiveCourses] = useState(false);
  const { unreadCount: messagesUnreadCount } = useUnreadMessages();
  const { enabledSections, brand } = usePlatformSettings();
  const isForcedRecovery = useIsForcedRecovery(location);

  const appName = brand.appName || "Lions Not Sheep";

  useEffect(() => {
    lmsApi.getActiveCourseCount()
      .then((data) => setHasActiveCourses(data.count > 0))
      .catch(() => setHasActiveCourses(false));
  }, []);

  const primaryNav = [
    ...(enabledSections.feed ? [{ href: "/app", label: "Home", icon: Home }] : []),
    ...(enabledSections.messaging ? [{ href: "/app/messages", label: "Messages", icon: MessageCircle }] : []),
  ];

  const exploreNav = [
    { href: "/app/map", label: "Map", icon: Map },
    { href: "/app/members", label: "Directory", icon: Users },
  ];

  const moreNav = [
    ...(enabledSections.streaming ? [{ href: "/app/stream", label: "Live", icon: Radio }] : []),
    ...(enabledSections.streaming ? [{ href: "/app/past-streams", label: "Past Streams", icon: Video }] : []),
    ...(enabledSections.referral ? [{ href: "/app/referrals", label: "Referrals", icon: Link2 }] : []),
  ];

  const learnNav = hasActiveCourses && enabledSections.lms
    ? [{ href: "/app/courses", label: "Courses", icon: BookOpen }]
    : [];

  const bottomTabs = [
    ...(enabledSections.feed ? [{ href: "/app", label: "Home", icon: Home }] : []),
    ...(enabledSections.messaging ? [{ href: "/app/messages", label: "Messages", icon: MessageCircle }] : []),
    { href: "/app/map", label: "Map", icon: Map },
    ...(hasActiveCourses && enabledSections.lms ? [{ href: "/app/courses", label: "Courses", icon: BookOpen }] : []),
    { href: "__more__", label: "More", icon: MoreHorizontal },
  ];

  useEffect(() => {
    setMoreOpen(false);
  }, [location]);

  if (!user) return null;

  const pathname = location.split("?")[0];
  const isFullWidth = FULL_WIDTH_ROUTES.some((r) => pathname === r);

  // Forced-recovery minimal shell (Task #259). When a member is locked out
  // for missing/lapsed subscription, render only the brand bar + Log out;
  // no sidebar, no bottom tabs, no profile dropdown deep links — every
  // such tap would just bounce them back here via RequireActiveSubscription.
  if (isForcedRecovery) {
    return (
      <SidebarContext.Provider value={{ collapsed: true }}>
        <div className="min-h-screen bg-background flex flex-col">
          <header
            className="shrink-0 z-50 flex items-center justify-between px-4 md:px-6 glass-chrome border-b border-border/40"
            style={{
              paddingTop: "env(safe-area-inset-top)",
              minHeight: "calc(env(safe-area-inset-top) + 3rem)",
            }}
            data-testid="header-recovery-shell"
          >
            <Link href="/app/billing?recover=1" className="flex items-center gap-2.5 hover:opacity-80 transition-opacity">
              <AppLogo className="h-7" />
            </Link>
            <Button
              variant="ghost"
              size="sm"
              onClick={logout}
              className="gap-2 text-destructive hover:text-destructive"
              data-testid="button-recovery-shell-logout"
            >
              <LogOut className="w-4 h-4" />
              <span className="hidden sm:inline">Log out</span>
            </Button>
          </header>
          <main className="flex-1 w-full max-w-3xl mx-auto p-4 md:p-8">
            {children}
          </main>
        </div>
      </SidebarContext.Provider>
    );
  }

  const renderNavItem = (item: { href: string; label: string; icon: React.ElementType }, isCollapsed: boolean, badge?: number) => {
    const active = isRouteActive(location, item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active ? "page" : undefined}
        aria-label={isCollapsed ? item.label : undefined}
        className={`group flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 relative focus:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring/70 focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar ${
          active
            ? "bg-foreground/10 text-sidebar-foreground font-semibold"
            : "text-sidebar-foreground/70 hover:bg-foreground/[0.06] hover:text-sidebar-foreground"
        } ${isCollapsed ? "justify-center" : ""}`}
        title={isCollapsed ? item.label : undefined}
      >
        {active && (
          <div aria-hidden="true" className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 bg-primary rounded-r-full" />
        )}
        <div className="relative shrink-0">
          <item.icon className="w-5 h-5" aria-hidden="true" />
          {badge != null && badge > 0 && (
            <span aria-label={`${badge} unread`} className="absolute -top-1.5 -right-2 min-w-[18px] h-[18px] bg-primary text-primary-foreground text-[10px] font-bold rounded-full flex items-center justify-center px-1 shadow-[0_0_8px_rgba(220,38,38,0.5)]">
              {badge > 99 ? "99+" : badge}
            </span>
          )}
        </div>
        {!isCollapsed && <span className="text-sm">{item.label}</span>}
      </Link>
    );
  };

  const renderNavSection = (label: string, items: typeof primaryNav, isCollapsed: boolean) => (
    <div className="space-y-0.5">
      {!isCollapsed && (
        <div className="px-3 pt-4 pb-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-sidebar-foreground/40">
            {label}
          </span>
        </div>
      )}
      {isCollapsed && <div className="pt-3" />}
      {items.map((item) => {
        const badge = item.href === "/app/messages" ? messagesUnreadCount : undefined;
        return renderNavItem(item, isCollapsed, badge);
      })}
    </div>
  );

  return (
    <SidebarContext.Provider value={{ collapsed: effectiveCollapsed }}>
      <div className="h-full md:h-auto md:min-h-screen bg-background flex w-full">
        {/* Desktop Sidebar */}
        <aside
          className={`hidden md:flex flex-col border-r border-sidebar-border bg-sidebar shrink-0 sticky top-0 h-screen overflow-x-hidden transition-all duration-200 ${
            effectiveCollapsed ? "w-[68px]" : "w-[240px]"
          }`}
        >
          {/* Brand area */}
          <div className={`shrink-0 border-b border-sidebar-border ${effectiveCollapsed ? "px-3 py-4" : "px-5 py-5"}`}>
            <Link
              href="/app"
              className="flex flex-col min-w-0 hover:opacity-80 transition-opacity"
            >
              {!effectiveCollapsed ? (
                <AppLogo className="w-full max-w-[180px] h-auto self-start" />
              ) : (
                <AppLogo className="h-5 max-w-full self-start" />
              )}
            </Link>
          </div>

          {/* Navigation */}
          <nav aria-label="Main" className={`flex-1 min-h-0 overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch] [scrollbar-width:thin] ${effectiveCollapsed ? "px-2 py-2" : "px-3 py-1"}`}>
            {renderNavSection("", primaryNav, effectiveCollapsed)}
            {renderNavSection("Explore", exploreNav, effectiveCollapsed)}
            {learnNav.length > 0 && renderNavSection("Learn", learnNav, effectiveCollapsed)}
            {renderNavSection("More", moreNav, effectiveCollapsed)}

            {/* Notifications */}
            <div className={`mt-4 ${effectiveCollapsed ? "flex justify-center" : "px-1"}`}>
              <NotificationDropdown />
            </div>
          </nav>

          {/* Collapse toggle — hidden on iPad (touch users have no hover for icon tooltips) */}
          {!isIPadViewport && (
            <div className="shrink-0 px-3 py-2 border-t border-sidebar-border/50">
              <button
                onClick={() => setCollapsed(!collapsed)}
                aria-expanded={!collapsed}
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                className={`flex items-center gap-2 text-sidebar-foreground/50 hover:text-sidebar-foreground transition-colors w-full rounded-lg px-2 py-2 hover:bg-sidebar-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring/70 focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar ${
                  collapsed ? "justify-center" : ""
                }`}
              >
                {collapsed ? <ChevronRight className="w-4 h-4" aria-hidden="true" /> : <ChevronLeft className="w-4 h-4" aria-hidden="true" />}
                {!collapsed && <span className="text-xs">Collapse</span>}
              </button>
            </div>
          )}

          {/* User profile area */}
          <div className="shrink-0 p-3 border-t border-sidebar-border/50">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  className={`w-full gap-3 h-auto py-2 hover:bg-sidebar-accent text-sidebar-foreground ${
                    effectiveCollapsed ? "justify-center px-2" : "justify-start px-2"
                  }`}
                >
                  <Avatar className="w-8 h-8 border border-sidebar-border">
                    <AvatarImage src={user.profile?.avatarUrl} />
                    <AvatarFallback className="bg-primary/15 text-primary text-xs font-semibold">
                      {user.firstName?.[0] || user.email[0].toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  {!effectiveCollapsed && (
                    <div className="flex flex-col items-start text-left flex-1 min-w-0">
                      <span className="text-sm font-medium truncate w-full">
                        {user.firstName ? `${user.firstName} ${user.lastName || ""}` : user.username}
                      </span>
                    </div>
                  )}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-[200px]">
                <Link href="/app/profile">
                  <DropdownMenuItem className="cursor-pointer">
                    <User className="w-4 h-4 mr-2" />
                    Profile
                  </DropdownMenuItem>
                </Link>
                <Link href="/app/settings">
                  <DropdownMenuItem className="cursor-pointer">
                    <Settings className="w-4 h-4 mr-2" />
                    Settings
                  </DropdownMenuItem>
                </Link>
                <Link href="/app/billing">
                  <DropdownMenuItem className="cursor-pointer">
                    <CreditCard className="w-4 h-4 mr-2" />
                    Membership
                  </DropdownMenuItem>
                </Link>
                {user.role === "admin" && (
                  <>
                    <DropdownMenuSeparator />
                    <Link href="/admin">
                      <DropdownMenuItem className="cursor-pointer text-primary">
                        <Library className="w-4 h-4 mr-2" />
                        Admin Portal
                      </DropdownMenuItem>
                    </Link>
                  </>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={logout}
                  className="text-destructive focus:bg-destructive/10 cursor-pointer"
                >
                  <LogOut className="w-4 h-4 mr-2" />
                  Log out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </aside>

        {/* Main Content — fixed-viewport flex column on mobile so header & nav stay pinned */}
        <main className="flex-1 flex flex-col min-w-0 relative h-full md:h-auto md:min-h-screen overflow-hidden md:overflow-visible">
          {/* Mobile Header — always-on glass chrome (Apple Fitness inspired). shrink-0 so only middle scrolls. */}
          <header
            className="md:hidden shrink-0 z-50 flex items-center justify-between px-4 glass-chrome border-b border-border/40"
            style={{
              paddingTop: "env(safe-area-inset-top)",
              minHeight: "calc(env(safe-area-inset-top) + 2.75rem)",
            }}
          >
            <div className="flex items-center gap-2.5">
              {getPageTitle(location) ? (
                <span className="font-serif font-bold text-[17px] text-foreground uppercase tracking-wide">
                  {getPageTitle(location)}
                </span>
              ) : (
                <AppLogo className="h-7 w-auto max-w-[160px]" />
              )}
            </div>

            <div className="flex items-center gap-1">
              {/* Circular icon button chrome — wraps the notification trigger so it reads as a discrete pill */}
              <div className="rounded-full bg-foreground/[0.06] hover:bg-foreground/[0.10] transition-colors ring-1 ring-foreground/[0.06]">
                <NotificationDropdown />
              </div>
            </div>
          </header>

          <div className="shrink-0">
            <EmailVerificationBanner />
          </div>

          {/* Scroll container — ONLY this region scrolls on mobile */}
          <div
            className={`flex-1 min-h-0 w-full overflow-y-auto md:overflow-visible overscroll-contain [-webkit-overflow-scrolling:touch] ${
              isFullWidth
                ? "p-0 md:p-0"
                : "max-w-5xl mx-auto p-4 md:p-8 lg:p-10 pb-6 md:pb-8"
            }`}
            style={{
              // Reserve scroll-into-view room equal to the keyboard inset.
              scrollPaddingBottom: "var(--kb-inset, 0px)",
            }}
          >
            {children}
            {/* Spacer that grows scrollable area while the iOS keyboard is open
                so any focused inline input (post composer, profile, payments,
                login, etc.) can scroll above the keyboard. 0 on web / when
                keyboard is closed. Skipped on full-width routes (chat, map,
                members, stream) — those manage their own layout and a global
                spacer would create phantom scroll space below their content. */}
            {!isFullWidth && (
              <div aria-hidden="true" style={{ height: "var(--kb-inset, 0px)" }} />
            )}
          </div>

          {/* Mobile Bottom Tab Bar — iOS glass with brand-tinted active state. In flex flow (not fixed) so it pins via shrink-0. */}
          <nav aria-label="Primary" className="md:hidden shrink-0 z-50 glass-chrome border-t border-border/40" style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}>
            <div className="flex items-stretch justify-around h-16">
              {bottomTabs.map((tab) => {
                if (tab.href === "__more__") {
                  const isMoreActive = moreOpen;
                  return (
                    <button
                      key="more"
                      onClick={() => setMoreOpen(true)}
                      aria-haspopup="dialog"
                      aria-expanded={moreOpen}
                      aria-label="More navigation options"
                      className={`relative flex flex-col items-center justify-center gap-1 flex-1 h-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/60 ${
                        isMoreActive ? "text-foreground" : "text-foreground/70"
                      }`}
                    >
                      {isMoreActive && (
                        <span aria-hidden="true" className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-[3px] rounded-b-full bg-primary tab-active-glow" />
                      )}
                      <Avatar className={`w-7 h-7 transition-all ${isMoreActive ? "ring-2 ring-primary ring-offset-2 ring-offset-background" : "ring-1 ring-foreground/10"}`}>
                        <AvatarImage src={user.profile?.avatarUrl} />
                        <AvatarFallback className="bg-primary/15 text-primary text-[11px] font-semibold">
                          {user.firstName?.[0] || user.email[0].toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <span className={`text-[10px] leading-none ${isMoreActive ? "font-semibold" : "font-medium"}`}>{tab.label}</span>
                    </button>
                  );
                }
                const active = isRouteActive(location, tab.href);
                const tabBadge = tab.href === "/app/messages" ? messagesUnreadCount : 0;
                return (
                  <Link
                    key={tab.href}
                    href={tab.href}
                    aria-current={active ? "page" : undefined}
                    className={`relative flex flex-col items-center justify-center gap-1 flex-1 h-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/60 ${
                      active
                        ? "text-primary"
                        : "text-foreground/70 active:text-foreground"
                    }`}
                  >
                    {active && (
                      <span aria-hidden="true" className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-[3px] rounded-b-full bg-primary tab-active-glow" />
                    )}
                    <div className="relative">
                      <tab.icon className={`w-6 h-6 transition-all ${active ? "stroke-[2.25px] tab-active-glow" : "stroke-[1.75px]"}`} aria-hidden="true" />
                      {tabBadge > 0 && (
                        <span aria-label={`${tabBadge} unread`} className="absolute -top-1.5 -right-2.5 min-w-[18px] h-[18px] bg-primary text-primary-foreground text-[10px] font-bold rounded-full flex items-center justify-center px-1 shadow-[0_0_8px_rgba(220,38,38,0.5)]">
                          {tabBadge > 99 ? "99+" : tabBadge}
                        </span>
                      )}
                    </div>
                    <span className={`text-[10px] leading-none ${active ? "font-semibold" : "font-medium"}`}>
                      {tab.label}
                    </span>
                  </Link>
                );
              })}
            </div>
          </nav>

          {/* More Menu Overlay (Mobile) — glass bottom sheet */}
          {moreOpen && (
            <div className="md:hidden fixed inset-0 z-[60] flex flex-col" role="dialog" aria-modal="true" aria-label="More navigation">
              <div
                className="absolute inset-0 bg-black/50 backdrop-blur-md"
                onClick={() => setMoreOpen(false)}
              />
              <div className="relative mt-auto glass-chrome-strong rounded-t-2xl border-t border-border/40 animate-sheet-spring-in shadow-2xl" style={{ paddingBottom: "env(safe-area-inset-bottom, 8px)" }}>
                {/* Drag handle */}
                <div className="flex justify-center pt-2 pb-1">
                  <div aria-hidden="true" className="w-10 h-1 rounded-full bg-foreground/20" />
                </div>
                <div className="flex items-center justify-between px-5 pt-1 pb-3">
                  <span className="font-serif font-bold text-base uppercase tracking-wide">More</span>
                  <button
                    onClick={() => setMoreOpen(false)}
                    aria-label="Close more menu"
                    className="h-10 w-10 -mr-2 flex items-center justify-center rounded-full hover:bg-foreground/10 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-foreground/60"
                  >
                    <X className="w-5 h-5 text-muted-foreground" aria-hidden="true" />
                  </button>
                </div>

                {/* User identity card */}
                <Link
                  href="/app/profile"
                  className="mx-4 mb-2 flex items-center gap-3 p-3 rounded-xl bg-foreground/[0.04] hover:bg-foreground/[0.08] transition-colors border border-border/30"
                >
                  <Avatar className="w-12 h-12 ring-2 ring-primary/40">
                    <AvatarImage src={user.profile?.avatarUrl} />
                    <AvatarFallback className="bg-primary/15 text-primary text-base font-semibold">
                      {user.firstName?.[0] || user.email[0].toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="flex flex-col min-w-0 flex-1">
                    <span className="text-sm font-semibold truncate">
                      {user.firstName ? `${user.firstName} ${user.lastName || ""}`.trim() : user.username}
                    </span>
                    <span className="text-xs text-muted-foreground truncate">View profile</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" aria-hidden="true" />
                </Link>

                <nav aria-label="More" className="px-4 py-2 space-y-0.5">
                  {[...moreNav, ...exploreNav.filter(n => n.href === "/app/members")].map((item) => {
                    const active = isRouteActive(location, item.href);
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        aria-current={active ? "page" : undefined}
                        className={`flex items-center gap-3 px-3 py-3 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-foreground/60 ${
                          active
                            ? "bg-white/10 text-foreground font-semibold"
                            : "text-foreground hover:bg-white/[0.06]"
                        }`}
                      >
                        <item.icon className="w-5 h-5" aria-hidden="true" />
                        <span className="text-sm">{item.label}</span>
                      </Link>
                    );
                  })}

                  <div className="pt-2 mt-2 border-t border-border/30 space-y-1">
                    <Link
                      href="/app/profile"
                      className="flex items-center gap-3 px-3 py-3 rounded-lg text-foreground hover:bg-white/[0.06] transition-colors"
                    >
                      <User className="w-5 h-5" />
                      <span className="text-sm">Profile</span>
                    </Link>
                    <Link
                      href="/app/settings"
                      className="flex items-center gap-3 px-3 py-3 rounded-lg text-foreground hover:bg-white/[0.06] transition-colors"
                    >
                      <Settings className="w-5 h-5" />
                      <span className="text-sm">Settings</span>
                    </Link>
                    <Link
                      href="/app/billing"
                      className="flex items-center gap-3 px-3 py-3 rounded-lg text-foreground hover:bg-white/[0.06] transition-colors"
                    >
                      <CreditCard className="w-5 h-5" />
                      <span className="text-sm">Membership</span>
                    </Link>
                    {user.role === "admin" && (
                      <Link
                        href="/admin"
                        className="flex items-center gap-3 px-3 py-3 rounded-lg text-primary hover:bg-primary/10 transition-colors"
                      >
                        <Library className="w-5 h-5" />
                        <span className="text-sm font-medium">Admin Portal</span>
                      </Link>
                    )}
                    <button
                      onClick={logout}
                      className="w-full flex items-center gap-3 px-3 py-3 rounded-lg text-destructive hover:bg-destructive/10 transition-colors"
                    >
                      <LogOut className="w-5 h-5" />
                      <span className="text-sm">Log out</span>
                    </button>
                  </div>
                </nav>
              </div>
            </div>
          )}
        </main>
      </div>
    </SidebarContext.Provider>
  );
}

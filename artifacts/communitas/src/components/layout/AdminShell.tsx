import { ReactNode, useMemo } from "react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { usePlatformSettings, resolveLogoSrc } from "@/hooks/use-platform-settings";
import { 
  LayoutDashboard, 
  Users, 
  FileText, 
  Hash,
  ShieldAlert, 
  Settings, 
  ArrowLeft,
  Menu,
  BookOpen,
  CreditCard,
  Link2,
  Radio,
  Webhook,
  Mail,
  Bot,
  ArrowDownToLine,
  LifeBuoy,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";

export function AdminShell({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [location] = useLocation();
  const { enabledSections, brand } = usePlatformSettings();

  const logoSrc = resolveLogoSrc(brand.logoUrl);
  const appName = brand.appName || "Lions Not Sheep";

  const navItems = useMemo(() => {
    const items = [
      { href: "/admin", label: "Dashboard", icon: LayoutDashboard },
      { href: "/admin/members", label: "Members", icon: Users },
    ];
    if (enabledSections.feed) {
      items.push({ href: "/admin/content", label: "Content", icon: FileText });
      items.push({ href: "/admin/topics", label: "Topics", icon: Hash });
    }
    if (enabledSections.lms) {
      items.push({ href: "/admin/courses", label: "Courses", icon: BookOpen });
    }
    items.push({ href: "/admin/billing", label: "Billing", icon: CreditCard });
    if (enabledSections.referral) {
      items.push({ href: "/admin/referrals", label: "Referrals", icon: Link2 });
    }
    if (enabledSections.streaming) {
      items.push({ href: "/admin/streaming", label: "Streaming", icon: Radio });
    }
    items.push({ href: "/admin/integrations", label: "Integrations", icon: Webhook });
    items.push({ href: "/admin/email", label: "Email", icon: Mail });
    if (enabledSections.agents) {
      items.push({ href: "/admin/agents", label: "AI Agents", icon: Bot });
    }
    items.push({ href: "/admin/inbound", label: "Inbound API", icon: ArrowDownToLine });
    items.push({ href: "/admin/support-reports", label: "Support Reports", icon: LifeBuoy });
    items.push({ href: "/admin/safety", label: "Safety", icon: ShieldAlert });
    items.push({ href: "/admin/legal", label: "Legal", icon: FileText });
    items.push({ href: "/admin/roles", label: "Roles", icon: ShieldAlert });
    items.push({ href: "/admin/settings", label: "Settings", icon: Settings });
    return items;
  }, [enabledSections]);

  if (!user || user.role !== "admin") return null;

  return (
    <div className="h-full lg:h-auto lg:min-h-screen bg-background flex w-full">
      <aside className="hidden lg:flex flex-col w-64 bg-sidebar text-sidebar-foreground border-r border-sidebar-border shrink-0 sticky top-0 h-screen overflow-x-hidden">
        <div className="shrink-0 p-6 pb-2">
          <div className="mb-4">
            <img
              src={logoSrc}
              alt={appName}
              className="h-7 max-w-full mb-1"
              style={{ filter: "invert(1) brightness(2)" }}
            />
            <span className="text-[10px] text-white/60 uppercase tracking-[0.15em]">Admin</span>
          </div>
        </div>
        <nav aria-label="Admin sections" className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 space-y-1 py-1 [-webkit-overflow-scrolling:touch] [scrollbar-width:thin]">
          {navItems.map((item) => {
            const isActive = location === item.href || (item.href !== "/admin" && location.startsWith(item.href));
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-md transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar ${
                  isActive
                    ? "bg-primary/15 text-primary font-medium ring-1 ring-primary/40"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <item.icon className="w-5 h-5" aria-hidden="true" />
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="shrink-0 p-4 border-t border-border">
          <Link href="/app" className="flex items-center gap-3 px-3 py-2.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar">
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
            Back to App
          </Link>
        </div>
      </aside>

      <main className="flex-1 flex flex-col min-w-0 h-full lg:h-auto lg:min-h-screen overflow-hidden lg:overflow-visible">
        <header
          className="lg:hidden shrink-0 z-50 bg-card text-card-foreground border-b border-border flex items-center justify-between px-4"
          style={{
            paddingTop: "env(safe-area-inset-top)",
            minHeight: "calc(env(safe-area-inset-top) + 2.75rem)",
          }}
        >
          <div className="flex items-center gap-2">
            <span className="font-serif font-bold text-lg text-white uppercase tracking-wide">{appName} Admin</span>
          </div>

          <Sheet>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Open admin menu"
                className="h-11 w-11 shrink-0"
              >
                <Menu className="!w-7 !h-7" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-[280px] p-0 flex flex-col h-full">
              <div
                className="shrink-0 px-6 pb-4"
                style={{ paddingTop: "calc(env(safe-area-inset-top) + 1.5rem)" }}
              >
                <img
                  src={logoSrc}
                  alt={appName}
                  className="h-8 max-w-full mb-1"
                  style={{ filter: "invert(1) brightness(2)" }}
                />
                <span className="text-[10px] text-white/60 uppercase tracking-[0.15em]">Admin</span>
              </div>
              <nav aria-label="Admin sections" className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 py-2 space-y-2 [-webkit-overflow-scrolling:touch] [scrollbar-width:thin]">
                {navItems.map((item) => {
                  const isActive = location === item.href || (item.href !== "/admin" && location.startsWith(item.href));
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={isActive ? "page" : undefined}
                      className={`flex items-center gap-3 px-3 py-3 rounded-md transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar ${
                        isActive
                          ? "bg-primary/15 text-primary font-medium ring-1 ring-primary/40"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground"
                      }`}
                    >
                      <item.icon className="w-5 h-5" aria-hidden="true" />
                      {item.label}
                    </Link>
                  );
                })}
              </nav>
              <div
                className="shrink-0 p-4 border-t border-border"
                style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 1rem)" }}
              >
                 <Link href="/app" className="flex items-center gap-3 px-3 py-3 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar">
                   <ArrowLeft className="w-5 h-5" aria-hidden="true" /> Back to App
                 </Link>
              </div>
            </SheetContent>
          </Sheet>
        </header>

        <div
          className="flex-1 min-h-0 w-full overflow-y-auto lg:overflow-visible overscroll-contain [-webkit-overflow-scrolling:touch]"
          style={{ scrollPaddingBottom: "var(--kb-inset, 0px)" }}
        >
          <div className="w-full max-w-6xl mx-auto p-4 md:p-8 lg:p-12">
            {children}
          </div>
          {/* Keyboard spacer — grows scrollable area when the iOS keyboard is
              open so focused admin form inputs can scroll above the keyboard. */}
          <div aria-hidden="true" style={{ height: "var(--kb-inset, 0px)" }} />
        </div>
      </main>
    </div>
  );
}

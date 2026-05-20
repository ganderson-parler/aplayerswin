import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { isNativePlatform } from "@/lib/capacitor";
import { usePlatformSettings, resolveLogoSrc } from "@/hooks/use-platform-settings";

const DISMISS_KEY = "lns_app_banner_dismissed_at";
const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const BUNDLE_ID_ANDROID = "com.lionsnotsheep.brotherhood";

// TODO: replace with the 10-digit Apple App ID from App Store Connect
// (e.g. "id1234567890") to deep-link directly to the listing. Until then,
// fall back to a search URL so the banner still works.
const APPLE_APP_ID: string | null = null;

const APP_STORE_URL = APPLE_APP_ID
  ? `https://apps.apple.com/app/${APPLE_APP_ID}`
  : "https://apps.apple.com/search?term=lions+not+sheep+brotherhood";
const PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${BUNDLE_ID_ANDROID}`;

type MobilePlatform = "ios" | "android" | null;

function detectMobilePlatform(): MobilePlatform {
  if (typeof navigator === "undefined") return null;
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/Android/i.test(ua)) return "android";
  return null;
}

function isRecentlyDismissed(): boolean {
  if (typeof localStorage === "undefined") return false;
  const raw = localStorage.getItem(DISMISS_KEY);
  if (!raw) return false;
  const ts = Number(raw);
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts < DISMISS_TTL_MS;
}

/**
 * Sticky-top banner shown to mobile-web visitors prompting them to install
 * the native app. Hidden inside the Capacitor wrapper (so users in the app
 * never see "Open in App Store"), hidden on desktop, and dismissable for
 * 7 days.
 */
export function MobileAppBanner() {
  const { brand } = usePlatformSettings();
  const [visible, setVisible] = useState(false);
  const [platform, setPlatform] = useState<MobilePlatform>(null);

  useEffect(() => {
    if (isNativePlatform) return;
    const detected = detectMobilePlatform();
    if (!detected) return;
    if (isRecentlyDismissed()) return;
    setPlatform(detected);
    setVisible(true);
  }, []);

  if (!visible || !platform) return null;

  const storeUrl = platform === "ios" ? APP_STORE_URL : PLAY_STORE_URL;
  const storeLabel = platform === "ios" ? "App Store" : "Play Store";
  const logoSrc = resolveLogoSrc(brand.logoUrl);

  const handleDismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      // localStorage unavailable (private mode) — best effort.
    }
    setVisible(false);
  };

  return (
    <div
      role="region"
      aria-label="Get the app"
      data-testid="mobile-app-banner"
      className="sticky top-0 z-40 flex items-center gap-3 border-b border-border bg-card/95 backdrop-blur px-3 py-2 shadow-sm"
      style={{ paddingTop: "max(0.5rem, env(safe-area-inset-top))" }}
    >
      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Dismiss"
        className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors -ml-1"
        data-testid="button-dismiss-app-banner"
      >
        <X className="h-4 w-4" />
      </button>
      <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-background border border-border">
        <img
          src={logoSrc}
          alt={brand.appName}
          className="h-7 w-7 object-contain"
          style={{ filter: "invert(1) brightness(2)" }}
        />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground leading-tight truncate">
          Get the {brand.appName} app
        </p>
        <p className="text-xs text-muted-foreground leading-tight truncate">
          Faster, with push notifications &amp; biometric login
        </p>
      </div>
      <a
        href={storeUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="shrink-0 inline-flex items-center justify-center rounded-full bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 transition-colors"
        data-testid="link-open-app-store"
      >
        Open
      </a>
    </div>
  );
}

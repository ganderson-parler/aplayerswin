import { useTheme } from "@/contexts/ThemeContext";
import { usePlatformSettings, resolveLogoSrc } from "@/hooks/use-platform-settings";
import brandConfig from "@/brand.config";

interface AppLogoProps {
  className?: string;
  alt?: string;
  /**
   * Override theme detection for contexts with a fixed background color.
   * - "auto" (default): picks the asset that matches the active theme.
   * - "dark":  always uses the dark-background variant (white wordmark).
   *            Use on pages/panels with a hardcoded dark/black background.
   * - "light": always uses the light-background variant (dark wordmark).
   *            Use on pages/panels with a hardcoded light/white background.
   */
  variant?: "auto" | "dark" | "light";
}

/**
 * Theme-aware brand logo. In dark mode renders the white-text wordmark;
 * in light mode renders the dark-text variant. If the admin has configured
 * a custom logo URL via the platform settings it is used as-is (single
 * image, no theme switch) to respect admin intent.
 */
export function AppLogo({ className, alt, variant = "auto" }: AppLogoProps) {
  const { resolvedTheme } = useTheme();
  const { brand } = usePlatformSettings();

  const appName = alt ?? brand.appName;

  if (brand.logoUrl) {
    return (
      <img
        src={resolveLogoSrc(brand.logoUrl)}
        alt={appName}
        className={className}
      />
    );
  }

  const effectiveTheme =
    variant === "dark" ? "dark" :
    variant === "light" ? "light" :
    resolvedTheme;

  const asset = effectiveTheme === "dark" ? brandConfig.logoDark : brandConfig.logoLight;
  // Root-relative so the WebView loads from its own bundle on native and the
  // browser resolves against the page origin on web — never the API server.
  const src = `/${asset}`;

  return <img src={src} alt={appName} className={className} />;
}

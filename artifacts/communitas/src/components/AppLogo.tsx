import { useTheme } from "@/contexts/ThemeContext";
import { usePlatformSettings, resolveLogoSrc } from "@/hooks/use-platform-settings";
import { getApiBaseUrl } from "@/lib/capacitor";
import brandConfig from "@/brand.config";

interface AppLogoProps {
  className?: string;
  alt?: string;
}

/**
 * Theme-aware brand logo. In dark mode renders the white-text wordmark;
 * in light mode renders the dark-text variant. If the admin has configured
 * a custom logo URL via the platform settings it is used as-is (single
 * image, no theme switch) to respect admin intent.
 */
export function AppLogo({ className, alt }: AppLogoProps) {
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

  const asset = resolvedTheme === "dark" ? brandConfig.logoDark : brandConfig.logoLight;
  const src = `${getApiBaseUrl()}${asset}`;

  return <img src={src} alt={appName} className={className} />;
}

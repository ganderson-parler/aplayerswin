import * as React from "react";
import { usePlatformSettings, resolveLogoSrc } from "@/hooks/use-platform-settings";
import { cn } from "@/lib/utils";

interface AuthHeaderProps {
  /** Optional decorative element (icon badge, status icon) rendered between
   *  the logo and the heading content. */
  icon?: React.ReactNode;
  /** Heading + body content (h2, p, etc.). Centered on mobile, left on lg+. */
  children: React.ReactNode;
  className?: string;
}

/**
 * Shared header block for every auth screen (login, register, forgot,
 * reset, force-change). Renders the brand logo plus the page-specific
 * heading content with consistent alignment:
 *   - mobile: centered
 *   - lg+:    left-aligned (matches the marketing two-column layout)
 *
 * Centralizing this guarantees the logo position stays consistent across
 * the auth flow — previous bugs (e.g. forgot-password logo always
 * left-aligned on mobile) came from each page rolling its own header.
 */
export function AuthHeader({ icon, children, className }: AuthHeaderProps) {
  const { brand } = usePlatformSettings();
  const logoSrc = resolveLogoSrc(brand.logoUrl);
  const appName = brand.appName;

  return (
    <div
      className={cn(
        "mb-8 lg:mb-10 w-full flex flex-col items-center lg:items-start text-center lg:text-left",
        className,
      )}
    >
      <img
        src={logoSrc}
        alt={appName}
        className="h-16 lg:h-12 mb-6 max-w-full object-contain"
        style={{ filter: "invert(1) brightness(2)" }}
      />
      {icon && <div className="mb-4">{icon}</div>}
      {children}
    </div>
  );
}

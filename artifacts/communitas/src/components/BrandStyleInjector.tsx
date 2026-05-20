import { useEffect } from "react";
import { usePlatformSettings } from "@/hooks/use-platform-settings";

function hexToHsl(hex: string): string | null {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!result) return null;

  const r = parseInt(result[1], 16) / 255;
  const g = parseInt(result[2], 16) / 255;
  const b = parseInt(result[3], 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
        break;
      case g:
        h = ((b - r) / d + 2) / 6;
        break;
      case b:
        h = ((r - g) / d + 4) / 6;
        break;
    }
  }

  return `${Math.round(h * 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

export function BrandStyleInjector() {
  const { brand, isLoaded } = usePlatformSettings();

  useEffect(() => {
    if (!isLoaded) return;

    const root = document.documentElement;

    if (brand.primaryColor) {
      const hsl = hexToHsl(brand.primaryColor);
      if (hsl) {
        root.style.setProperty("--primary", hsl);
        root.style.setProperty("--ring", hsl);
        root.style.setProperty("--chart-1", hsl);
        root.style.setProperty("--sidebar-ring", hsl);
      }
    } else {
      root.style.removeProperty("--primary");
      root.style.removeProperty("--ring");
      root.style.removeProperty("--chart-1");
      root.style.removeProperty("--sidebar-ring");
    }

    if (brand.gradientStart) {
      root.style.setProperty("--brand-gradient-start", brand.gradientStart);
    } else {
      root.style.removeProperty("--brand-gradient-start");
    }

    if (brand.gradientEnd) {
      root.style.setProperty("--brand-gradient-end", brand.gradientEnd);
    } else {
      root.style.removeProperty("--brand-gradient-end");
    }

    if (brand.fontFamily) {
      root.style.setProperty("--app-font-sans", brand.fontFamily);
    } else {
      root.style.removeProperty("--app-font-sans");
    }
  }, [brand, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    if (brand.appName) {
      document.title = brand.appName;
    }
  }, [brand.appName, isLoaded]);

  return null;
}

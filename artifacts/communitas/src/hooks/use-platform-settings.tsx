import { createContext, useContext, useEffect, useState, useCallback, ReactNode } from "react";
import { useAuth } from "@/hooks/use-auth";

import { getApiBaseUrl } from "@/lib/capacitor";
import brandConfig from "@/brand.config";

export interface EnabledSections {
  feed: boolean;
  messaging: boolean;
  lms: boolean;
  streaming: boolean;
  referral: boolean;
  agents: boolean;
  openRegistration?: boolean;
  memberPolls?: boolean;
  defaultPostVisibility?: string;
}

export interface BrandSettings {
  appName: string;
  primaryColor: string;
  gradientStart: string;
  gradientEnd: string;
  logoUrl: string;
  fontFamily: string;
}

const DEFAULT_SECTIONS: EnabledSections = {
  feed: true,
  messaging: true,
  lms: true,
  streaming: true,
  referral: true,
  agents: true,
  openRegistration: true,
  memberPolls: true,
  defaultPostVisibility: "members",
};

const DEFAULT_BRAND: BrandSettings = {
  appName: brandConfig.appName,
  primaryColor: "",
  gradientStart: "",
  gradientEnd: "",
  logoUrl: "",
  fontFamily: "",
};

interface AppSettingsResponse {
  data: {
    appName?: string;
    primaryColor?: string;
    gradientStart?: string;
    gradientEnd?: string;
    logoUrl?: string;
    fontFamily?: string;
    enabledSections?: Partial<EnabledSections>;
  };
}

export function resolveLogoSrc(url: string): string {
  if (!url) return `${getApiBaseUrl()}${brandConfig.defaultLogoAsset}`;
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  return `${getApiBaseUrl()}api/app/brand-logo`;
}

interface PlatformSettingsContextValue {
  enabledSections: EnabledSections;
  brand: BrandSettings;
  isLoaded: boolean;
  refetch: () => void;
}

const PlatformSettingsContext = createContext<PlatformSettingsContextValue>({
  enabledSections: DEFAULT_SECTIONS,
  brand: DEFAULT_BRAND,
  isLoaded: false,
  refetch: () => {},
});

export function PlatformSettingsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [enabledSections, setEnabledSections] = useState<EnabledSections>(DEFAULT_SECTIONS);
  const [brand, setBrand] = useState<BrandSettings>(DEFAULT_BRAND);
  const [isLoaded, setIsLoaded] = useState(false);

  const fetchSettings = useCallback(() => {
    fetch(`${getApiBaseUrl()}api/app/settings`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: AppSettingsResponse | null) => {
        if (json?.data) {
          const d = json.data;
          if (d.enabledSections) {
            setEnabledSections({ ...DEFAULT_SECTIONS, ...d.enabledSections });
          }
          setBrand({
            appName: d.appName || DEFAULT_BRAND.appName,
            primaryColor: d.primaryColor || "",
            gradientStart: d.gradientStart || "",
            gradientEnd: d.gradientEnd || "",
            logoUrl: d.logoUrl || "",
            fontFamily: d.fontFamily || "",
          });
        }
        setIsLoaded(true);
      })
      .catch(() => {
        setIsLoaded(true);
      });
  }, []);

  useEffect(() => {
    fetchSettings();
  }, [fetchSettings]);

  useEffect(() => {
    if (user) {
      fetchSettings();
    }
  }, [user, fetchSettings]);

  return (
    <PlatformSettingsContext.Provider value={{ enabledSections, brand, isLoaded, refetch: fetchSettings }}>
      {children}
    </PlatformSettingsContext.Provider>
  );
}

export function usePlatformSettings() {
  return useContext(PlatformSettingsContext);
}

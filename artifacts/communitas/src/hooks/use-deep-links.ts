import { useEffect } from "react";
import { useLocation } from "wouter";
import { isNativePlatform } from "@/lib/capacitor";

function extractPath(urlString: string): string | null {
  try {
    const url = new URL(urlString);
    const path = url.pathname + url.search + url.hash;
    return path || null;
  } catch {
    return null;
  }
}

export function useDeepLinks() {
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (!isNativePlatform) return;

    let cleanup: (() => void) | undefined;

    (async () => {
      const { App } = await import("@capacitor/app");

      const launchUrl = await App.getLaunchUrl();
      if (launchUrl?.url) {
        const path = extractPath(launchUrl.url);
        if (path) setLocation(path);
      }

      const listener = await App.addListener("appUrlOpen", (event) => {
        const path = extractPath(event.url);
        if (path) setLocation(path);
      });

      const backListener = await App.addListener("backButton", () => {
        window.history.back();
      });

      cleanup = () => {
        listener.remove();
        backListener.remove();
      };
    })();

    return () => {
      cleanup?.();
    };
  }, [setLocation]);
}

import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { initializeNativePlugins } from "./lib/native-init";
import { isNativePlatform, getApiBaseUrl } from "./lib/capacitor";
import { setBaseUrl } from "@workspace/api-client-react";
import { installDiagnosticErrorListeners } from "./lib/diagnostics";

(window as unknown as { __appBootStartedAt?: number }).__appBootStartedAt = Date.now();

// Track the last time the app was backgrounded so the diagnostics
// snapshot can show "user pulled the app back to foreground X seconds
// before this report was filed".
(window as unknown as { __appLastBackgroundedAt?: number | null }).__appLastBackgroundedAt = null;
if (isNativePlatform) {
  void (async () => {
    try {
      const { App } = await import("@capacitor/app");
      App.addListener("appStateChange", (state) => {
        if (!state.isActive) {
          (window as unknown as { __appLastBackgroundedAt?: number | null }).__appLastBackgroundedAt = Date.now();
        }
      });
    } catch {
      /* listener best-effort */
    }
  })();
} else if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      (window as unknown as { __appLastBackgroundedAt?: number | null }).__appLastBackgroundedAt = Date.now();
    }
  });
}

// Install BEFORE anything else so the buffer captures errors thrown
// during module evaluation, plugin registration, or the very first render.
// The App Diagnostics screen reads this buffer.
installDiagnosticErrorListeners();

if (isNativePlatform) {
  const base = getApiBaseUrl();
  setBaseUrl(base.replace(/\/+$/, ""));
}

initializeNativePlugins();

createRoot(document.getElementById("root")!).render(<App />);

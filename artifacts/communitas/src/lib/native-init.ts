import { isNativePlatform, isIOS } from "./capacitor";
import { initKeyboardInset } from "./keyboard-inset";

export async function initializeNativePlugins() {
  // Always install the keyboard-inset tracker. On web it just sets --kb-inset
  // to 0px; on native iOS it tracks the live keyboard height and lets every
  // input anchor itself above the keyboard.
  void initKeyboardInset();

  if (!isNativePlatform) return;

  try {
    const { StatusBar, Style } = await import("@capacitor/status-bar");
    // Determine initial status bar style from stored theme preference so
    // it matches before React hydrates. Style.Light = light icons (dark bg);
    // Style.Dark = dark icons (light bg).
    const storedTheme = (() => { try { return localStorage.getItem("lns_theme") || "system"; } catch { return "system"; } })();
    const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const isDark = storedTheme === "dark" || (storedTheme === "system" && systemDark);
    await StatusBar.setStyle({ style: isDark ? Style.Light : Style.Dark });
    // Overlay mode: WebView extends under the status bar so the app's header
    // glass becomes one continuous band with the iOS status icons sitting on
    // top of it (no second tone strip). setBackgroundColor is intentionally
    // omitted — it's irrelevant in overlay mode.
    await StatusBar.setOverlaysWebView({ overlay: true });
  } catch {}

  try {
    const { Keyboard } = await import("@capacitor/keyboard");
    if (isIOS) {
      await Keyboard.setAccessoryBarVisible({ isVisible: true });
      // Disable WebKit's automatic "scroll the focused input into view"
      // behavior. We manage every focused input's position ourselves via
      // --kb-inset (see lib/keyboard-inset.ts). When WebKit scrolls on top
      // of our manual translation, sticky-bottom composers like the chat
      // input get pushed way up into the middle of the screen on focus.
      try { await Keyboard.setScroll({ isDisabled: true }); } catch {}
    }
  } catch {}
}

let splashHidden = false;

export async function hideSplashScreen(opts: { immediate?: boolean } = {}) {
  if (!isNativePlatform || splashHidden) return;
  splashHidden = true;

  if (!opts.immediate) {
    const minVisibleMs = 1500;
    const startedAt = (window as unknown as { __appBootStartedAt?: number }).__appBootStartedAt;
    const elapsed = startedAt ? Date.now() - startedAt : 0;
    const remaining = Math.max(0, minVisibleMs - elapsed);

    if (remaining > 0) {
      await new Promise((resolve) => setTimeout(resolve, remaining));
    }
  }

  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  try {
    const { SplashScreen } = await import("@capacitor/splash-screen");
    // Use a faster fade when handing off to the animated React intro so the
    // native → React transition reads as a single continuous reveal.
    await SplashScreen.hide({ fadeOutDuration: opts.immediate ? 150 : 300 });
  } catch {}
}

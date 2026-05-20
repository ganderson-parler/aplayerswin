// Module-scoped flag tracking whether the AnimatedIntro brand splash has
// already played in this app session. Production behaviour: the splash
// plays exactly once per native app launch.
//
// Test escape hatch: e2e specs (e.g. `e2e/checkout-paywall.spec.ts`) can
// set `window.__SKIP_INTRO__ = true` via `page.addInitScript` BEFORE the
// app boots. When that flag is present we treat the intro as already
// played, so the test never sits through the ~2.6s AnimatedIntro
// animation. The flag is read at module load (and again on every
// `shouldPlayIntro()` call, defensively) so the production code path
// stays a plain boolean check with no runtime overhead.

declare global {
  interface Window {
    __SKIP_INTRO__?: boolean;
  }
}

function introSkippedByTestHook(): boolean {
  return typeof window !== "undefined" && window.__SKIP_INTRO__ === true;
}

let hasIntroPlayed = introSkippedByTestHook();

export function shouldPlayIntro(): boolean {
  if (introSkippedByTestHook()) return false;
  return !hasIntroPlayed;
}

export function markIntroPlayed(): void {
  hasIntroPlayed = true;
}

import { useCallback } from "react";
import { isNativePlatform } from "@/lib/capacitor";

/**
 * Returns an `onFocusCapture` handler for an auth/form container.
 *
 * When an input/textarea inside the container is focused on a touch/native
 * device, scrolls it into the center of the visible viewport ~320ms after
 * focus — long enough for the iOS keyboard show animation to start so the
 * focused field stays above the keyboard + the iOS Passwords accessory bar.
 *
 * Desktop (hover-capable / fine-pointer) devices are intentionally excluded
 * so the auto-scroll doesn't feel intrusive when there's no keyboard overlap.
 *
 * Pairs with the global `keyboard-inset.ts` focusin listener — that one
 * scrolls inside scrollable ancestors when the keyboard is already up; this
 * one handles the initial focus on non-scrolling auth pages where the global
 * helper has nothing to scroll.
 */
export function useKeyboardSafeFocus() {
  return useCallback((e: React.FocusEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const tag = target.tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA") return;
    if (typeof window === "undefined") return;

    const isTouch =
      isNativePlatform ||
      (typeof window.matchMedia === "function" &&
        window.matchMedia("(hover: none) and (pointer: coarse)").matches);
    if (!isTouch) return;

    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Reserve headroom above the focused input for:
    //   - the iOS status bar / notch (~50px)
    //   - the iOS Passwords/AutoFill accessory bar above the keyboard (~50px)
    //   - a little visual breathing room (~20px)
    // Without this, scrollIntoView({block:"start"}) pins the input flush to
    // the top of the layout viewport, where the accessory bar then overlays
    // the bottom ~20% of the field. scrollMarginTop on the target makes
    // scrollIntoView leave the requested gap above it.
    const previousScrollMarginTop = target.style.scrollMarginTop;
    target.style.scrollMarginTop = "120px";

    window.setTimeout(() => {
      try {
        target.scrollIntoView({
          block: "start",
          behavior: reduceMotion ? "auto" : "smooth",
        });
      } catch {
        target.scrollIntoView();
      }
      // Restore prior inline style after the smooth scroll has had time to
      // start, so we don't permanently mutate the element.
      window.setTimeout(() => {
        target.style.scrollMarginTop = previousScrollMarginTop;
      }, 800);
    }, 450);
  }, []);
}

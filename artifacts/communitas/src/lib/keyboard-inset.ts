import { isNativePlatform } from "./capacitor";

/**
 * Single source of truth for the iOS native keyboard height.
 *
 * Subscribes to Capacitor Keyboard show/hide events and writes the live
 * keyboard height to a CSS custom property `--kb-inset` on <html>. Any
 * input/composer in the app can react to it (anchor itself above the
 * keyboard, add scroll padding, etc.) without needing its own listener.
 *
 * Also installs a focusin handler that, on native iOS only, scrolls the
 * focused input into view above the keyboard. This handles inline inputs
 * (post composer, profile fields, payment fields, etc.) that aren't
 * sticky-bottom anchored.
 */

let installed = false;
let currentKbHeight = 0;

export async function initKeyboardInset() {
  if (installed) return;
  installed = true;

  // Always default to 0 so CSS using `var(--kb-inset, 0px)` still works on web.
  document.documentElement.style.setProperty("--kb-inset", "0px");

  if (!isNativePlatform) return;

  try {
    const { Keyboard } = await import("@capacitor/keyboard");
    const root = document.documentElement;

    Keyboard.addListener("keyboardWillShow", (info) => {
      currentKbHeight = info.keyboardHeight;
      root.style.setProperty("--kb-inset", `${info.keyboardHeight}px`);
      root.classList.add("kb-open");
      // Wait one frame so layout reflects the new --kb-inset before scrolling.
      requestAnimationFrame(() => scrollActiveIntoView(info.keyboardHeight));
    });

    Keyboard.addListener("keyboardWillHide", () => {
      currentKbHeight = 0;
      root.style.setProperty("--kb-inset", "0px");
      root.classList.remove("kb-open");
    });

    // While the keyboard is already open, focusing a different input (e.g.
    // tabbing across profile fields) should re-anchor that newly focused
    // input above the keyboard. iOS doesn't fire keyboardWillShow again in
    // this case, so we listen for focusin ourselves.
    document.addEventListener(
      "focusin",
      () => {
        if (currentKbHeight <= 0) return;
        // Slight delay so the new focus + caret position settle.
        requestAnimationFrame(() => scrollActiveIntoView(currentKbHeight));
      },
      true,
    );
  } catch {
    // Plugin not available — leave --kb-inset at 0px.
  }
}

function scrollActiveIntoView(kbHeight: number) {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return;
  const tag = el.tagName;
  const isEditable =
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    el.isContentEditable;
  if (!isEditable) return;

  // If the element is inside a sticky-bottom composer that already rides up
  // with --kb-inset (data-kb-anchored), no scrolling is needed.
  if (el.closest("[data-kb-anchored]")) return;

  const rect = el.getBoundingClientRect();
  const viewportH = window.innerHeight;
  const visibleBottom = viewportH - kbHeight;
  const margin = 16;

  if (rect.bottom <= visibleBottom - margin) return;

  const delta = rect.bottom - (visibleBottom - margin);
  const scroller = findScrollableAncestor(el);
  if (scroller) {
    scroller.scrollBy({ top: delta, behavior: "smooth" });
  } else {
    window.scrollBy({ top: delta, behavior: "smooth" });
  }
}

function findScrollableAncestor(el: HTMLElement): HTMLElement | null {
  let p: HTMLElement | null = el.parentElement;
  while (p) {
    const s = getComputedStyle(p);
    if (
      (s.overflowY === "auto" || s.overflowY === "scroll") &&
      p.scrollHeight > p.clientHeight
    ) {
      return p;
    }
    p = p.parentElement;
  }
  return null;
}

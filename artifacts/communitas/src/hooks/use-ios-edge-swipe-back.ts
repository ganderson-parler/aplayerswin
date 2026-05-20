import { useEffect } from "react";
import { isIOS, isNativePlatform } from "@/lib/capacitor";

const EDGE_ZONE_PX = 24;
const HORIZONTAL_INTENT_PX = 8;
const COMMIT_RATIO = 0.5;
const COMMIT_VELOCITY = 0.5;
const SHADOW_ID = "__ios-edge-swipe-shadow";

// Top-level destinations where "back" has no useful target. /checkout
// is intentionally absent — it's a non-root flow that benefits from
// swipe-back.
const ROOT_PATHS = new Set<string>([
  "/",
  "/app",
  "/admin",
  "/auth",
  "/auth/login",
  "/onboarding",
]);

function stripBase(pathname: string): string {
  const base = (import.meta.env.BASE_URL || "/").replace(/\/$/, "");
  if (base && pathname.startsWith(base)) {
    return pathname.slice(base.length) || "/";
  }
  return pathname || "/";
}

export function useIOSEdgeSwipeBack(targetSelector: string) {
  useEffect(() => {
    if (!isNativePlatform || !isIOS) return;

    const target = document.querySelector<HTMLElement>(targetSelector);
    if (!target) return;

    // Lift the target above the dim overlay so the overlay is only
    // visible in the gap exposed as the content slides to the right.
    const prevPosition = target.style.position;
    const prevZ = target.style.zIndex;
    if (!target.style.position) target.style.position = "relative";
    target.style.zIndex = "2";

    let overlay = document.getElementById(SHADOW_ID) as HTMLDivElement | null;
    let createdOverlay = false;
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = SHADOW_ID;
      overlay.style.cssText = [
        "position:fixed",
        "inset:0",
        "background:#000",
        "opacity:0",
        "pointer-events:none",
        "z-index:1",
        "transition:opacity 180ms ease",
      ].join(";");
      document.body.appendChild(overlay);
      createdOverlay = true;
    }

    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let activeTouchId: number | null = null;
    let dragging = false;
    let viewportWidth = window.innerWidth;

    const isBackable = () => {
      if (window.history.length <= 1) return false;
      const path = stripBase(window.location.pathname.replace(/\/$/, "") || "/");
      return !ROOT_PATHS.has(path);
    };

    const setOverlayOpacity = (value: number) => {
      if (overlay) overlay.style.opacity = String(value);
    };

    const snapBack = () => {
      target.style.transition = "transform 200ms cubic-bezier(0.32, 0.72, 0, 1)";
      target.style.transform = "translate3d(0,0,0)";
      if (overlay) {
        overlay.style.transition = "opacity 200ms ease";
        setOverlayOpacity(0);
      }
      let done = false;
      const cleanup = (e?: TransitionEvent) => {
        if (e && (e.target !== target || e.propertyName !== "transform")) return;
        if (done) return;
        done = true;
        window.clearTimeout(fallback);
        target.removeEventListener("transitionend", cleanup);
        target.style.transform = "";
        target.style.willChange = "";
        target.style.transition = "";
      };
      const fallback = window.setTimeout(() => cleanup(), 320);
      target.addEventListener("transitionend", cleanup);
    };

    const commitBack = (fromOffset: number) => {
      const remaining = Math.max(0, viewportWidth - fromOffset);
      const duration = Math.max(120, Math.min(260, (remaining / viewportWidth) * 240));
      target.style.transition = `transform ${duration}ms cubic-bezier(0.32, 0.72, 0, 1)`;
      target.style.transform = `translate3d(${viewportWidth}px,0,0)`;
      if (overlay) {
        overlay.style.transition = `opacity ${duration}ms ease`;
        setOverlayOpacity(0);
      }
      let done = false;
      const finish = (e?: TransitionEvent) => {
        if (e && (e.target !== target || e.propertyName !== "transform")) return;
        if (done) return;
        done = true;
        window.clearTimeout(fallback);
        target.removeEventListener("transitionend", finish);
        // Snap back instantly; the previous page is about to render.
        target.style.transition = "none";
        target.style.transform = "";
        target.style.willChange = "";
        void target.offsetWidth;
        target.style.transition = "";
        window.history.back();
      };
      const fallback = window.setTimeout(() => finish(), duration + 100);
      target.addEventListener("transitionend", finish);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (activeTouchId !== null) return;
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      if (t.clientX > EDGE_ZONE_PX) return;
      if (!isBackable()) return;
      activeTouchId = t.identifier;
      startX = t.clientX;
      startY = t.clientY;
      startTime = Date.now();
      viewportWidth = window.innerWidth;
      dragging = false;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (activeTouchId === null) return;
      const t = Array.from(e.touches).find((x) => x.identifier === activeTouchId);
      if (!t) return;
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;

      if (!dragging) {
        // Bail if the user is scrolling vertically.
        if (Math.abs(dy) > Math.abs(dx)) {
          activeTouchId = null;
          return;
        }
        if (dx < HORIZONTAL_INTENT_PX) return;
        dragging = true;
        target.style.transition = "none";
        target.style.willChange = "transform";
        if (overlay) overlay.style.transition = "none";
      }

      if (e.cancelable) e.preventDefault();
      const offset = Math.max(0, dx);
      target.style.transform = `translate3d(${offset}px,0,0)`;
      setOverlayOpacity(Math.min(1, offset / viewportWidth) * 0.35);
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (activeTouchId === null) return;
      const wasDragging = dragging;
      const t = Array.from(e.changedTouches).find(
        (x) => x.identifier === activeTouchId,
      );
      activeTouchId = null;
      dragging = false;
      if (!wasDragging || !t) return;

      const dx = Math.max(0, t.clientX - startX);
      const dt = Math.max(1, Date.now() - startTime);
      const velocity = dx / dt;
      const commit = dx > viewportWidth * COMMIT_RATIO || velocity > COMMIT_VELOCITY;
      if (commit) commitBack(dx);
      else snapBack();
    };

    const onTouchCancel = () => {
      if (activeTouchId === null) return;
      const wasDragging = dragging;
      activeTouchId = null;
      dragging = false;
      if (wasDragging) snapBack();
    };

    document.addEventListener("touchstart", onTouchStart, { passive: true });
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    document.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      document.removeEventListener("touchstart", onTouchStart);
      document.removeEventListener("touchmove", onTouchMove);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("touchcancel", onTouchCancel);
      if (createdOverlay && overlay && overlay.parentNode) {
        overlay.parentNode.removeChild(overlay);
      }
      target.style.transform = "";
      target.style.transition = "";
      target.style.willChange = "";
      target.style.position = prevPosition;
      target.style.zIndex = prevZ;
    };
  }, [targetSelector]);
}

import { useState, useRef, useEffect, useCallback } from "react";
import { X, ZoomIn, ZoomOut } from "lucide-react";
import { isNativePlatform, showNativePhoto } from "@/lib/capacitor";

interface ImageLightboxProps {
  src: string;
  alt?: string;
  children: React.ReactNode;
}

export function ImageLightbox({ src, alt = "Image", children }: ImageLightboxProps) {
  const [isOpen, setIsOpen] = useState(false);

  const handleOpen = async () => {
    // On native iOS/Android, prefer the real native photo viewer (Photos-style
    // pinch-zoom, swipe-down to dismiss, share sheet). Fall back to the
    // in-app overlay if the plugin isn't available or fails.
    if (isNativePlatform) {
      const shown = await showNativePhoto(src, alt);
      if (shown) return;
    }
    setIsOpen(true);
  };

  return (
    <>
      <div onClick={handleOpen} className="cursor-zoom-in">
        {children}
      </div>
      {isOpen && (
        <LightboxOverlay src={src} alt={alt} onClose={() => setIsOpen(false)} />
      )}
    </>
  );
}

function LightboxOverlay({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) {
  const [scale, setScale] = useState(1);
  const [translate, setTranslate] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStart = useRef({ x: 0, y: 0 });
  const translateStart = useRef({ x: 0, y: 0 });
  const lastPinchDist = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const MIN_SCALE = 1;
  const MAX_SCALE = 5;

  const resetView = useCallback(() => {
    setScale(1);
    setTranslate({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    setScale((prev) => {
      const next = prev - e.deltaY * 0.002;
      return Math.min(MAX_SCALE, Math.max(MIN_SCALE, next));
    });
  }, []);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (scale <= 1) return;
    setIsDragging(true);
    dragStart.current = { x: e.clientX, y: e.clientY };
    translateStart.current = { ...translate };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }, [scale, translate]);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!isDragging) return;
    setTranslate({
      x: translateStart.current.x + (e.clientX - dragStart.current.x),
      y: translateStart.current.y + (e.clientY - dragStart.current.y),
    });
  }, [isDragging]);

  const handlePointerUp = useCallback(() => {
    setIsDragging(false);
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      if (lastPinchDist.current !== null) {
        const delta = dist - lastPinchDist.current;
        setScale((prev) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, prev + delta * 0.005)));
      }
      lastPinchDist.current = dist;
    }
  }, []);

  const handleTouchEnd = useCallback(() => {
    lastPinchDist.current = null;
  }, []);

  const handleDoubleClick = useCallback(() => {
    if (scale > 1) {
      resetView();
    } else {
      setScale(2.5);
    }
  }, [scale, resetView]);

  const zoomIn = useCallback(() => {
    setScale((prev) => Math.min(MAX_SCALE, prev + 0.5));
  }, []);

  const zoomOut = useCallback(() => {
    setScale((prev) => {
      const next = Math.max(MIN_SCALE, prev - 0.5);
      if (next <= 1) setTranslate({ x: 0, y: 0 });
      return next;
    });
  }, []);

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-[9999] flex items-center justify-center"
      style={{ backgroundColor: "rgba(0,0,0,0.92)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <button
        onClick={onClose}
        className="absolute top-4 right-4 z-10 p-2 rounded-full text-white/80 hover:text-white hover:bg-white/10 transition-colors"
        aria-label="Close"
      >
        <X className="w-6 h-6" />
      </button>

      <div className="absolute bottom-6 left-1/2 -translate-x-1/2 z-10 flex items-center gap-2 rounded-full px-3 py-1.5" style={{ backgroundColor: "rgba(0,0,0,0.6)" }}>
        <button onClick={zoomOut} className="p-1.5 text-white/70 hover:text-white transition-colors" aria-label="Zoom out">
          <ZoomOut className="w-5 h-5" />
        </button>
        <span className="text-white/70 text-sm min-w-[3rem] text-center select-none">
          {Math.round(scale * 100)}%
        </span>
        <button onClick={zoomIn} className="p-1.5 text-white/70 hover:text-white transition-colors" aria-label="Zoom in">
          <ZoomIn className="w-5 h-5" />
        </button>
      </div>

      <div
        className="w-full h-full flex items-center justify-center touch-none select-none"
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onDoubleClick={handleDoubleClick}
      >
        <img
          src={src}
          alt={alt}
          crossOrigin="anonymous"
          referrerPolicy="no-referrer"
          draggable={false}
          className="max-w-[90vw] max-h-[85vh] object-contain transition-transform duration-150"
          style={{
            transform: `scale(${scale}) translate(${translate.x / scale}px, ${translate.y / scale}px)`,
            cursor: scale > 1 ? (isDragging ? "grabbing" : "grab") : "zoom-in",
          }}
        />
      </div>
    </div>
  );
}

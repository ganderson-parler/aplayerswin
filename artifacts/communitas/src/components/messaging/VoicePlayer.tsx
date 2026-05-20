import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { Play, Pause } from "lucide-react";
import { getAuthenticatedMediaUrl } from "@/lib/storage-api";
import { useToast } from "@/hooks/use-toast";
import {
  setVoiceNotePlaybackMetadata,
  isNativeAudioAvailable,
  playNativeVoiceNote,
  pauseNativeVoiceNote,
  resumeNativeVoiceNote,
  seekNativeVoiceNote,
  subscribeNativeVoiceNote,
  subscribeNativeVoiceNoteErrors,
  isActiveNativeVoiceNote,
  resolveAbsoluteMediaUrl,
} from "@/lib/capacitor";

interface VoicePlayerProps {
  url: string;
  durationMs?: number;
  waveform?: number[];
  /** Display name shown on the iOS lock-screen / Control Center while playing. */
  senderName?: string;
}

const SPEEDS = [1, 1.5, 2] as const;

export function VoicePlayer({ url, durationMs, waveform, senderName }: VoicePlayerProps) {
  const useNative = isNativeAudioAvailable();

  // The URL we hand to the native player must be fully-qualified and carry the
  // auth token in the query — AVPlayer lives outside the WebView and shares no
  // origin / cookies with our React app.
  const nativeUrl = useMemo(
    () => (useNative ? resolveAbsoluteMediaUrl(getAuthenticatedMediaUrl(url)) : ""),
    [url, useNative],
  );

  if (useNative) {
    return (
      <NativeVoicePlayer
        url={url}
        nativeUrl={nativeUrl}
        durationMs={durationMs}
        waveform={waveform}
        senderName={senderName}
      />
    );
  }

  return (
    <WebVoicePlayer
      url={url}
      durationMs={durationMs}
      waveform={waveform}
      senderName={senderName}
    />
  );
}

// ---------------------------------------------------------------------------
// Web path — unchanged HTMLAudioElement implementation. iOS gets a real
// AVPlayer via the native branch below.
// ---------------------------------------------------------------------------

function WebVoicePlayer({ url, durationMs, waveform, senderName }: VoicePlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [duration, setDuration] = useState(durationMs ? durationMs / 1000 : 0);
  const [speedIdx, setSpeedIdx] = useState(0);
  // Track touch start so we can detect a tap (small movement) on touchend.
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  // After a touch tap fires toggle, the browser will also synthesize a click;
  // this flag tells the onClick fallback to no-op so we don't double-fire.
  const handledByTouchRef = useRef(false);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.playbackRate = SPEEDS[speedIdx];
  }, [speedIdx]);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const onTime = () => setPos(a.currentTime);
    const onMeta = () => {
      if (Number.isFinite(a.duration)) setDuration(a.duration);
    };
    const onEnd = () => {
      setPlaying(false);
      setPos(0);
    };
    a.addEventListener("timeupdate", onTime);
    a.addEventListener("loadedmetadata", onMeta);
    a.addEventListener("ended", onEnd);
    return () => {
      a.removeEventListener("timeupdate", onTime);
      a.removeEventListener("loadedmetadata", onMeta);
      a.removeEventListener("ended", onEnd);
    };
  }, []);

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (playing) {
      a.pause();
      setPlaying(false);
    } else {
      setVoiceNotePlaybackMetadata({
        title: senderName ? `Voice note from ${senderName}` : "Voice note",
      });
      a.play().then(() => setPlaying(true)).catch(() => {});
    }
  };

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const a = audioRef.current;
    if (!a || !duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    a.currentTime = Math.max(0, Math.min(duration, ratio * duration));
    setPos(a.currentTime);
  };

  const wf = waveform && waveform.length > 0
    ? waveform
    : Array.from({ length: 32 }, () => 0.3 + Math.random() * 0.5);
  const progressRatio = duration > 0 ? pos / duration : 0;

  // Touch-first tap handling. The button lives inside a vertically scrollable
  // chat list; on iOS WebKit, that combination causes the browser to delay or
  // cancel both `click` and `pointerup` while it discriminates between "tap"
  // and "scroll start." We bypass that pipeline entirely by handling
  // `touchstart`/`touchend` directly, with `onClick` retained as the
  // desktop-mouse fallback. The `touch-manipulation` Tailwind utility on the
  // button below also tells iOS that this element wants taps (not pans), so
  // the click-vs-scroll discrimination delay is short-circuited too.
  const handleTouchStart = (e: React.TouchEvent) => {
    e.stopPropagation();
    const t = e.touches[0];
    touchStartRef.current = t ? { x: t.clientX, y: t.clientY } : null;
  };
  const handleTouchEnd = (e: React.TouchEvent) => {
    e.stopPropagation();
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = Math.abs(t.clientX - start.x);
    const dy = Math.abs(t.clientY - start.y);
    if (dx > 10 || dy > 10) return; // moved too much — not a tap
    handledByTouchRef.current = true;
    toggle();
    setTimeout(() => { handledByTouchRef.current = false; }, 350);
  };
  const handleTouchMoveOnButton = (e: React.TouchEvent) => {
    e.stopPropagation();
    // No tap-cancel logic here — handleTouchEnd checks final movement. We
    // only stop propagation so the parent long-press timer doesn't start.
  };
  const stopTouch = (e: React.TouchEvent) => e.stopPropagation();

  return (
    <div
      className="flex items-center gap-2 min-w-[200px] max-w-[280px]"
      onClick={(e) => e.stopPropagation()}
    >
      <audio ref={audioRef} src={getAuthenticatedMediaUrl(url)} preload="metadata" />
      <button
        type="button"
        draggable={false}
        onClick={(e) => {
          e.stopPropagation();
          if (handledByTouchRef.current) return;
          toggle();
        }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMoveOnButton}
        onTouchEnd={handleTouchEnd}
        onDragStart={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
        className="no-ios-drag w-11 h-11 rounded-full bg-white text-primary flex items-center justify-center shrink-0 shadow-md ring-1 ring-black/5 hover:bg-white/90 active:scale-95 transition-transform touch-manipulation"
        aria-label={playing ? "Pause" : "Play"}
      >
        {playing ? <Pause className="w-5 h-5 pointer-events-none" /> : <Play className="w-5 h-5 ml-0.5 fill-current pointer-events-none" />}
      </button>
      <div className="flex-1 min-w-0">
        <div onClick={(e) => { e.stopPropagation(); seek(e); }} className="flex items-end gap-[2px] h-7 cursor-pointer">
          {wf.map((b, i) => {
            const active = i / wf.length <= progressRatio;
            return (
              <span
                key={i}
                className={`w-[3px] rounded-full ${active ? "bg-current" : "bg-current/30"}`}
                style={{ height: `${Math.max(4, b * 26)}px` }}
              />
            );
          })}
        </div>
        <div className="flex items-center justify-between mt-0.5 text-[10px] opacity-70">
          <span>{playing || pos > 0 ? fmt(pos) : fmt(duration)}</span>
        </div>
      </div>
      <button
        type="button"
        draggable={false}
        onClick={(e) => { e.stopPropagation(); setSpeedIdx((i) => (i + 1) % SPEEDS.length); }}
        onTouchStart={stopTouch}
        onDragStart={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
        className="no-ios-drag text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-current/10 hover:bg-current/20 transition-colors shrink-0"
      >
        {SPEEDS[speedIdx]}x
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Native path (iOS) — drives a global AVPlayer through our LNSAudioPlayer
// Capacitor plugin. No <audio> element is rendered; the waveform UI is
// driven entirely by `positionChange` events from the plugin. Drag-to-scrub
// is wired with pointer events for precise touch control.
// ---------------------------------------------------------------------------

interface NativeVoicePlayerProps extends VoicePlayerProps {
  nativeUrl: string;
}

function NativeVoicePlayer({ nativeUrl, durationMs, waveform, senderName }: NativeVoicePlayerProps) {
  // We only use the resolved absolute `nativeUrl` here; the original `url`
  // from props is intentionally not destructured.
  const { toast } = useToast();
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [duration, setDuration] = useState(durationMs ? durationMs / 1000 : 0);
  const [isMine, setIsMine] = useState(false);
  // Touch tap detection state — see WebVoicePlayer for the rationale.
  const tapStartRef = useRef<{ x: number; y: number } | null>(null);
  const handledByTouchRef = useRef(false);

  // Drag-to-scrub state. While the user is dragging, we suppress incoming
  // positionChange updates so the playhead doesn't jitter back to its true
  // value between throttled native seeks.
  const draggingRef = useRef(false);
  const dragRectRef = useRef<DOMRect | null>(null);
  const lastSeekAtRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(null);

  // Subscribe to native events for this URL. The native plugin reflects the
  // exact URL we passed to load(), so identity matches without any URL
  // normalization.
  useEffect(() => {
    if (!nativeUrl) return;
    const unsub = subscribeNativeVoiceNote(nativeUrl, (s) => {
      setIsMine(true);
      if (Number.isFinite(s.duration) && s.duration > 0) setDuration(s.duration);
      if (!draggingRef.current && Number.isFinite(s.position)) setPos(s.position);
      setPlaying(!!s.playing);
    });
    return () => {
      unsub();
    };
  }, [nativeUrl]);

  // Surface native playback failures as a toast — without this, a decode
  // error or stalled load just leaves the play button looking dead. We
  // only show the toast when the failing URL matches *this* bubble so a
  // background error from a different voice note doesn't pop a toast on
  // every player on screen.
  useEffect(() => {
    if (!nativeUrl) return;
    return subscribeNativeVoiceNoteErrors((info) => {
      if (info.url !== nativeUrl) return;
      toast({
        variant: "destructive",
        description: info.message || "Couldn't play voice note",
      });
    });
  }, [nativeUrl, toast]);

  // If the user navigates away from this conversation, we don't tear down the
  // global player — the lock-screen card should keep working. But we do reset
  // *this component's* local visible state so a re-mount is clean.
  useEffect(() => {
    return () => {
      draggingRef.current = false;
      dragRectRef.current = null;
    };
  }, []);

  const toggle = useCallback(async () => {
    if (playing && isActiveNativeVoiceNote(nativeUrl)) {
      await pauseNativeVoiceNote();
      return;
    }
    if (isActiveNativeVoiceNote(nativeUrl)) {
      // Same track, just resume.
      await resumeNativeVoiceNote();
      return;
    }
    // New track — load + play. The toast for failure is fired by the
    // global error subscriber above, so we don't need to also toast
    // here. Just bail silently on the failure path; the local play
    // state stays false because the plugin emits an inactive status
    // alongside the error.
    setVoiceNotePlaybackMetadata({
      title: senderName ? `Voice note from ${senderName}` : "Voice note",
    });
    await playNativeVoiceNote({
      url: nativeUrl,
      title: senderName ? `Voice note from ${senderName}` : "Voice note",
      artist: "Lions Not Sheep",
    });
  }, [playing, nativeUrl, senderName]);

  const computeRatio = (clientX: number): number => {
    const rect = dragRectRef.current;
    if (!rect) return 0;
    const ratio = (clientX - rect.left) / rect.width;
    return Math.max(0, Math.min(1, ratio));
  };

  // Throttle native seeks to ~30Hz; never starve the final position.
  const requestSeek = useCallback((seconds: number) => {
    pendingSeekRef.current = seconds;
    const now = Date.now();
    if (now - lastSeekAtRef.current < 33) return;
    lastSeekAtRef.current = now;
    const target = pendingSeekRef.current;
    pendingSeekRef.current = null;
    void seekNativeVoiceNote(target);
  }, []);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();

    // Prefer the plugin-reported duration; fall back to the prop. The prop
    // is recorded at upload time so it's available even before AVPlayer has
    // had a chance to read the asset header.
    const effDur = duration > 0
      ? duration
      : (durationMs ? durationMs / 1000 : 0);

    if (!effDur) {
      // No duration known yet — we can't scrub. Just toggle play/pause.
      void toggle();
      return;
    }

    // Set drag intent and pointer capture SYNCHRONOUSLY in this handler so
    // pointermove/up events stay routed to us even if the user lifts before
    // an async load finishes.
    const rect = e.currentTarget.getBoundingClientRect();
    dragRectRef.current = rect;
    draggingRef.current = true;

    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetSeconds = ratio * effDur;
    setPos(targetSeconds);

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // setPointerCapture can throw if the pointer was released before this
      // call lands. The drag handlers below will still no-op cleanly.
    }

    if (isActiveNativeVoiceNote(nativeUrl)) {
      requestSeek(targetSeconds);
    } else {
      // Fire-and-forget: load + play starting at the tapped position. The
      // user can keep dragging while this resolves; subsequent pointermoves
      // continue to call seek and the latest position wins.
      void playNativeVoiceNote({
        url: nativeUrl,
        title: senderName ? `Voice note from ${senderName}` : "Voice note",
        artist: "Lions Not Sheep",
        startSeconds: targetSeconds,
      });
    }
  }, [duration, durationMs, nativeUrl, senderName, requestSeek, toggle]);

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || !duration) return;
    e.stopPropagation();
    const ratio = computeRatio(e.clientX);
    const seconds = ratio * duration;
    setPos(seconds);
    requestSeek(seconds);
  }, [duration, requestSeek]);

  const endDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    e.stopPropagation();
    draggingRef.current = false;
    dragRectRef.current = null;
    // Flush any pending seek.
    if (pendingSeekRef.current != null) {
      void seekNativeVoiceNote(pendingSeekRef.current);
      pendingSeekRef.current = null;
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // releasePointerCapture throws if capture was never set — ignore.
    }
  }, []);

  const wf = waveform && waveform.length > 0
    ? waveform
    : Array.from({ length: 32 }, () => 0.3 + Math.random() * 0.5);
  const effectiveDuration = duration > 0 ? duration : (durationMs ? durationMs / 1000 : 0);
  const progressRatio = effectiveDuration > 0 ? Math.min(1, pos / effectiveDuration) : 0;
  const showPosTime = isMine && (playing || pos > 0);

  // Stop touch events from reaching the parent MessageBubble. The parent
  // listens for touchstart to arm a 500ms long-press-for-reactions timer; on
  // iOS WebKit that gesture nesting can intermittently swallow the
  // synthesized click on this small inner button. Stopping touch propagation
  // here lets the tap fire reliably while leaving the long-press gesture
  // intact for the rest of the bubble (text, avatar, etc).
  const stopTouch = (e: React.TouchEvent) => e.stopPropagation();

  // Touch-first tap handling for the play button. We bypass the
  // pointer/click pipeline on touch devices because the chat lives inside a
  // scrollable container, and iOS Safari delays/cancels both `click` and
  // `pointerup` while it discriminates between "tap" and "scroll start."
  // Reading touchstart/touchend directly is the most reliable iOS-native
  // path. The `touch-manipulation` Tailwind utility on the button below
  // also short-circuits the same discrimination delay.
  const handleButtonTouchStart = (e: React.TouchEvent) => {
    e.stopPropagation();
    const t = e.touches[0];
    tapStartRef.current = t ? { x: t.clientX, y: t.clientY } : null;
  };
  const handleButtonTouchEnd = (e: React.TouchEvent) => {
    e.stopPropagation();
    const start = tapStartRef.current;
    tapStartRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = Math.abs(t.clientX - start.x);
    const dy = Math.abs(t.clientY - start.y);
    if (dx > 10 || dy > 10) return; // moved too much — not a tap
    handledByTouchRef.current = true;
    void toggle();
    setTimeout(() => { handledByTouchRef.current = false; }, 350);
  };

  return (
    <div
      className="flex items-center gap-2 min-w-[200px] max-w-[280px]"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        draggable={false}
        onClick={(e) => {
          e.stopPropagation();
          if (handledByTouchRef.current) return;
          void toggle();
        }}
        onTouchStart={handleButtonTouchStart}
        onTouchMove={stopTouch}
        onTouchEnd={handleButtonTouchEnd}
        onDragStart={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
        className="no-ios-drag w-11 h-11 rounded-full bg-white text-primary flex items-center justify-center shrink-0 shadow-md ring-1 ring-black/5 hover:bg-white/90 active:scale-95 transition-transform touch-manipulation"
        aria-label={playing ? "Pause" : "Play"}
      >
        {playing ? <Pause className="w-5 h-5 pointer-events-none" /> : <Play className="w-5 h-5 ml-0.5 fill-current pointer-events-none" />}
      </button>
      <div className="flex-1 min-w-0">
        <div
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onTouchStart={stopTouch}
          onTouchMove={stopTouch}
          onTouchEnd={stopTouch}
          className="flex items-end gap-[2px] h-9 cursor-pointer touch-none select-none"
          style={{ touchAction: "none" }}
        >
          {wf.map((b, i) => {
            const active = i / wf.length <= progressRatio;
            return (
              <span
                key={i}
                className={`w-[3px] rounded-full ${active ? "bg-current" : "bg-current/30"}`}
                style={{ height: `${Math.max(4, b * 26)}px` }}
              />
            );
          })}
        </div>
        <div className="flex items-center justify-between mt-0.5 text-[10px] opacity-70">
          <span>{showPosTime ? fmt(pos) : fmt(effectiveDuration)}</span>
        </div>
      </div>
      {/*
        Speed pill stays web-only per task #178 plan — AVPlayer rate change
        is a small extra method we can add later if requested. Keeping the
        native player minimal until then.
      */}
    </div>
  );
}

function fmt(s: number): string {
  if (!Number.isFinite(s) || s < 0) return "0:00";
  const m = Math.floor(s / 60);
  const sec = String(Math.floor(s % 60)).padStart(2, "0");
  return `${m}:${sec}`;
}

import { useEffect, useRef, useState, useCallback } from "react";
import { Mic, X, Send, Loader2, Square, Play, Pause, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  hasNativeVoiceRecorder,
  recordNativeVoice,
  PermissionDeniedError,
} from "@/lib/capacitor";
import { useToast } from "@/hooks/use-toast";

interface VoiceRecorderProps {
  onCancel: () => void;
  onSend: (blob: Blob, durationMs: number, waveform: number[]) => Promise<void>;
}

const MAX_MS = 60_000;
const TARGET_BARS = 64;

type Phase = "recording" | "preview" | "sending";

interface CapturedClip {
  blob: Blob;
  url: string;
  durationMs: number;
  waveform: number[];
}

function pickMime(): string {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  for (const c of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(c)) return c;
  }
  return "";
}

function downsample(samples: number[], target: number): number[] {
  if (samples.length === 0) return [];
  if (samples.length <= target) {
    return samples.map((s) => Math.round(s * 100) / 100);
  }
  const out: number[] = [];
  const step = samples.length / target;
  for (let i = 0; i < target; i++) {
    const idx = Math.floor(i * step);
    out.push(Math.round(samples[idx] * 100) / 100);
  }
  return out;
}

function fmt(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

// Decode an audio blob into a downsampled waveform suitable for the preview
// bars. Used on native (where the recorder plugin doesn't expose live PCM)
// and as a fallback if a recorder lost its analyser samples.
async function waveformFromBlob(blob: Blob, target: number): Promise<number[]> {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const buf = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(buf.slice(0));
    const channel = decoded.getChannelData(0);
    const bucketSize = Math.max(1, Math.floor(channel.length / target));
    const peaks: number[] = [];
    for (let i = 0; i < target; i++) {
      const start = i * bucketSize;
      const end = Math.min(channel.length, start + bucketSize);
      let max = 0;
      for (let j = start; j < end; j++) {
        const v = Math.abs(channel[j]);
        if (v > max) max = v;
      }
      peaks.push(Math.round(Math.min(1, max) * 100) / 100);
    }
    ctx.close().catch(() => {});
    return peaks;
  } catch {
    return Array.from({ length: target }, () => 0.4);
  }
}

export function VoiceRecorder({ onCancel, onSend }: VoiceRecorderProps) {
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>("recording");
  const [elapsed, setElapsed] = useState(0);
  const [liveBars, setLiveBars] = useState<number[]>([]);
  const [clip, setClip] = useState<CapturedClip | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playbackMs, setPlaybackMs] = useState(0);
  const [recordingReady, setRecordingReady] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const startedAtRef = useRef<number>(0);
  const rafRef = useRef<number>(0);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const collectedBarsRef = useRef<number[]>([]);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const playRafRef = useRef<number>(0);
  const phaseRef = useRef<Phase>("recording");
  const sessionRef = useRef(0);
  const stopRequestedRef = useRef(false);
  // Native recorder plumbing — an AbortController tells recordNativeVoice()
  // to call stopRecording(). The companion `nativeCancelledRef` is flipped
  // to true *before* aborting if the user wants to discard the clip
  // (Cancel button), or left false to keep the clip (Stop button).
  const nativeAbortRef = useRef<AbortController | null>(null);
  const nativeCancelledRef = useRef(false);

  // Keep a ref of the current phase so async callbacks (mr.onstop, autostop)
  // can branch correctly without depending on stale closures.
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // Tear down all live recording resources (mic stream, analyser, raf, ticker).
  // Safe to call multiple times. Does NOT touch the captured clip / preview.
  const teardownRecording = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
    if (tickRef.current) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
    try { sourceRef.current?.disconnect(); } catch { /* noop */ }
    sourceRef.current = null;
    analyserRef.current = null;
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => { try { t.stop(); } catch { /* noop */ } });
    streamRef.current = null;
  }, []);

  // Tear down preview audio + revoke the object URL.
  const teardownPreview = useCallback(() => {
    cancelAnimationFrame(playRafRef.current);
    playRafRef.current = 0;
    const a = audioElRef.current;
    if (a) {
      try { a.pause(); } catch { /* noop */ }
      a.src = "";
      audioElRef.current = null;
    }
  }, []);

  // Begin (or restart) a recording session.
  const startRecording = useCallback(async () => {
    const mySession = ++sessionRef.current;
    chunksRef.current = [];
    collectedBarsRef.current = [];
    setLiveBars([]);
    setElapsed(0);
    stopRequestedRef.current = false;
    setRecordingReady(false);

    // ───────────── Native (Capacitor) path ─────────────
    // Use the in-app native recorder plugin (currently `LNSVoiceRecorderPlugin`,
    // iOS-only — see `hasNativeVoiceRecorder` in lib/capacitor.ts). The
    // plugin gives us the native mic permission prompt, AAC/m4a output,
    // platform audio-session routing (silent-mode, headphone unplug, phone
    // call interruption all behave correctly), AND live audio levels
    // at ~10Hz so we can draw a real waveform instead of a placeholder.
    // Crucially, the plugin restores the playback session on every
    // stop/cancel so no JS-side session reassertion is needed anymore
    // (this used to be the historical workaround behind task #188).
    //
    // Android currently has no native counterpart and so falls through to
    // the WebView MediaRecorder branch below; the level math there is
    // calibrated to the same dBFS curve so the bars look the same.
    if (hasNativeVoiceRecorder) {
      const controller = new AbortController();
      nativeAbortRef.current = controller;
      nativeCancelledRef.current = false;
      startedAtRef.current = Date.now();
      setRecordingReady(true);

      // Drive the elapsed timer + auto-stop. The native plugin also
      // emits msDuration alongside each level event, but we keep this
      // wall-clock ticker so the timer keeps advancing during the very
      // first ~100ms before the first level callback arrives, and so
      // the auto-stop deadline is monotonic (level events can throttle
      // briefly under heavy main-thread load).
      tickRef.current = setInterval(() => {
        if (mySession !== sessionRef.current) return;
        const e = Date.now() - startedAtRef.current;
        setElapsed(e);
        if (e >= MAX_MS) requestStop();
      }, 100);

      try {
        const result = await recordNativeVoice({
          signal: controller.signal,
          isCancelledRef: nativeCancelledRef,
          onLevel: ({ level }) => {
            if (mySession !== sessionRef.current) return;
            if (phaseRef.current !== "recording") return;
            collectedBarsRef.current.push(level);
            setLiveBars((prev) => [...prev.slice(-39), level]);
          },
        });
        if (mySession !== sessionRef.current) return;
        if (tickRef.current) {
          clearInterval(tickRef.current);
          tickRef.current = null;
        }
        if (!result) {
          // null = user cancelled (Cancel button) — already calls onCancel
          // via discardAndCancel; nothing more to do.
          return;
        }
        // Prefer the live PCM samples we collected through onLevel —
        // they match the web AnalyserNode output and feel identical
        // across platforms. Fall back to decoding the captured blob if
        // the native plugin somehow delivered no level events (e.g.
        // very short recording).
        const waveform =
          collectedBarsRef.current.length > 0
            ? downsample(collectedBarsRef.current, TARGET_BARS)
            : await waveformFromBlob(result.blob, TARGET_BARS);
        if (mySession !== sessionRef.current) return;
        const url = URL.createObjectURL(result.blob);
        setClip({ blob: result.blob, url, durationMs: result.durationMs, waveform });
        setPhase("preview");
      } catch (err) {
        if (mySession !== sessionRef.current) return;
        if (tickRef.current) {
          clearInterval(tickRef.current);
          tickRef.current = null;
        }
        if (err instanceof PermissionDeniedError) {
          toast({
            title: "Microphone access needed",
            description: err.message,
            variant: "destructive",
          });
        } else {
          const detail =
            err instanceof Error && err.message
              ? err.message
              : "Please try again.";
          toast({
            title: "Couldn't start recording",
            description: detail,
            variant: "destructive",
          });
        }
        onCancel();
      } finally {
        if (nativeAbortRef.current === controller) nativeAbortRef.current = null;
      }
      return;
    }

    // ───────────── Web (MediaRecorder) path ─────────────
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (mySession !== sessionRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;

      const mr = new MediaRecorder(stream, { mimeType: pickMime() });
      mediaRecorderRef.current = mr;
      mr.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      mr.onstop = () => {
        // Build the clip and move to preview, unless this stop was a cancel.
        if (mySession !== sessionRef.current) return;
        if (stopRequestedRef.current === false) {
          // Stop happened without a request (e.g. unmount) — bail.
          return;
        }
        const durationMs = Date.now() - startedAtRef.current;
        const waveform = downsample(collectedBarsRef.current, TARGET_BARS);
        const blob = new Blob(chunksRef.current, {
          type:
            (chunksRef.current[0] && (chunksRef.current[0] as Blob).type) ||
            mr.mimeType ||
            "audio/webm",
        });
        // Tear down mic / analyser now that we have the captured blob.
        teardownRecording();
        const url = URL.createObjectURL(blob);
        setClip({ blob, url, durationMs, waveform });
        setPhase("preview");
      };
      mr.start();
      startedAtRef.current = Date.now();
      setRecordingReady(true);

      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      sourceRef.current = source;
      const analyser = ctx.createAnalyser();
      // 1024-sample window at typical 48kHz = ~21ms of audio per frame —
      // long enough for a stable RMS but short enough that the 10Hz
      // sampling cadence below still feels responsive.
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser);
      analyserRef.current = analyser;

      // Mirror `LNSVoiceRecorderPlugin.normalizedLevel(fromDecibels:)` so
      // the Android (web fallback) bars rise and fall with the same
      // visual envelope as iOS:
      //   - compute RMS from time-domain PCM samples
      //   - convert to dBFS (20·log10(rms))
      //   - linearly remap [-50dBFS, 0dBFS] → [0, 1]
      // Previously this path averaged getByteFrequencyData (a coarse
      // dB-mapped frequency-bin amplitude) which produced noticeably
      // smaller bars than iOS for the same speech volume.
      const MIN_DB = -50;
      const buf = new Float32Array(analyser.fftSize);
      let lastSampleAt = 0;
      const loop = () => {
        if (mySession !== sessionRef.current) return;
        if (phaseRef.current !== "recording") return;
        const now = Date.now();
        if (now - lastSampleAt > 100) {
          lastSampleAt = now;
          analyser.getFloatTimeDomainData(buf);
          let sumSq = 0;
          for (let i = 0; i < buf.length; i++) sumSq += buf[i] * buf[i];
          const rms = Math.sqrt(sumSq / buf.length);
          let level = 0;
          if (rms > 0) {
            const db = 20 * Math.log10(rms);
            if (Number.isFinite(db) && db > MIN_DB) {
              level = Math.max(0, Math.min(1, (db - MIN_DB) / -MIN_DB));
            }
          }
          collectedBarsRef.current.push(level);
          setLiveBars((prev) => [...prev.slice(-39), level]);
        }
        rafRef.current = requestAnimationFrame(loop);
      };
      rafRef.current = requestAnimationFrame(loop);

      tickRef.current = setInterval(() => {
        if (mySession !== sessionRef.current) return;
        const e = Date.now() - startedAtRef.current;
        setElapsed(e);
        if (e >= MAX_MS) {
          requestStop();
        }
      }, 100);
    } catch {
      // Permission denied / device error — bail out completely.
      teardownRecording();
      onCancel();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onCancel, teardownRecording]);

  // Stop the active recording and move to the preview phase.
  const requestStop = useCallback(() => {
    if (phaseRef.current !== "recording") return;
    // Native: abort with no reason → recordNativeVoice resolves with the clip.
    if (hasNativeVoiceRecorder) {
      const ac = nativeAbortRef.current;
      if (!ac) {
        onCancel();
        return;
      }
      ac.abort();
      return;
    }
    const mr = mediaRecorderRef.current;
    if (!mr) {
      teardownRecording();
      onCancel();
      return;
    }
    stopRequestedRef.current = true;
    try {
      mr.stop();
    } catch {
      // Synthesize the stop path manually if .stop() throws.
      const durationMs = Date.now() - startedAtRef.current;
      const waveform = downsample(collectedBarsRef.current, TARGET_BARS);
      const blob = new Blob(chunksRef.current, { type: "audio/webm" });
      teardownRecording();
      const url = URL.createObjectURL(blob);
      setClip({ blob, url, durationMs, waveform });
      setPhase("preview");
    }
  }, [onCancel, teardownRecording]);

  // Discard everything (recording AND preview) and notify the parent.
  // Increments the session counter so any in-flight async callbacks
  // (mr.onstop, the analyser raf loop, the native onLevel listener)
  // bail on their session check instead of mutating fresh state.
  const discardAndCancel = useCallback(() => {
    sessionRef.current++;
    stopRequestedRef.current = false;
    // Native: flip the cancel ref *before* aborting so recordNativeVoice
    // resolves with null instead of returning the captured clip.
    if (nativeAbortRef.current) {
      nativeCancelledRef.current = true;
      try { nativeAbortRef.current.abort(); } catch { /* noop */ }
      nativeAbortRef.current = null;
    }
    try { mediaRecorderRef.current?.stop(); } catch { /* noop */ }
    mediaRecorderRef.current = null;
    if (tickRef.current) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
    teardownRecording();
    teardownPreview();
    // Drop any partial waveform / chunks so the next session starts
    // clean — startRecording() also resets these, but doing it here
    // means a cancelled session can't briefly flash old bars if the
    // user immediately taps the mic again.
    collectedBarsRef.current = [];
    chunksRef.current = [];
    setLiveBars([]);
    setElapsed(0);
    setRecordingReady(false);
    if (clip) URL.revokeObjectURL(clip.url);
    setClip(null);
    onCancel();
  }, [clip, onCancel, teardownPreview, teardownRecording]);

  // Drop the captured clip and start a fresh recording session.
  const reRecord = useCallback(async () => {
    teardownPreview();
    if (clip) URL.revokeObjectURL(clip.url);
    setClip(null);
    setPlaying(false);
    setPlaybackMs(0);
    setPhase("recording");
    await startRecording();
  }, [clip, startRecording, teardownPreview]);

  // Send the captured clip.
  const sendClip = useCallback(async () => {
    if (!clip) return;
    setPhase("sending");
    teardownPreview();
    try {
      await onSend(clip.blob, clip.durationMs, clip.waveform);
      // Parent tears the recorder down by flipping the recording flag; we
      // also revoke the URL here in case it doesn't.
      URL.revokeObjectURL(clip.url);
    } catch {
      // Bounce back to preview so the user can retry / re-record / cancel.
      setPhase("preview");
    }
  }, [clip, onSend, teardownPreview]);

  // Initial mount: kick off the first recording.
  useEffect(() => {
    startRecording();
    return () => {
      sessionRef.current++;
      // Native: abort any in-flight recordNativeVoice() so the AVAudio
      // session is released and the promise doesn't hang forever.
      if (nativeAbortRef.current) {
        nativeCancelledRef.current = true;
        try { nativeAbortRef.current.abort(); } catch { /* noop */ }
        nativeAbortRef.current = null;
      }
      if (tickRef.current) {
        clearInterval(tickRef.current);
        tickRef.current = null;
      }
      try { mediaRecorderRef.current?.stop(); } catch { /* noop */ }
      mediaRecorderRef.current = null;
      teardownRecording();
      teardownPreview();
      // clip URL is cleaned up by discardAndCancel / sendClip; if neither
      // ran (component unmounts unexpectedly), revoke here defensively.
      if (clip) URL.revokeObjectURL(clip.url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- preview playback ----------
  useEffect(() => {
    if (phase !== "preview" || !clip) return;
    const el = new Audio(clip.url);
    el.preload = "auto";
    audioElRef.current = el;
    el.onended = () => {
      setPlaying(false);
      setPlaybackMs(clip.durationMs);
      cancelAnimationFrame(playRafRef.current);
      playRafRef.current = 0;
    };
    el.onpause = () => {
      setPlaying(false);
      cancelAnimationFrame(playRafRef.current);
      playRafRef.current = 0;
    };
    return () => {
      cancelAnimationFrame(playRafRef.current);
      playRafRef.current = 0;
      try { el.pause(); } catch { /* noop */ }
      el.src = "";
      if (audioElRef.current === el) audioElRef.current = null;
    };
  }, [phase, clip]);

  const togglePlay = useCallback(async () => {
    const el = audioElRef.current;
    if (!el || !clip) return;
    if (playing) {
      el.pause();
      return;
    }
    if (el.ended || el.currentTime >= (el.duration || clip.durationMs / 1000) - 0.05) {
      el.currentTime = 0;
      setPlaybackMs(0);
    }
    try {
      await el.play();
      setPlaying(true);
      const tick = () => {
        if (!audioElRef.current) return;
        const cur = audioElRef.current.currentTime * 1000;
        setPlaybackMs(cur);
        playRafRef.current = requestAnimationFrame(tick);
      };
      playRafRef.current = requestAnimationFrame(tick);
    } catch {
      setPlaying(false);
    }
  }, [clip, playing]);

  // ---------- render ----------
  const previewBars = clip?.waveform ?? [];
  const playFraction =
    clip && clip.durationMs > 0
      ? Math.max(0, Math.min(1, playbackMs / clip.durationMs))
      : 0;

  return (
    <div className="flex items-center gap-2 px-3 py-2 bg-primary/5 border border-primary/20 rounded-xl">
      <button
        type="button"
        onClick={discardAndCancel}
        className="w-8 h-8 rounded-full bg-muted hover:bg-muted/80 flex items-center justify-center text-muted-foreground"
        aria-label="Cancel recording"
      >
        <X className="w-4 h-4" />
      </button>

      {phase === "recording" && (
        <>
          <div className="flex items-center gap-1.5 flex-1 h-10 overflow-hidden">
            <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
            <span className="text-xs font-mono text-foreground/80 w-10">{fmt(elapsed)}</span>
            <div className="flex-1 flex items-center gap-[2px] overflow-hidden">
              {liveBars.slice(-40).map((b, i) => (
                <span
                  key={i}
                  className="w-[3px] bg-primary/70 rounded-full"
                  style={{ height: `${Math.max(3, b * 28)}px` }}
                />
              ))}
            </div>
          </div>
          <Button
            type="button"
            size="icon"
            variant="secondary"
            onClick={requestStop}
            disabled={!recordingReady || elapsed < 500}
            className="h-10 w-10 shrink-0 rounded-full"
            aria-label="Stop recording"
            data-testid="voice-stop"
          >
            <Square className="w-[18px] h-[18px] fill-current" />
          </Button>
        </>
      )}

      {phase === "preview" && clip && (
        <>
          <Button
            type="button"
            size="icon"
            variant="secondary"
            onClick={togglePlay}
            className="h-10 w-10 shrink-0 rounded-full"
            aria-label={playing ? "Pause preview" : "Play preview"}
            data-testid="voice-preview-play"
          >
            {playing ? <Pause className="w-[18px] h-[18px]" /> : <Play className="w-[18px] h-[18px] ml-0.5" />}
          </Button>
          <div className="flex items-center gap-2 flex-1 h-10 overflow-hidden">
            <div className="flex-1 flex items-center gap-[2px] overflow-hidden">
              {previewBars.map((b, i) => {
                const filled = i / Math.max(1, previewBars.length - 1) <= playFraction;
                return (
                  <span
                    key={i}
                    className={`w-[3px] rounded-full ${filled ? "bg-primary" : "bg-primary/30"}`}
                    style={{ height: `${Math.max(3, b * 28)}px` }}
                  />
                );
              })}
            </div>
            <span className="text-xs font-mono text-foreground/80 w-[78px] text-right tabular-nums">
              {fmt(playbackMs)} / {fmt(clip.durationMs)}
            </span>
          </div>
          <button
            type="button"
            onClick={reRecord}
            className="w-8 h-8 rounded-full bg-muted hover:bg-muted/80 flex items-center justify-center text-muted-foreground"
            aria-label="Record again"
            data-testid="voice-rerecord"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <Button
            type="button"
            size="icon"
            onClick={sendClip}
            className="h-10 w-10 shrink-0 rounded-full"
            aria-label="Send voice message"
          >
            <Send className="w-[18px] h-[18px]" />
          </Button>
        </>
      )}

      {phase === "sending" && clip && (
        <>
          <div className="flex items-center gap-2 flex-1 h-10 overflow-hidden">
            <div className="flex-1 flex items-center gap-[2px] overflow-hidden opacity-50">
              {previewBars.map((b, i) => (
                <span
                  key={i}
                  className="w-[3px] bg-primary/40 rounded-full"
                  style={{ height: `${Math.max(3, b * 28)}px` }}
                />
              ))}
            </div>
            <span className="text-xs font-mono text-muted-foreground w-[78px] text-right tabular-nums">
              {fmt(clip.durationMs)}
            </span>
          </div>
          <Button
            type="button"
            size="icon"
            disabled
            className="h-10 w-10 shrink-0 rounded-full"
            aria-label="Sending voice message"
          >
            <Loader2 className="w-[18px] h-[18px] animate-spin" />
          </Button>
        </>
      )}
    </div>
  );
}

export function VoiceMicButton({ onStart, disabled }: { onStart: () => void; disabled?: boolean }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-10 w-10 shrink-0 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/80"
      onClick={onStart}
      disabled={disabled}
      aria-label="Record voice message"
      data-testid="voice-record-trigger"
    >
      <Mic className="w-[18px] h-[18px]" />
    </Button>
  );
}

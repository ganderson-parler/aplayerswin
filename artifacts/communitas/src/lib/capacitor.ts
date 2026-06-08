import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export const isNativePlatform = Capacitor.isNativePlatform();
export const platform = Capacitor.getPlatform();
export const isIOS = platform === "ios";
export const isAndroid = platform === "android";
export const isWeb = platform === "web";

export function getApiBaseUrl(): string {
  if (isNativePlatform) {
    const url = import.meta.env.VITE_API_URL || "https://members.lionsnotsheepden.com";
    return url.endsWith("/") ? url : `${url}/`;
  }
  const base = import.meta.env.BASE_URL || "/";
  const origin = window.location.origin;
  const full = `${origin}${base}`;
  return full.endsWith("/") ? full : `${full}/`;
}

/**
 * Resolve a possibly-relative media URL into a fully-qualified https URL.
 *
 * Native iOS players (AVPlayer via @capgo/capacitor-video-player, the
 * PhotoViewer's SDWebImage downloader) live OUTSIDE the WebView, so a path
 * like `/api/storage/objects/abc?token=…` has no base to resolve against and
 * the player ends up loading nothing (black screen, broken-image icon).
 *
 * On native we prefix with `getApiBaseUrl()`. On web we leave the URL alone
 * — the browser resolves relative URLs against the page origin just fine.
 */
export function resolveAbsoluteMediaUrl(url: string): string {
  if (!url) return url;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) || url.startsWith("data:") || url.startsWith("blob:")) {
    return url;
  }
  // Protocol-relative URL (e.g. `//cdn.example.com/foo.jpg`) — use https on
  // native (the WKWebView page is served over https://localhost so the web
  // browser would resolve it the same way).
  if (url.startsWith("//")) {
    return `https:${url}`;
  }
  if (!isNativePlatform) return url;
  const base = getApiBaseUrl();
  if (url.startsWith("/")) {
    return `${base.replace(/\/$/, "")}${url}`;
  }
  return `${base}${url}`;
}

// Valid lock types accepted by @capacitor/screen-orientation
type OrientationLockType =
  | "landscape" | "landscape-primary" | "landscape-secondary"
  | "portrait"  | "portrait-primary"  | "portrait-secondary"
  | "any" | "natural";

export async function playNativeVideo(url: string): Promise<boolean> {
  if (!isNativePlatform) return false;

  let orientationLocked = false;
  let priorOrientationType: OrientationLockType | undefined;
  let exitHandler: (() => void) | null = null;
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Restore orientation to what it was before playback.
   * Guards against double-invoke with `orientationLocked`.
   * Also clears the safety timer and detaches the exit-event listener.
   */
  const restoreOrientation = async () => {
    if (!orientationLocked) return;
    orientationLocked = false;
    if (safetyTimer !== null) { clearTimeout(safetyTimer); safetyTimer = null; }
    if (exitHandler) {
      document.removeEventListener("jeepCapVideoPlayerExit", exitHandler);
      exitHandler = null;
    }
    try {
      const { ScreenOrientation } = await import("@capacitor/screen-orientation");
      if (priorOrientationType) {
        // Restore to the exact orientation type that was active before playback
        await ScreenOrientation.lock({ orientation: priorOrientationType });
      } else {
        // Unknown prior state — fall back to unlocked (device follows gravity)
        await ScreenOrientation.unlock();
      }
    } catch {
      // non-fatal
    }
  };

  try {
    const absoluteUrl = resolveAbsoluteMediaUrl(url);

    // Lock to portrait before launching — streams are recorded vertically (9:16)
    // so locking portrait fills the iPad screen edge-to-edge instead of showing
    // a small pillarboxed video in a sea of black.
    try {
      const { ScreenOrientation } = await import("@capacitor/screen-orientation");

      // Capture the current orientation so we can restore it exactly on exit
      try {
        const prior = await ScreenOrientation.orientation();
        priorOrientationType = prior.type as OrientationLockType;
      } catch { /* non-fatal — priorOrientationType stays undefined → unlock on restore */ }

      await ScreenOrientation.lock({ orientation: "portrait" });
      orientationLocked = true;

      // Restore path A: capgo player fires jeepCapVideoPlayerExit when user closes it
      exitHandler = () => { void restoreOrientation(); };
      document.addEventListener("jeepCapVideoPlayerExit", exitHandler, { once: true });

      // Restore path B (safety): restore after 10 minutes if the exit event never fires
      // (e.g. player crash, app force-quit, unexpected navigation while player is open)
      safetyTimer = setTimeout(() => {
        void restoreOrientation();
      }, 10 * 60 * 1000);
    } catch {
      // ScreenOrientation unavailable — non-fatal, proceed without orientation lock
    }

    const mod: Record<string, unknown> = await import("@capgo/capacitor-video-player");
    const CapacitorVideoPlayer = (mod.CapacitorVideoPlayer || mod.VideoPlayer || mod.default) as {
      initPlayer: (opts: Record<string, unknown>) => Promise<unknown>;
    };
    await CapacitorVideoPlayer.initPlayer({
      mode: "fullscreen",
      url: absoluteUrl,
      playerId: "lns-native-player",
      componentTag: "app-native-video",
    });
    // Restore path C: initPlayer may block until the player is dismissed (plugin-version
    // dependent). Calling restoreOrientation here is harmless if the exit event already
    // fired (the `orientationLocked` guard prevents a double-restore).
    void restoreOrientation();
    return true;
  } catch (err) {
    console.warn("Native video player failed, falling back:", err);
    // Player never launched — restore orientation and clean up immediately
    void restoreOrientation();
    return false;
  }
}

/**
 * Open a single image in the native iOS / Android photo viewer (real
 * pinch-zoom physics, swipe-down to dismiss, share sheet) via the
 * @capacitor-community/photoviewer plugin.
 *
 * Returns `true` on success, `false` if the plugin isn't available or
 * the call failed — callers should fall back to the in-app overlay.
 */
export async function showNativePhoto(url: string, title?: string): Promise<boolean> {
  if (!isNativePlatform) return false;
  try {
    const absoluteUrl = resolveAbsoluteMediaUrl(url);
    const mod: Record<string, unknown> = await import("@capacitor-community/photoviewer");
    const PhotoViewer = (mod.PhotoViewer || mod.default) as {
      show: (opts: Record<string, unknown>) => Promise<{ result?: boolean; message?: string }>;
    };
    const res = await PhotoViewer.show({
      images: [{ url: absoluteUrl, title: title ?? "" }],
      mode: "one",
      options: {
        share: true,
        title: false,
        spancount: 1,
      },
    });
    return res?.result !== false;
  } catch (err) {
    console.warn("Native photo viewer failed, falling back:", err);
    return false;
  }
}

export interface NativeMediaResult {
  file: File;
  dataUrl?: string;
}

async function base64ToFile(base64: string, fileName: string, mimeType: string): Promise<File> {
  const res = await fetch(`data:${mimeType};base64,${base64}`);
  const blob = await res.blob();
  return new File([blob], fileName, { type: mimeType });
}

function getMimeFromFormat(format: string): string {
  const map: Record<string, string> = {
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    heic: "image/heic",
    heif: "image/heif",
  };
  return map[format.toLowerCase()] || "image/jpeg";
}

function isCancelError(err: unknown): boolean {
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return msg.includes("cancel") || msg.includes("dismissed");
  }
  return false;
}

function isPermissionDenied(err: unknown): boolean {
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return msg.includes("user denied") || msg.includes("permission") || msg.includes("denied") || msg.includes("restricted") || msg.includes("not granted");
  }
  return false;
}

export async function checkCameraPermissions(): Promise<"granted" | "denied" | "prompt"> {
  if (!isNativePlatform) return "granted";
  try {
    const { Camera } = await import("@capacitor/camera");
    const status = await Camera.checkPermissions();
    if (status.camera === "granted" && status.photos === "granted") return "granted";
    if (status.camera === "denied" || status.photos === "denied") return "denied";
    return "prompt";
  } catch {
    return "prompt";
  }
}

export async function requestCameraPermissions(): Promise<boolean> {
  if (!isNativePlatform) return true;
  try {
    const { Camera } = await import("@capacitor/camera");
    const result = await Camera.requestPermissions({ permissions: ["camera", "photos"] });
    return result.camera === "granted" || result.photos === "granted";
  } catch {
    return false;
  }
}

async function cameraResultToFile(photo: {
  base64String?: string;
  webPath?: string;
  format: string;
}): Promise<NativeMediaResult | null> {
  const format = photo.format || "jpeg";
  const mime = getMimeFromFormat(format);
  const timestamp = Date.now();

  if (photo.base64String) {
    const fileName = `photo_${timestamp}.${format}`;
    const file = await base64ToFile(photo.base64String, fileName, mime);
    const dataUrl = `data:${mime};base64,${photo.base64String}`;
    return { file, dataUrl };
  }

  if (photo.webPath) {
    const response = await fetch(photo.webPath);
    const blob = await response.blob();
    const actualMime = blob.type || mime;
    const ext = actualMime.split("/")[1] || format;
    const fileName = `photo_${timestamp}.${ext}`;
    const file = new File([blob], fileName, { type: actualMime });
    return { file };
  }

  return null;
}

export class PermissionDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermissionDeniedError";
  }
}

export async function pickNativePhoto(options?: {
  source?: "camera" | "library" | "prompt";
  allowEditing?: boolean;
}): Promise<NativeMediaResult | null> {
  if (!isNativePlatform) return null;

  try {
    const { Camera, CameraResultType, CameraSource } = await import("@capacitor/camera");

    const sourceMap = {
      camera: CameraSource.Camera,
      library: CameraSource.Photos,
      prompt: CameraSource.Prompt,
    };

    const photo = await Camera.getPhoto({
      resultType: CameraResultType.Base64,
      source: sourceMap[options?.source ?? "prompt"],
      quality: 90,
      width: 1920,
      allowEditing: options?.allowEditing ?? false,
      presentationStyle: "popover",
    });

    return cameraResultToFile(photo);
  } catch (err: unknown) {
    if (isCancelError(err)) return null;
    if (isPermissionDenied(err)) {
      throw new PermissionDeniedError(
        "Camera or photo library access was denied. Please enable permissions in your device Settings to use this feature."
      );
    }
    console.warn("Native photo picker failed:", err);
    throw err;
  }
}

async function uriToFile(uri: string, fallbackName: string, fallbackMime: string): Promise<File> {
  try {
    const { Filesystem } = await import("@capacitor/filesystem");
    const result = await Filesystem.readFile({ path: uri });

    if (typeof result.data === "string") {
      return base64ToFile(result.data, fallbackName, fallbackMime);
    }

    return new File([result.data], fallbackName, { type: fallbackMime });
  } catch {
    const response = await fetch(uri);
    const blob = await response.blob();
    return new File([blob], fallbackName, { type: blob.type || fallbackMime });
  }
}

export async function pickNativeVideo(): Promise<NativeMediaResult | null> {
  if (!isNativePlatform) return null;

  try {
    const { FilePicker } = await import("@capawesome/capacitor-file-picker");

    const result = await FilePicker.pickVideos({ limit: 1 });

    if (!result.files || result.files.length === 0) return null;

    const picked = result.files[0];
    const mime = picked.mimeType || "video/mp4";
    const name = picked.name || `video_${Date.now()}.mp4`;

    if (picked.blob) {
      const file = new File([picked.blob], name, { type: mime });
      return { file };
    }

    if (picked.path) {
      const file = await uriToFile(picked.path, name, mime);
      return { file };
    }

    return null;
  } catch (err: unknown) {
    if (isCancelError(err)) return null;
    if (isPermissionDenied(err)) {
      throw new PermissionDeniedError(
        "Photo library access was denied. Please enable permissions in your device Settings to select videos."
      );
    }
    console.warn("Native video picker failed:", err);
    throw err;
  }
}

export async function requestStreamPermissions(): Promise<{ camera: boolean; microphone: boolean }> {
  if (!isNativePlatform) return { camera: true, microphone: true };

  let camera = false;
  try {
    const { Camera } = await import("@capacitor/camera");
    const status = await Camera.requestPermissions({ permissions: ["camera"] });
    camera = status.camera === "granted";
  } catch {
    camera = false;
  }

  let microphone = false;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    microphone = true;
  } catch {
    microphone = false;
  }

  return { camera, microphone };
}

export async function enableKeepAwake(): Promise<void> {
  if (!isNativePlatform) return;
  try {
    const { KeepAwake } = await import("@capacitor-community/keep-awake");
    await KeepAwake.keepAwake();
  } catch (err) {
    console.warn("Keep awake failed:", err);
  }
}

export async function disableKeepAwake(): Promise<void> {
  if (!isNativePlatform) return;
  try {
    const { KeepAwake } = await import("@capacitor-community/keep-awake");
    await KeepAwake.allowSleep();
  } catch (err) {
    console.warn("Allow sleep failed:", err);
  }
}

export interface NativeVoiceResult {
  blob: Blob;
  durationMs: number;
  mimeType: string;
}

/**
 * Live audio level subscriber. Receives a normalized 0…1 value at ~10Hz
 * for the duration of an active native recording, plus the current
 * msDuration so the caller can drive both the live waveform and the
 * elapsed counter from a single stream of events.
 */
export type NativeVoiceLevelListener = (info: { level: number; msDuration: number }) => void;

interface LNSVoiceRecorderPluginI {
  hasPermission(): Promise<{ value: boolean }>;
  requestPermission(): Promise<{ value: boolean }>;
  startRecording(): Promise<{ value: boolean }>;
  stopRecording(): Promise<{
    value: { recordDataBase64: string; mimeType: string; msDuration: number };
  }>;
  cancelRecording(): Promise<{ value: boolean }>;
  getStatus(): Promise<{ recording: boolean; msDuration: number }>;
  addListener(
    eventName: "level",
    listener: (info: { level: number; msDuration: number }) => void,
  ): Promise<PluginListenerHandle>;
}

// Currently iOS-only — Android falls through to the WebView getUserMedia
// path inside VoiceRecorder.tsx. If/when an Android counterpart of
// `LNSVoiceRecorderPlugin` ships, drop the `isIOS` clause here and the
// recorder UI will start using the native branch automatically (it
// already keys off `hasNativeVoiceRecorder`, not `isIOS`).
const nativeVoiceRecorderPlugin: LNSVoiceRecorderPluginI | null = isNativePlatform && isIOS
  ? registerPlugin<LNSVoiceRecorderPluginI>("LNSVoiceRecorder")
  : null;

/**
 * True when an in-app native voice-recorder plugin is registered for this
 * platform. Use this in the recorder UI instead of `isIOS` so any future
 * Android (or other-platform) implementation lights up automatically.
 */
export const hasNativeVoiceRecorder = nativeVoiceRecorderPlugin !== null;

/**
 * Native iOS voice note recorder. Uses our in-app `LNSVoiceRecorderPlugin`
 * (Swift, AVAudioRecorder) so we own the AVAudioSession lifecycle end-to-end:
 *   - the native iOS mic permission prompt (with our Info.plist copy)
 *   - AAC/m4a output (smaller and higher quality than WebView WebM/Opus)
 *   - `.playAndRecord` while recording, restored to `.playback / .spokenAudio`
 *     on every stop/cancel so the next voice-note tap plays through the
 *     speaker (the historical bug behind task #188 that we're fixing
 *     properly here)
 *   - Live PCM levels at ~10Hz, surfaced via `onLevel` so the recorder UI
 *     draws a real waveform on iOS (matches the web AnalyserNode path).
 *
 * Returns `null` on user cancel, throws `PermissionDeniedError` on deny,
 * resolves to the captured clip on success.
 *
 * Web (and any non-native runtime) returns `null` so callers fall back to
 * the existing MediaRecorder path.
 */
export async function recordNativeVoice(opts?: {
  signal?: AbortSignal;
  /** Read by the caller right before/after aborting. If true when the abort
   * fires, recordNativeVoice resolves with `null` (clip discarded). If
   * false, it stops recording and returns the captured clip. */
  isCancelledRef?: { current: boolean };
  /** Receives normalized 0…1 PCM level samples for the live waveform. */
  onLevel?: NativeVoiceLevelListener;
}): Promise<NativeVoiceResult | null> {
  if (!nativeVoiceRecorderPlugin) return null;
  const recorder = nativeVoiceRecorderPlugin;

  let levelHandle: PluginListenerHandle | null = null;

  try {
    const has = await recorder.hasPermission().catch(() => ({ value: false }));
    if (!has.value) {
      const req = await recorder.requestPermission();
      if (!req.value) {
        throw new PermissionDeniedError(
          "Microphone access was denied. Enable microphone access in Settings to record voice notes."
        );
      }
    }

    if (opts?.onLevel) {
      const onLevel = opts.onLevel;
      levelHandle = await recorder.addListener("level", (info) => {
        try {
          onLevel(info);
        } catch (err) {
          console.warn("Native voice level listener threw:", err);
        }
      });
    }

    const started = await recorder.startRecording();
    if (!started.value) {
      throw new Error("Voice recorder failed to start.");
    }

    // Wait for the caller to abort. The composer's recorder UI calls
    // signal.abort() for both Stop and Cancel; the difference is conveyed
    // through `isCancelledRef.current`, which the caller flips to true
    // before aborting if the user wants to discard the clip.
    //
    // Order matters: register the listener FIRST, then re-check
    // `signal.aborted`, so we can never miss an abort that fires between
    // the check and the registration.
    if (opts?.signal) {
      await new Promise<void>((resolve) => {
        const handler = () => {
          opts.signal!.removeEventListener("abort", handler);
          resolve();
        };
        opts.signal!.addEventListener("abort", handler);
        if (opts.signal!.aborted) {
          opts.signal!.removeEventListener("abort", handler);
          resolve();
        }
      });
    }

    const cancelled = opts?.isCancelledRef?.current === true;

    if (cancelled) {
      try {
        await recorder.cancelRecording();
      } catch (err) {
        console.warn("cancelRecording failed:", err);
      }
      return null;
    }

    const result = await recorder.stopRecording();
    const { recordDataBase64, mimeType, msDuration } = result.value;
    const safeMime = mimeType || "audio/mp4";
    const file = await base64ToFile(recordDataBase64, `voice_${Date.now()}.m4a`, safeMime);
    const blob = new Blob([await file.arrayBuffer()], { type: safeMime });

    return { blob, durationMs: msDuration, mimeType: safeMime };
  } catch (err: unknown) {
    if (err instanceof PermissionDeniedError) throw err;
    if (isCancelError(err)) return null;
    if (isPermissionDenied(err)) {
      throw new PermissionDeniedError(
        "Microphone access was denied. Enable microphone access in Settings to record voice notes."
      );
    }
    if (err instanceof Error && /permission_denied/i.test(err.message)) {
      throw new PermissionDeniedError(
        "Microphone access was denied. Enable microphone access in Settings to record voice notes."
      );
    }
    // Best-effort cleanup so the audio session is restored even if the
    // recorder errored mid-flight.
    try {
      await recorder.cancelRecording();
    } catch {
      /* noop — we're already in an error path */
    }
    console.warn("Native voice recorder failed:", err);
    throw err;
  } finally {
    if (levelHandle) {
      try {
        await levelHandle.remove();
      } catch {
        /* noop */
      }
    }
  }
}

/**
 * Native-aware voice playback hook helper. Returns metadata that the
 * caller wires up to its own `<audio>` element. On iOS, with the
 * `audio` UIBackgroundMode declared in Info.plist, the WebView's
 * `<audio>` tag automatically routes through AVAudioSession — that
 * gives us speaker/earpiece routing, silent-mode honoring, headphone-
 * unplug pause, and lock-screen / control-center playback controls.
 *
 * This helper sets the MediaSession metadata so the lock-screen card
 * shows the right title/artwork. On web/desktop browsers it also
 * lights up the OS media keys.
 */
export function setVoiceNotePlaybackMetadata(meta: {
  title: string;
  artist?: string;
  artwork?: string;
}): void {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
  try {
    const ms = (navigator as Navigator & { mediaSession: MediaSession }).mediaSession;
    ms.metadata = new MediaMetadata({
      title: meta.title,
      artist: meta.artist ?? "Lions Not Sheep",
      artwork: meta.artwork
        ? [{ src: meta.artwork, sizes: "512x512", type: "image/png" }]
        : undefined,
    });
  } catch {
    // MediaSession unavailable — playback still works without lock-screen metadata.
  }
}

// ---------------------------------------------------------------------------
// Native voice-note playback (iOS only — implemented by the in-app
// `LNSAudioPlayerPlugin` Swift class in `ios/App/CapApp-SPM/Sources/CapApp-SPM/`).
//
// One shared AVPlayer drives every voice bubble, so tapping play on a new
// note replaces the current item. The native side handles AVAudioSession
// (earpiece/speaker, silent-mode, headphones, phone-call interrupt) and
// MPNowPlayingInfoCenter / MPRemoteCommandCenter (lock-screen card).
//
// Web/Android fall back to the existing HTMLAudioElement path inside
// `VoicePlayer.tsx` — these helpers no-op on non-native platforms.
// ---------------------------------------------------------------------------

export interface NativeAudioStatus {
  /** The URL passed to load(). Use it as the identity of "the active note". */
  url: string;
  /** Position in seconds. */
  position: number;
  /** Total duration in seconds. NaN/0 until the asset is ready to play. */
  duration: number;
  playing: boolean;
  rate: number;
}

export type NativeAudioEvent = "positionChange" | "trackChange" | "ended" | "error";

interface LNSAudioPlayerPluginI {
  load(opts: { url: string; title?: string; artist?: string; startSeconds?: number }): Promise<NativeAudioStatus>;
  play(): Promise<NativeAudioStatus>;
  pause(): Promise<NativeAudioStatus>;
  seek(opts: { seconds: number }): Promise<NativeAudioStatus>;
  setRate(opts: { rate: number }): Promise<NativeAudioStatus>;
  getStatus(): Promise<NativeAudioStatus>;
  release(): Promise<void>;
  /**
   * Re-assert the global AVAudioSession to `.playback / .spokenAudio`
   * without loading or playing anything. Used by VoiceRecorder after
   * stopRecording() to recover from the `.playAndRecord` category that
   * capacitor-voice-recorder leaves behind, so the next voice-note
   * playback starts in the correct mode.
   */
  assertPlaybackSession(): Promise<void>;
  /** Read-only snapshot of every audio-related state we can see from
   * Swift — surfaced by the in-app App Diagnostics screen so users on
   * TestFlight can copy the full picture back without needing a Mac. */
  getDiagnostics(): Promise<NativeAudioDiagnostics>;
  /** Generate and play a 0.6s 440Hz tone through the EXACT same
   * replaceItem → play path that voice notes use, so silence here
   * vs. silence on a voice note isolates the bug. */
  playDiagnosticTone(): Promise<NativeAudioStatus>;
  addListener(
    eventName: NativeAudioEvent,
    listener: (status: NativeAudioStatus & { message?: string }) => void,
  ): Promise<PluginListenerHandle>;
}

export interface NativeAudioDiagnostics {
  category: string;
  mode: string;
  categoryOptions: number;
  isOtherAudioPlaying: boolean;
  secondaryAudioShouldBeSilencedHint: boolean;
  outputVolume: number;
  outputs: { portType: string; portName: string }[];
  inputs: { portType: string; portName: string }[];
  microphonePermission: "granted" | "denied" | "undetermined" | "unknown";
  lastLaunchConfigure: string;
  /** "TestFlight (sandbox receipt)" / "App Store (production receipt)" /
   * "Development / Simulator (no receipt)". Derived from the receipt
   * URL's last path component. */
  buildChannel?: string;
  /** True when the bundle ships with a sandbox receipt — the
   * unambiguous signal for a TestFlight install. */
  isTestFlight?: boolean;
  /** Round-trip check: did `getStatus()` return without throwing?
   * Surfaces "is the native bridge wired up" as a single boolean. */
  pluginReachable?: boolean;
  playerHasItem: boolean;
  playerCurrentURL: string;
  playerRate: number;
  playerIsPlaying: boolean;
  playerDuration?: number;
  playerPosition?: number;
}

// NOTE: this `const` MUST be declared BEFORE any function that references
// it (getNativeAudioDiagnostics / playNativeDiagnosticTone). `const` has
// no hoisting and a temporal-dead-zone reference would throw a
// ReferenceError if those wrappers were called during module init.
const nativeAudioPlugin: LNSAudioPlayerPluginI | null = isNativePlatform && isIOS
  ? registerPlugin<LNSAudioPlayerPluginI>("LNSAudioPlayer")
  : null;

// ---------------------------------------------------------------------------
// LNSDiagnostics — native iOS diagnostics surface
//
// Surfaces build channel (TestFlight vs App Store), notification
// authorization status, free disk space, thermal state, and a small
// ring buffer of native errors back to the JS App Diagnostics modal.
// All methods resolve to plain JSON and never throw on user input —
// any Swift-side failure becomes a `null` return so the modal can fall
// back to "(unavailable)" instead of crashing the whole snapshot.
// ---------------------------------------------------------------------------

export interface NativeDeviceContext {
  buildChannel: string;
  isTestFlight: boolean;
  bundleId: string;
  displayName: string;
  version: string;
  build: string;
  deviceModelIdentifier: string;
  deviceName: string;
  systemName: string;
  systemVersion: string;
  isSimulator: boolean;
  microphonePermission: "granted" | "denied" | "undetermined" | "unknown";
  notificationAuthorizationStatus:
    | "notDetermined"
    | "denied"
    | "authorized"
    | "provisional"
    | "ephemeral"
    | "unknown";
  notificationAlertStyle: "none" | "banner" | "alert" | "unknown";
  notificationBadgeEnabled: boolean;
  notificationSoundEnabled: boolean;
  notificationLockScreenEnabled: boolean;
  notificationCriticalAlertEnabled: boolean;
  freeDiskMB: number;
  physicalMemoryMB: number;
  processUptimeSeconds: number;
  lowPowerMode: boolean;
  thermalState: "nominal" | "fair" | "serious" | "critical" | "unknown";
  preferredLocalizations: string[];
  preferredLanguages: string[];
}

export interface NativeErrorEntry {
  timestamp: string;
  source: string;
  message: string;
  level: string;
}

export interface NativeRecentErrors {
  entries: NativeErrorEntry[];
  capacity: number;
}

interface LNSDiagnosticsPluginI {
  getDeviceContext(): Promise<NativeDeviceContext>;
  getRecentNativeErrors(): Promise<NativeRecentErrors>;
  clearRecentNativeErrors(): Promise<void>;
}

const nativeDiagnosticsPlugin: LNSDiagnosticsPluginI | null = isNativePlatform && isIOS
  ? registerPlugin<LNSDiagnosticsPluginI>("LNSDiagnostics")
  : null;

/**
 * Returns the native device-context snapshot, or `null` on web /
 * Android / iOS-without-the-plugin (e.g. an old TestFlight build that
 * pre-dates the plugin's registration). The diagnostic modal falls
 * back to its JS-derived heuristics when this returns null.
 */
export async function getNativeDeviceContext(): Promise<NativeDeviceContext | null> {
  if (!nativeDiagnosticsPlugin) return null;
  try {
    return await nativeDiagnosticsPlugin.getDeviceContext();
  } catch (err) {
    console.warn("LNSDiagnostics.getDeviceContext failed:", err);
    return null;
  }
}

/**
 * Returns the native error ring buffer, or `null` if the plugin is
 * unavailable. The caller shows the entries inline in the diagnostic
 * report — ordered oldest-first as the buffer was filled.
 */
export async function getNativeRecentErrors(): Promise<NativeRecentErrors | null> {
  if (!nativeDiagnosticsPlugin) return null;
  try {
    return await nativeDiagnosticsPlugin.getRecentNativeErrors();
  } catch (err) {
    console.warn("LNSDiagnostics.getRecentNativeErrors failed:", err);
    return null;
  }
}

/**
 * Returns the native audio diagnostics snapshot, or `null` on web /
 * Android (the plugin only exists on iOS). Used by the in-app App
 * Diagnostics screen.
 */
export async function getNativeAudioDiagnostics(): Promise<NativeAudioDiagnostics | null> {
  if (!nativeAudioPlugin) return null;
  try {
    const diagnostics = await nativeAudioPlugin.getDiagnostics();
    // Round-trip getStatus() — if it doesn't throw, the native bridge
    // is wired up. Surfaced as a single boolean in the diagnostics so
    // support can immediately tell "did the JS↔Swift bridge connect"
    // without parsing every other field.
    let pluginReachable = false;
    try {
      await nativeAudioPlugin.getStatus();
      pluginReachable = true;
    } catch (probeErr) {
      console.warn("LNSAudioPlayer.getStatus probe failed:", probeErr);
    }
    return { ...diagnostics, pluginReachable };
  } catch (err) {
    console.warn("getNativeAudioDiagnostics failed:", err);
    return null;
  }
}

/**
 * Trigger the diagnostic tone through the same code path as voice
 * notes. ALWAYS resolves (never rejects) with a `{ok, message}`
 * contract so the UI can show a single result toast for success,
 * Swift-reported error, OR timeout. The 6-second timeout protects
 * against the AVPlayer never resolving its readyToPlay state — that
 * itself is a useful diagnostic signal.
 */
export async function playNativeDiagnosticTone(): Promise<{ ok: boolean; message: string }> {
  if (!nativeAudioPlugin) {
    return { ok: false, message: "Native audio plugin not available on this platform." };
  }
  const timeoutMs = 6000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<{ ok: false; message: string }>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, message: `Tone timed out after ${timeoutMs}ms — the AVPlayer never reported ready. This usually means the audio session is in a category that blocks playback.` }),
      timeoutMs,
    );
  });
  const work = nativeAudioPlugin
    .playDiagnosticTone()
    .then(() => ({ ok: true as const, message: "Tone sent to AVPlayer. If silent, the bug is in the audio session, not the URL." }))
    .catch((err: unknown) => ({
      ok: false as const,
      message: `Tone failed: ${err instanceof Error ? err.message : String(err)}`,
    }));
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Per-URL subscriber registry. Each VoicePlayer subscribes with the URL it
 * loaded — events are routed to that subscriber so multiple voice bubbles
 * on screen each get the right state without recomputing in every component.
 */
type Subscriber = (status: NativeAudioStatus) => void;
const audioSubscribers = new Map<string, Set<Subscriber>>();
let activeAudioUrl: string | null = null;

function notifySubscribers(url: string, status: NativeAudioStatus) {
  const set = audioSubscribers.get(url);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(status);
    } catch (err) {
      console.warn("Native audio subscriber threw:", err);
    }
  }
}

function notifyInactive(url: string) {
  notifySubscribers(url, { url, position: 0, duration: 0, playing: false, rate: 0 });
}

/**
 * Global error subscribers — fire whenever the native plugin emits an
 * `error` event for a voice note URL. Components register a handler
 * (typically a toast) so failures stop being silent dead buttons.
 */
type ErrorHandler = (info: { url: string; message: string }) => void;
const audioErrorHandlers = new Set<ErrorHandler>();

export function subscribeNativeVoiceNoteErrors(handler: ErrorHandler): () => void {
  audioErrorHandlers.add(handler);
  return () => {
    audioErrorHandlers.delete(handler);
  };
}

/**
 * Per-URL dedup of error notifications. The JS-side load timeout and
 * the Swift 8s backstop can both fire for the same voice note (the JS
 * timeout doesn't cancel the native load). Without dedup the user
 * would see two toasts for one failure. We swallow any error for a
 * URL within this window of the previous one.
 */
const ERROR_DEDUP_WINDOW_MS = 10_000;
const recentAudioErrors = new Map<string, number>();

function notifyAudioError(url: string, message: string) {
  const now = Date.now();
  const last = recentAudioErrors.get(url);
  if (last !== undefined && now - last < ERROR_DEDUP_WINDOW_MS) {
    return;
  }
  recentAudioErrors.set(url, now);
  // Cap the map so a chatty session can't grow it without bound.
  if (recentAudioErrors.size > 64) {
    const oldest = [...recentAudioErrors.entries()].sort((a, b) => a[1] - b[1])[0];
    if (oldest) recentAudioErrors.delete(oldest[0]);
  }
  for (const fn of audioErrorHandlers) {
    try {
      fn({ url, message });
    } catch (err) {
      console.warn("Native audio error handler threw:", err);
    }
  }
}

if (nativeAudioPlugin) {
  nativeAudioPlugin.addListener("positionChange", (s) => {
    if (s.url) {
      activeAudioUrl = s.url;
      notifySubscribers(s.url, s);
    }
  });
  nativeAudioPlugin.addListener("trackChange", (s) => {
    if (activeAudioUrl && activeAudioUrl !== s.url) {
      notifyInactive(activeAudioUrl);
    }
    activeAudioUrl = s.url;
    if (s.url) notifySubscribers(s.url, s);
  });
  nativeAudioPlugin.addListener("ended", (s) => {
    if (s.url) {
      // Reset the visible playhead — the native side already seeked to 0.
      notifySubscribers(s.url, { ...s, position: 0, playing: false });
    }
  });
  nativeAudioPlugin.addListener("error", (s) => {
    if (s.url) {
      console.warn("Native audio error:", s.message);
      notifyInactive(s.url);
      notifyAudioError(s.url, s.message || "Couldn't play voice note");
    }
  });
}

export function isNativeAudioAvailable(): boolean {
  return nativeAudioPlugin !== null;
}

/**
 * Load + start playback. Replaces any previously playing voice note.
 * Returns `{ ok: true }` on success or `{ ok: false, message }` if the
 * native player failed to load or start the asset — callers surface
 * `message` as a toast so the member sees what went wrong instead of
 * staring at a dead button.
 *
 * Note: as of the iOS load() rewrite, the underlying `load` promise
 * waits for the AVPlayerItem to actually reach `.readyToPlay` or
 * `.failed` before resolving, so a failure here means the asset
 * really cannot be decoded (most common cause: WebM/Opus voice notes
 * that haven't yet been server-transcoded to AAC).
 */
export type NativeAudioPlayResult = { ok: true } | { ok: false; message: string };

/**
 * Wall-clock timeout enforced JS-side around the native `load()` call.
 * The Swift plugin has its own 8s backstop, but we race a tighter 3s
 * deadline here so the user sees a toast quickly when something is
 * wrong (auth, network, transcoding) instead of staring at a button
 * that took eight seconds to admit defeat. This timeout lives in the
 * JS bundle so it ships without a TestFlight rebuild.
 */
const NATIVE_LOAD_TIMEOUT_MS = 3000;

class NativeLoadTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NativeLoadTimeoutError";
  }
}

export async function playNativeVoiceNote(opts: {
  url: string;
  title?: string;
  artist?: string;
  startSeconds?: number;
}): Promise<NativeAudioPlayResult> {
  if (!nativeAudioPlugin) return { ok: false, message: "Native audio not available" };
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new NativeLoadTimeoutError("Voice note took too long to start")),
        NATIVE_LOAD_TIMEOUT_MS,
      );
    });
    await Promise.race([nativeAudioPlugin.load(opts), timeout]);
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    await nativeAudioPlugin.play();
    return { ok: true };
  } catch (err) {
    const message =
      (err as { message?: string } | null)?.message ||
      (typeof err === "string" ? err : "Couldn't play voice note");
    console.warn("playNativeVoiceNote failed:", err);
    // JS-side timeout: the native side hasn't fired (and may never
    // fire) an `error` event, so we have to toast ourselves or the
    // button looks dead. For real native errors, the plugin's own
    // `error` event already drives the toast and we skip it here to
    // avoid double-toasting. User-initiated cancellations (tapping
    // a different note mid-load) reach this catch too and should
    // stay silent.
    if (err instanceof NativeLoadTimeoutError) {
      notifyAudioError(opts.url, message);
    }
    return { ok: false, message };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Re-assert that the global iOS audio session is in `.playback` mode.
 * Historically the VoiceRecorder called this after stopRecording()
 * because the (now removed) `capacitor-voice-recorder` plugin left
 * the session in `.playAndRecord`. Our in-app `LNSVoiceRecorderPlugin`
 * restores `.playback / .spokenAudio` itself, so this is no longer
 * called from the recorder UI — but we keep it exported as a generic
 * recovery hook for any other code that needs to nudge the session
 * back to playback (e.g. after a livestream session ends). No-op on
 * web/Android.
 */
export async function assertVoicePlaybackSession(): Promise<void> {
  if (!nativeAudioPlugin) return;
  try {
    await nativeAudioPlugin.assertPlaybackSession();
  } catch (err) {
    console.warn("assertVoicePlaybackSession failed:", err);
  }
}

export async function pauseNativeVoiceNote(): Promise<void> {
  if (!nativeAudioPlugin) return;
  try {
    await nativeAudioPlugin.pause();
  } catch (err) {
    console.warn("pauseNativeVoiceNote failed:", err);
  }
}

export async function resumeNativeVoiceNote(): Promise<void> {
  if (!nativeAudioPlugin) return;
  try {
    await nativeAudioPlugin.play();
  } catch (err) {
    console.warn("resumeNativeVoiceNote failed:", err);
  }
}

export async function seekNativeVoiceNote(seconds: number): Promise<void> {
  if (!nativeAudioPlugin) return;
  try {
    await nativeAudioPlugin.seek({ seconds });
  } catch (err) {
    console.warn("seekNativeVoiceNote failed:", err);
  }
}

export async function setNativeVoiceNoteRate(rate: number): Promise<void> {
  if (!nativeAudioPlugin) return;
  try {
    await nativeAudioPlugin.setRate({ rate });
  } catch (err) {
    console.warn("setNativeVoiceNoteRate failed:", err);
  }
}

export async function getNativeVoiceNoteStatus(): Promise<NativeAudioStatus | null> {
  if (!nativeAudioPlugin) return null;
  try {
    return await nativeAudioPlugin.getStatus();
  } catch {
    return null;
  }
}

/**
 * Subscribe to position/play-state changes for a specific voice-note URL.
 * Returns an unsubscribe function. Safe to call when the native plugin is
 * unavailable — the unsubscribe is a no-op in that case.
 */
export function subscribeNativeVoiceNote(url: string, fn: Subscriber): () => void {
  if (!nativeAudioPlugin) return () => {};
  let set = audioSubscribers.get(url);
  if (!set) {
    set = new Set();
    audioSubscribers.set(url, set);
  }
  set.add(fn);
  return () => {
    const s = audioSubscribers.get(url);
    if (!s) return;
    s.delete(fn);
    if (s.size === 0) audioSubscribers.delete(url);
  };
}

/** True if the given URL is the one currently loaded in the native player. */
export function isActiveNativeVoiceNote(url: string): boolean {
  return activeAudioUrl === url;
}

export function recordNativeVideo(): Promise<NativeMediaResult | null> {
  if (!isNativePlatform) return Promise.resolve(null);

  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "video/*";
    input.capture = "environment";
    input.style.display = "none";
    document.body.appendChild(input);

    const cleanup = () => {
      if (document.body.contains(input)) document.body.removeChild(input);
    };

    input.addEventListener("change", async () => {
      const raw = input.files?.[0] || null;
      cleanup();
      if (!raw) {
        resolve(null);
        return;
      }
      try {
        const name = raw.name || `recording_${Date.now()}.mp4`;
        const mime = raw.type || "video/mp4";
        const file = new File([raw], name, { type: mime });
        resolve({ file });
      } catch (err) {
        reject(err);
      }
    });

    input.addEventListener("cancel", () => {
      cleanup();
      resolve(null);
    });

    setTimeout(() => {
      if (document.body.contains(input) && !input.files?.length) {
        cleanup();
        resolve(null);
      }
    }, 300000);

    input.click();
  });
}

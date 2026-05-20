import { useEffect, useState, useCallback, useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import {
  isIOS,
  isNativePlatform,
  platform,
  getApiBaseUrl,
  getNativeAudioDiagnostics,
  getNativeDeviceContext,
  getNativeRecentErrors,
  playNativeDiagnosticTone,
  assertVoicePlaybackSession,
  type NativeAudioDiagnostics,
  type NativeDeviceContext,
  type NativeErrorEntry,
} from "@/lib/capacitor";
import { useAuth } from "@/hooks/use-auth";
import { getRecentDiagnosticErrors, type DiagnosticErrorEntry } from "@/lib/diagnostics";
import { getStreamingDiagnostics, probeHmsReachability } from "@/lib/streaming-diagnostics";
import { getWebSocketDiagnostics } from "@/contexts/WebSocketContext";
import { getPushDiagnostics } from "@/hooks/use-push-notifications";
import { getSupportSessionId } from "@workspace/api-client-react";
import { Loader2, Copy, RefreshCw, Volume2, RotateCw, FileJson, ShieldCheck } from "lucide-react";

// ---------------------------------------------------------------------------
// Section-by-section snapshot type
//
// Every top-level field is independently optional / loadable so a single
// failing section never blanks the whole report. Each loader catches its
// own errors and writes a `loadError` field that the renderer surfaces
// inline as "(unavailable: <reason>)" — that's much more useful than
// "Loading…" forever or a missing card.
// ---------------------------------------------------------------------------

interface DeviceInfo {
  platform: string;
  model: string;
  operatingSystem: string;
  osVersion: string;
  manufacturer: string;
  webViewVersion: string;
  isVirtual: boolean;
}

interface AppInfo {
  name: string;
  id: string;
  build: string;
  version: string;
}

interface PermissionStatus {
  microphone: string;
  camera: string;
  notifications: string;
  biometric: string;
}

interface AccountInfo {
  signedIn: boolean;
  userId?: string;
  email?: string;
  primaryRole?: string;
  roles: string[];
}

interface NetworkInfo {
  online: boolean;
  effectiveType?: string;
  apiBaseUrl: string;
  pingMs?: number;
  pingError?: string;
}

interface ContextInfo {
  href: string;
  pathname: string;
  baseUrl: string;
  documentVisibility?: string;
  pageLoadAt: string;
  appUptimeSeconds: number;
  bootStartedAt?: string;
  timeSinceBootMs?: number;
  timeSinceBootSeconds?: number;
  lastBackgroundedAt?: string | null;
}

interface StorageInfo {
  localStorageWorking: boolean;
  localStorageError?: string;
  authTokenPresent: boolean;
  hasIntroPlayed?: boolean;
  estQuotaMB?: number;
  estUsageMB?: number;
  biometricEnabled?: boolean;
  biometricOptedOut?: boolean;
  biometricAvailableCached?: boolean;
  lastBiometricEvent?: {
    ts: string;
    action: string;
    code?: string;
    message?: string;
  } | null;
}

interface StreamingInfo {
  enabled: boolean;
  reason: string;
  lastRoomCode: string | null;
  lastJoinedAt: string | null;
  pluginReachable?: boolean;
  pluginReachError?: string;
}

interface SupportSessionInfo {
  sessionId: string;
}

interface DiagnosticsSnapshot {
  schemaVersion: 2;
  capturedAt: string;
  app?: AppInfo;
  device?: DeviceInfo;
  nativeContext?: NativeDeviceContext | null;
  buildChannel: string;
  commitSha: string;
  testFlight: boolean;
  locale: string;
  timeZone: string;
  network: NetworkInfo;
  context: ContextInfo;
  storage: StorageInfo;
  account: AccountInfo;
  permissions: PermissionStatus;
  audio?: NativeAudioDiagnostics | null;
  audioError?: string;
  realtime: ReturnType<typeof getWebSocketDiagnostics>;
  push: ReturnType<typeof getPushDiagnostics>;
  streaming: StreamingInfo;
  nativeErrors?: NativeErrorEntry[];
  errors: DiagnosticErrorEntry[];
  supportSession: SupportSessionInfo;
}

// Module-level page-load timestamp — captured once per HTML document
// load so the snapshot can show "page has been open for X minutes".
const PAGE_LOAD_AT = Date.now();

// ---------------------------------------------------------------------------
// Section loaders
//
// Each loader is fully independent. None of them throw — failures are
// captured in the returned object so the renderer can surface them.
// ---------------------------------------------------------------------------

async function loadAppInfo(): Promise<AppInfo | undefined> {
  if (!isNativePlatform) return undefined;
  try {
    const { App } = await import("@capacitor/app");
    const info = await App.getInfo();
    return { name: info.name, id: info.id, build: info.build, version: info.version };
  } catch {
    return undefined;
  }
}

async function loadDeviceInfo(): Promise<DeviceInfo | undefined> {
  try {
    const { Device } = await import("@capacitor/device");
    const info = await Device.getInfo();
    return {
      platform: info.platform,
      model: info.model,
      operatingSystem: info.operatingSystem,
      osVersion: info.osVersion,
      manufacturer: info.manufacturer,
      webViewVersion: info.webViewVersion,
      isVirtual: info.isVirtual,
    };
  } catch {
    return undefined;
  }
}

async function loadNetworkInfo(): Promise<NetworkInfo> {
  const apiBaseUrl = getApiBaseUrl();
  const online = typeof navigator !== "undefined" ? navigator.onLine : true;
  const conn = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection;
  const result: NetworkInfo = { online, effectiveType: conn?.effectiveType, apiBaseUrl };
  try {
    const start = performance.now();
    const res = await fetch(`${apiBaseUrl.replace(/\/$/, "")}/api/healthz`, {
      method: "GET",
      cache: "no-store",
    });
    result.pingMs = Math.round(performance.now() - start);
    if (!res.ok) {
      result.pingError = `HTTP ${res.status}`;
    }
  } catch (err) {
    result.pingError = err instanceof Error ? err.message : String(err);
  }
  return result;
}

async function loadBiometricAvailability(): Promise<string> {
  if (!isNativePlatform) return "n/a (web)";
  try {
    const { NativeBiometric } = await import("@capgo/capacitor-native-biometric");
    const result = await NativeBiometric.isAvailable();
    if (!result.isAvailable) return "unavailable";
    const kind =
      result.biometryType === 1
        ? "Touch ID"
        : result.biometryType === 2
          ? "Face ID"
          : result.biometryType === 3
            ? "Fingerprint"
            : result.biometryType === 4
              ? "Face Authentication"
              : result.biometryType === 5
                ? "Iris Authentication"
                : `type ${result.biometryType}`;
    return `available (${kind})`;
  } catch {
    return "unknown";
  }
}

async function loadPermissions(nativeMicFallback?: string): Promise<PermissionStatus> {
  let microphone = "unknown";
  let camera = "unknown";
  let notifications = "unknown";

  if (isNativePlatform) {
    if (nativeMicFallback) microphone = nativeMicFallback;
    try {
      const { Camera } = await import("@capacitor/camera");
      const status = await Camera.checkPermissions();
      camera = status.camera ?? "unknown";
    } catch {
      /* ignore */
    }
    try {
      const { PushNotifications } = await import("@capacitor/push-notifications");
      const status = await PushNotifications.checkPermissions();
      notifications = status.receive ?? "unknown";
    } catch {
      /* ignore */
    }
  } else if (typeof navigator !== "undefined" && "permissions" in navigator) {
    try {
      const mic = await navigator.permissions.query({ name: "microphone" as PermissionName });
      microphone = mic.state;
    } catch {
      /* ignore */
    }
    try {
      const cam = await navigator.permissions.query({ name: "camera" as PermissionName });
      camera = cam.state;
    } catch {
      /* ignore */
    }
    if (typeof Notification !== "undefined") {
      notifications = Notification.permission;
    }
  }

  const biometric = await loadBiometricAvailability();
  return { microphone, camera, notifications, biometric };
}

function loadContextInfo(): ContextInfo {
  const w = (typeof window !== "undefined" ? window : ({} as Window)) as Window & {
    __appBootStartedAt?: number;
    __appLastBackgroundedAt?: number | null;
  };
  const bootMs = w.__appBootStartedAt;
  const lastBgMs = w.__appLastBackgroundedAt;
  const now = Date.now();
  // Prefer the boot timestamp set in main.tsx (captures the very first
  // tick of app startup) and fall back to PAGE_LOAD_AT if the modal
  // module loaded before main.tsx for some reason.
  const baseMs = typeof bootMs === "number" ? bootMs : PAGE_LOAD_AT;
  const sinceBootMs = now - baseMs;
  return {
    href: w.location?.href ?? "(no window)",
    pathname: w.location?.pathname ?? "(no window)",
    baseUrl: import.meta.env.BASE_URL,
    documentVisibility: w.document?.visibilityState,
    pageLoadAt: new Date(PAGE_LOAD_AT).toISOString(),
    appUptimeSeconds: Math.round(sinceBootMs / 1000),
    bootStartedAt: typeof bootMs === "number" ? new Date(bootMs).toISOString() : undefined,
    timeSinceBootMs: sinceBootMs,
    timeSinceBootSeconds: Math.round(sinceBootMs / 1000),
    lastBackgroundedAt: typeof lastBgMs === "number" ? new Date(lastBgMs).toISOString() : null,
  };
}

const AUTH_TOKEN_KEY = "lns_auth_token";
const INTRO_KEY = "lns_intro_played_v1";
const BIOMETRIC_ENABLED_KEY = "lns_biometric_enabled";
const BIOMETRIC_OPTED_OUT_KEY = "lns_biometric_opted_out";
const BIOMETRIC_AVAILABLE_KEY = "lns_biometric_available";
const BIOMETRIC_LAST_EVENT_KEY = "lns_biometric_last_event";

async function loadStorageInfo(): Promise<StorageInfo> {
  const out: StorageInfo = { localStorageWorking: false, authTokenPresent: false };
  try {
    const probeKey = "__lns_storage_probe__";
    localStorage.setItem(probeKey, "ok");
    const round = localStorage.getItem(probeKey);
    localStorage.removeItem(probeKey);
    out.localStorageWorking = round === "ok";
    out.authTokenPresent = !!localStorage.getItem(AUTH_TOKEN_KEY);
    out.hasIntroPlayed = localStorage.getItem(INTRO_KEY) === "1";
    out.biometricEnabled = localStorage.getItem(BIOMETRIC_ENABLED_KEY) === "true";
    out.biometricOptedOut = localStorage.getItem(BIOMETRIC_OPTED_OUT_KEY) === "true";
    out.biometricAvailableCached = localStorage.getItem(BIOMETRIC_AVAILABLE_KEY) === "true";
    const rawEvt = localStorage.getItem(BIOMETRIC_LAST_EVENT_KEY);
    if (rawEvt) {
      try {
        out.lastBiometricEvent = JSON.parse(rawEvt);
      } catch {
        out.lastBiometricEvent = null;
      }
    } else {
      out.lastBiometricEvent = null;
    }
  } catch (err) {
    out.localStorageError = err instanceof Error ? err.message : String(err);
  }
  try {
    if (typeof navigator !== "undefined" && "storage" in navigator && "estimate" in navigator.storage) {
      const est = await navigator.storage.estimate();
      if (typeof est.quota === "number") out.estQuotaMB = Math.round(est.quota / (1024 * 1024));
      if (typeof est.usage === "number") out.estUsageMB = Math.round(est.usage / (1024 * 1024));
    }
  } catch {
    /* navigator.storage.estimate is best-effort */
  }
  return out;
}

async function loadStreamingInfo(): Promise<StreamingInfo> {
  const hmsEnabled = !!import.meta.env.VITE_HMS_TEMPLATE_ID;
  const { lastRoomCode, lastJoinedAt } = getStreamingDiagnostics();
  const probe = await probeHmsReachability();
  return {
    enabled: hmsEnabled,
    reason: hmsEnabled ? "VITE_HMS_TEMPLATE_ID is set" : "VITE_HMS_TEMPLATE_ID not configured",
    lastRoomCode,
    lastJoinedAt: lastJoinedAt ? new Date(lastJoinedAt).toISOString() : null,
    pluginReachable: probe.ok,
    pluginReachError: probe.error,
  };
}

// ---------------------------------------------------------------------------
// Plain-English helpers (audio category / mode)
// ---------------------------------------------------------------------------

function plainEnglishCategory(raw: string): string {
  const map: Record<string, string> = {
    AVAudioSessionCategoryPlayback: "Media playback (correct for voice notes)",
    AVAudioSessionCategoryPlayAndRecord: "Recording + playback (correct only while recording)",
    AVAudioSessionCategoryAmbient: "Ambient — silenced by mute switch (WRONG for voice notes)",
    AVAudioSessionCategorySoloAmbient: "Solo ambient — silenced by mute switch (WRONG for voice notes)",
    AVAudioSessionCategoryRecord: "Recording only (no playback)",
    AVAudioSessionCategoryMultiRoute: "Multi-route",
  };
  return map[raw] || raw;
}

function plainEnglishMode(raw: string): string {
  const map: Record<string, string> = {
    AVAudioSessionModeSpokenAudio: "Spoken audio (correct)",
    AVAudioSessionModeDefault: "Default",
    AVAudioSessionModeVoiceChat: "Voice chat",
    AVAudioSessionModeVideoChat: "Video chat",
    AVAudioSessionModeMeasurement: "Measurement",
  };
  return map[raw] || raw;
}

function detectBuildChannel(app: AppInfo | undefined, native: NativeDeviceContext | null | undefined): string {
  if (native?.buildChannel) return native.buildChannel;
  if (!isNativePlatform) return "web";
  if (!app) return "native (unknown)";
  return "native (see bundle ID + build number)";
}

function readCommitSha(): string {
  const sha = (import.meta.env.VITE_COMMIT_SHA as string | undefined) ?? "";
  if (!sha) return "(dev / not set)";
  return sha.slice(0, 12);
}

// ---------------------------------------------------------------------------
// PII redaction
//
// Strips identifying fields from a snapshot copy. Used for the "Copy as
// JSON" / "Copy text" output when the Redact toggle is on. The
// redaction is intentionally aggressive — anything that could
// re-identify the user (email, full URLs with member IDs in the path,
// the support session ID itself) gets replaced with placeholders.
// ---------------------------------------------------------------------------

// Free-text scrubbers — applied recursively to every string in the
// cloned snapshot so that user-supplied notes, error messages, stack
// traces, URLs, and any unexpected payloads are also cleaned.
const PII_PATTERNS: Array<{ re: RegExp; replacement: string }> = [
  // Emails
  { re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, replacement: "<email>" },
  // JWT-style tokens (header.payload.signature, base64url)
  { re: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g, replacement: "<jwt>" },
  // Bearer tokens
  { re: /\bBearer\s+[A-Za-z0-9._\-]+/gi, replacement: "Bearer <token>" },
  // Common token/key/secret query params (?access_token=…&api_key=…)
  { re: /([?&](?:access_token|token|api[_-]?key|key|secret|password|pwd|auth)=)[^&\s"']+/gi, replacement: "$1<redacted>" },
  // IPv4
  { re: /\b(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}\b/g, replacement: "<ipv4>" },
  // IPv6 (loose: 2+ hex groups separated by colons, 4 chars max each)
  { re: /\b(?:[A-Fa-f0-9]{1,4}:){2,7}[A-Fa-f0-9]{1,4}\b/g, replacement: "<ipv6>" },
];

function scrubString(value: string): string {
  let out = value;
  for (const { re, replacement } of PII_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out;
}

function scrubDeep(value: unknown): unknown {
  if (typeof value === "string") return scrubString(value);
  if (Array.isArray(value)) return value.map(scrubDeep);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubDeep(v);
    }
    return out;
  }
  return value;
}

function redactSnapshot(snap: DiagnosticsSnapshot): DiagnosticsSnapshot {
  // First pass: structured field-level redaction for known identifying
  // fields. Second pass: walk the entire payload and scrub
  // emails/tokens/IPs from any string anywhere (including user notes,
  // error.message/stack, URLs, query strings, native error context).
  const cloned: DiagnosticsSnapshot = JSON.parse(JSON.stringify(snap));
  if (cloned.account.email) cloned.account.email = "<redacted>";
  if (cloned.account.userId) cloned.account.userId = "<redacted>";
  // Keep role / roles / signedIn — those are diagnostic-relevant and
  // not personally identifying on their own.
  if (cloned.context.href) cloned.context.href = cloned.context.pathname;
  cloned.supportSession.sessionId = "<redacted>";
  if (cloned.push.tokenPrefix) cloned.push.tokenPrefix = "<redacted>";
  if (cloned.nativeContext) {
    if (cloned.nativeContext.deviceName) cloned.nativeContext.deviceName = "<redacted>";
  }
  return scrubDeep(cloned) as DiagnosticsSnapshot;
}

// ---------------------------------------------------------------------------
// Plain-text report builder (for Copy to clipboard)
// ---------------------------------------------------------------------------

function buildPlainTextReport(snap: DiagnosticsSnapshot): string {
  const lines: string[] = [];
  lines.push(`=== Lions Not Sheep — App Diagnostics (v${snap.schemaVersion}) ===`);
  lines.push(`Captured: ${snap.capturedAt}`);
  lines.push(`Support session: ${snap.supportSession.sessionId}`);
  lines.push(`Locale: ${snap.locale}`);
  lines.push(`Time zone: ${snap.timeZone}`);
  lines.push(`Build channel: ${snap.buildChannel}`);
  lines.push(`Commit: ${snap.commitSha}`);
  lines.push(`TestFlight: ${snap.testFlight ? "yes" : "no/unknown"}`);
  lines.push("");

  lines.push(`=== App ===`);
  if (snap.app) {
    lines.push(`Name: ${snap.app.name}`);
    lines.push(`Bundle ID: ${snap.app.id}`);
    lines.push(`Version: ${snap.app.version}`);
    lines.push(`Build: ${snap.app.build}`);
  } else {
    lines.push(`(Not running natively — running in a web browser)`);
  }
  lines.push("");

  lines.push(`=== Device ===`);
  if (snap.device) {
    lines.push(`Platform: ${snap.device.platform}`);
    lines.push(`OS: ${snap.device.operatingSystem} ${snap.device.osVersion}`);
    lines.push(`Model: ${snap.device.manufacturer} ${snap.device.model}`);
    lines.push(`WebView: ${snap.device.webViewVersion}`);
    lines.push(`Simulator: ${snap.device.isVirtual ? "yes" : "no"}`);
  } else {
    lines.push(`(unavailable)`);
  }
  if (snap.nativeContext) {
    lines.push(`Hardware identifier: ${snap.nativeContext.deviceModelIdentifier}`);
    lines.push(`Free disk: ${snap.nativeContext.freeDiskMB.toFixed(0)} MB`);
    lines.push(`Physical memory: ${snap.nativeContext.physicalMemoryMB.toFixed(0)} MB`);
    lines.push(`Low-power mode: ${snap.nativeContext.lowPowerMode ? "yes" : "no"}`);
    lines.push(`Thermal state: ${snap.nativeContext.thermalState}`);
  }
  lines.push("");

  lines.push(`=== Network ===`);
  lines.push(`Online: ${snap.network.online ? "yes" : "no"}`);
  if (snap.network.effectiveType) lines.push(`Connection type: ${snap.network.effectiveType}`);
  lines.push(`API base URL: ${snap.network.apiBaseUrl}`);
  if (snap.network.pingMs !== undefined) lines.push(`API health ping: ${snap.network.pingMs}ms`);
  if (snap.network.pingError) lines.push(`API health error: ${snap.network.pingError}`);
  lines.push("");

  lines.push(`=== Realtime (WebSocket) ===`);
  lines.push(`Status: ${snap.realtime.status}`);
  lines.push(`Endpoint: ${snap.realtime.endpoint ?? "(not connected yet)"}`);
  lines.push(`Last connected: ${snap.realtime.lastConnectedAt ? new Date(snap.realtime.lastConnectedAt).toISOString() : "(never)"}`);
  lines.push(`Last disconnected: ${snap.realtime.lastDisconnectedAt ? new Date(snap.realtime.lastDisconnectedAt).toISOString() : "(never)"}`);
  lines.push(`Last close code: ${snap.realtime.lastCloseCode ?? "(none)"}`);
  lines.push(`Reconnect count: ${snap.realtime.reconnectCount}`);
  lines.push("");

  lines.push(`=== Push notifications ===`);
  lines.push(`Has device token: ${snap.push.hasToken ? "yes" : "no"}`);
  lines.push(`Token length: ${snap.push.tokenLength}`);
  lines.push(`Token prefix: ${snap.push.tokenPrefix ?? "(none)"}`);
  lines.push(`Last received: ${snap.push.lastReceivedAt ? new Date(snap.push.lastReceivedAt).toISOString() : "(never)"}`);
  lines.push(`Last received title: ${snap.push.lastReceivedTitle ?? "(n/a)"}`);
  lines.push(`Last action: ${snap.push.lastActionAt ? new Date(snap.push.lastActionAt).toISOString() : "(never)"}`);
  lines.push(`Registration error: ${snap.push.registrationError ?? "(none)"}`);
  lines.push("");

  lines.push(`=== Streaming ===`);
  lines.push(`Configured: ${snap.streaming.enabled ? "yes" : "no"}  (${snap.streaming.reason})`);
  lines.push("");

  lines.push(`=== Context ===`);
  lines.push(`Path: ${snap.context.pathname}`);
  lines.push(`Base URL: ${snap.context.baseUrl}`);
  lines.push(`Visibility: ${snap.context.documentVisibility ?? "(unknown)"}`);
  lines.push(`Page loaded: ${snap.context.pageLoadAt}`);
  lines.push(`Page open for: ${snap.context.appUptimeSeconds}s`);
  lines.push("");

  lines.push(`=== Storage ===`);
  lines.push(`localStorage working: ${snap.storage.localStorageWorking ? "yes" : "no"}`);
  if (snap.storage.localStorageError) lines.push(`localStorage error: ${snap.storage.localStorageError}`);
  lines.push(`Auth token present: ${snap.storage.authTokenPresent ? "yes" : "no"}`);
  if (snap.storage.hasIntroPlayed !== undefined) lines.push(`Intro played: ${snap.storage.hasIntroPlayed ? "yes" : "no"}`);
  if (snap.storage.estQuotaMB !== undefined) lines.push(`Storage quota: ~${snap.storage.estQuotaMB} MB`);
  if (snap.storage.estUsageMB !== undefined) lines.push(`Storage usage: ~${snap.storage.estUsageMB} MB`);
  if (snap.storage.biometricEnabled !== undefined) lines.push(`Biometric enabled (ls): ${snap.storage.biometricEnabled ? "yes" : "no"}`);
  if (snap.storage.biometricOptedOut !== undefined) lines.push(`Biometric opted out (ls): ${snap.storage.biometricOptedOut ? "yes" : "no"}`);
  if (snap.storage.biometricAvailableCached !== undefined) lines.push(`Biometric available (cached): ${snap.storage.biometricAvailableCached ? "yes" : "no"}`);
  if (snap.storage.lastBiometricEvent) {
    const e = snap.storage.lastBiometricEvent;
    lines.push(`Last biometric event: ${e.action} @ ${e.ts}${e.code ? ` [${e.code}]` : ""}${e.message ? ` — ${e.message}` : ""}`);
  } else {
    lines.push(`Last biometric event: (none)`);
  }
  lines.push("");

  lines.push(`=== Account ===`);
  lines.push(`Signed in: ${snap.account.signedIn ? "yes" : "no"}`);
  if (snap.account.userId) lines.push(`User ID: ${snap.account.userId}`);
  if (snap.account.email) lines.push(`Email: ${snap.account.email}`);
  if (snap.account.primaryRole) lines.push(`Primary role: ${snap.account.primaryRole}`);
  if (snap.account.roles.length > 0) lines.push(`Roles: ${snap.account.roles.join(", ")}`);
  lines.push("");

  lines.push(`=== Permissions ===`);
  lines.push(`Microphone: ${snap.permissions.microphone}`);
  lines.push(`Camera: ${snap.permissions.camera}`);
  lines.push(`Notifications: ${snap.permissions.notifications}`);
  lines.push(`Biometric: ${snap.permissions.biometric}`);
  if (snap.nativeContext) {
    lines.push(`Notification authorization (native): ${snap.nativeContext.notificationAuthorizationStatus}`);
    lines.push(`Notification alert style: ${snap.nativeContext.notificationAlertStyle}`);
    lines.push(`Sound enabled: ${snap.nativeContext.notificationSoundEnabled ? "yes" : "no"}`);
    lines.push(`Lock-screen enabled: ${snap.nativeContext.notificationLockScreenEnabled ? "yes" : "no"}`);
  }
  lines.push("");

  if (snap.audio) {
    lines.push(`=== Audio (iOS) ===`);
    lines.push(`Category: ${plainEnglishCategory(snap.audio.category)}  [raw: ${snap.audio.category}]`);
    lines.push(`Mode: ${plainEnglishMode(snap.audio.mode)}  [raw: ${snap.audio.mode}]`);
    lines.push(`Category options bitmask: ${snap.audio.categoryOptions}`);
    lines.push(`Output volume: ${(snap.audio.outputVolume * 100).toFixed(0)}%`);
    lines.push(`Other audio playing: ${snap.audio.isOtherAudioPlaying ? "yes" : "no"}`);
    lines.push(`Should mix in silence: ${snap.audio.secondaryAudioShouldBeSilencedHint ? "yes" : "no"}`);
    lines.push(`Microphone permission: ${snap.audio.microphonePermission}`);
    if (snap.audio.outputs.length === 0) {
      lines.push(`Output route: (none)`);
    } else {
      for (const o of snap.audio.outputs) {
        lines.push(`Output route: ${o.portName} (${o.portType})`);
      }
    }
    if (snap.audio.inputs.length > 0) {
      for (const i of snap.audio.inputs) {
        lines.push(`Input route: ${i.portName} (${i.portType})`);
      }
    }
    lines.push(`Last launch session: ${snap.audio.lastLaunchConfigure}`);
    lines.push(`Player has loaded item: ${snap.audio.playerHasItem ? "yes" : "no"}`);
    if (snap.audio.playerCurrentURL) lines.push(`Player URL: ${snap.audio.playerCurrentURL}`);
    lines.push(`Player rate: ${snap.audio.playerRate}`);
    lines.push(`Player playing: ${snap.audio.playerIsPlaying ? "yes" : "no"}`);
    if (snap.audio.playerDuration !== undefined) lines.push(`Player duration: ${snap.audio.playerDuration.toFixed(2)}s`);
    if (snap.audio.playerPosition !== undefined) lines.push(`Player position: ${snap.audio.playerPosition.toFixed(2)}s`);
    lines.push("");
  } else if (snap.audioError) {
    lines.push(`=== Audio (iOS) ===`);
    lines.push(`(unavailable: ${snap.audioError})`);
    lines.push("");
  }

  if (snap.nativeErrors && snap.nativeErrors.length > 0) {
    lines.push(`=== Native errors (last ${snap.nativeErrors.length}) ===`);
    for (const e of snap.nativeErrors) {
      lines.push(`[${e.timestamp}] ${e.source} (${e.level}): ${e.message}`);
    }
    lines.push("");
  }

  lines.push(`=== Recent JS errors (last ${snap.errors.length}) ===`);
  if (snap.errors.length === 0) {
    lines.push(`(none)`);
  } else {
    for (const e of snap.errors) {
      lines.push(`[${e.timestamp}] ${e.source}: ${e.message}`);
      if (e.stack) {
        const firstLine = e.stack.split("\n")[1]?.trim();
        if (firstLine) lines.push(`  at ${firstLine}`);
      }
    }
  }
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Clipboard
// ---------------------------------------------------------------------------

async function copyTextToClipboard(text: string): Promise<void> {
  if (isNativePlatform) {
    try {
      const { Clipboard } = await import("@capacitor/clipboard");
      await Clipboard.write({ string: text });
      return;
    } catch (err) {
      console.warn("Native clipboard write failed, falling back to web:", err);
    }
  }
  await navigator.clipboard.writeText(text);
}

// ---------------------------------------------------------------------------
// Section card rendering
// ---------------------------------------------------------------------------

interface SectionCardProps {
  title: string;
  rows: { label: string; value: string }[];
  note?: string;
}

function SectionCard({ title, rows, note }: SectionCardProps) {
  return (
    <div className="border rounded-md overflow-hidden">
      <div className="bg-muted/60 px-3 py-2 text-sm font-semibold flex items-center justify-between">
        <span>{title}</span>
        {note && <span className="text-[10px] font-normal text-muted-foreground">{note}</span>}
      </div>
      <dl className="divide-y">
        {rows.map((row, idx) => (
          <div key={`${row.label}-${idx}`} className="flex flex-wrap gap-2 px-3 py-1.5 text-xs">
            <dt className="text-muted-foreground w-40 shrink-0">{row.label}</dt>
            <dd className="font-mono break-all flex-1 min-w-0">{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function appRows(snap: DiagnosticsSnapshot) {
  if (!snap.app) return [{ label: "Status", value: "Web browser (no native app info)" }];
  return [
    { label: "Name", value: snap.app.name },
    { label: "Bundle ID", value: snap.app.id },
    { label: "Version", value: snap.app.version },
    { label: "Build", value: snap.app.build },
    { label: "Build channel", value: snap.buildChannel },
    { label: "Commit", value: snap.commitSha },
    { label: "TestFlight", value: snap.testFlight ? "yes" : "no/unknown" },
    { label: "Locale", value: snap.locale },
    { label: "Time zone", value: snap.timeZone },
  ];
}

function deviceRows(snap: DiagnosticsSnapshot) {
  const rows: { label: string; value: string }[] = [];
  if (snap.device) {
    rows.push(
      { label: "Platform", value: snap.device.platform },
      { label: "OS", value: `${snap.device.operatingSystem} ${snap.device.osVersion}` },
      { label: "Model", value: `${snap.device.manufacturer} ${snap.device.model}` },
      { label: "WebView", value: snap.device.webViewVersion },
      { label: "Simulator", value: snap.device.isVirtual ? "yes" : "no" },
    );
  } else {
    rows.push({ label: "Status", value: "(unavailable)" });
  }
  if (snap.nativeContext) {
    rows.push(
      { label: "Hardware ID", value: snap.nativeContext.deviceModelIdentifier },
      { label: "Free disk", value: `${snap.nativeContext.freeDiskMB.toFixed(0)} MB` },
      { label: "Physical memory", value: `${snap.nativeContext.physicalMemoryMB.toFixed(0)} MB` },
      { label: "Low-power mode", value: snap.nativeContext.lowPowerMode ? "yes" : "no" },
      { label: "Thermal state", value: snap.nativeContext.thermalState },
      { label: "Process uptime", value: `${snap.nativeContext.processUptimeSeconds.toFixed(0)}s` },
    );
  }
  return rows;
}

function networkRows(snap: DiagnosticsSnapshot) {
  const rows = [
    { label: "Online", value: snap.network.online ? "yes" : "no" },
    { label: "API base URL", value: snap.network.apiBaseUrl },
  ];
  if (snap.network.effectiveType) rows.push({ label: "Connection", value: snap.network.effectiveType });
  if (snap.network.pingMs !== undefined) rows.push({ label: "API ping", value: `${snap.network.pingMs}ms` });
  if (snap.network.pingError) rows.push({ label: "API error", value: snap.network.pingError });
  return rows;
}

function realtimeRows(snap: DiagnosticsSnapshot) {
  const r = snap.realtime;
  return [
    { label: "Status", value: r.status },
    { label: "Endpoint", value: r.endpoint ?? "(not yet attempted)" },
    { label: "Last connected", value: r.lastConnectedAt ? new Date(r.lastConnectedAt).toISOString() : "(never)" },
    { label: "Last disconnected", value: r.lastDisconnectedAt ? new Date(r.lastDisconnectedAt).toISOString() : "(never)" },
    { label: "Last close code", value: r.lastCloseCode !== null ? String(r.lastCloseCode) : "(none)" },
    { label: "Reconnect count", value: String(r.reconnectCount) },
  ];
}

function pushRows(snap: DiagnosticsSnapshot) {
  const p = snap.push;
  return [
    { label: "Has token", value: p.hasToken ? "yes" : "no" },
    { label: "Token length", value: String(p.tokenLength) },
    { label: "Token prefix", value: p.tokenPrefix ?? "(none)" },
    { label: "Last received", value: p.lastReceivedAt ? new Date(p.lastReceivedAt).toISOString() : "(never)" },
    { label: "Last title", value: p.lastReceivedTitle ?? "(n/a)" },
    { label: "Last action", value: p.lastActionAt ? new Date(p.lastActionAt).toISOString() : "(never)" },
    { label: "Reg. error", value: p.registrationError ?? "(none)" },
  ];
}

function streamingRows(snap: DiagnosticsSnapshot) {
  const s = snap.streaming;
  return [
    { label: "Configured", value: s.enabled ? "yes" : "no" },
    { label: "Reason", value: s.reason },
    { label: "Plugin reachable", value: s.pluginReachable === undefined ? "(unknown)" : s.pluginReachable ? "yes" : `no (${s.pluginReachError ?? "unknown"})` },
    { label: "Last room", value: s.lastRoomCode ?? "(none)" },
    { label: "Last joined", value: s.lastJoinedAt ?? "(never)" },
  ];
}

function contextRows(snap: DiagnosticsSnapshot) {
  return [
    { label: "Path", value: snap.context.pathname },
    { label: "Base URL", value: snap.context.baseUrl },
    { label: "Visibility", value: snap.context.documentVisibility ?? "(unknown)" },
    { label: "Loaded at", value: snap.context.pageLoadAt },
    { label: "Open for", value: `${snap.context.appUptimeSeconds}s` },
  ];
}

function storageRows(snap: DiagnosticsSnapshot) {
  const rows: { label: string; value: string }[] = [
    { label: "localStorage", value: snap.storage.localStorageWorking ? "working" : "broken" },
  ];
  if (snap.storage.localStorageError) rows.push({ label: "ls error", value: snap.storage.localStorageError });
  rows.push({ label: "Auth token", value: snap.storage.authTokenPresent ? "present" : "missing" });
  if (snap.storage.hasIntroPlayed !== undefined) rows.push({ label: "Intro played", value: snap.storage.hasIntroPlayed ? "yes" : "no" });
  if (snap.storage.estQuotaMB !== undefined) rows.push({ label: "Quota", value: `~${snap.storage.estQuotaMB} MB` });
  if (snap.storage.estUsageMB !== undefined) rows.push({ label: "Usage", value: `~${snap.storage.estUsageMB} MB` });
  if (snap.storage.biometricEnabled !== undefined) rows.push({ label: "Biometric enabled (ls)", value: snap.storage.biometricEnabled ? "yes" : "no" });
  if (snap.storage.biometricOptedOut !== undefined) rows.push({ label: "Biometric opted out (ls)", value: snap.storage.biometricOptedOut ? "yes" : "no" });
  if (snap.storage.biometricAvailableCached !== undefined) rows.push({ label: "Biometric available (cached)", value: snap.storage.biometricAvailableCached ? "yes" : "no" });
  if (snap.storage.lastBiometricEvent) {
    const e = snap.storage.lastBiometricEvent;
    rows.push({ label: "Last bio event", value: `${e.action}${e.code ? ` [${e.code}]` : ""}` });
    rows.push({ label: "Last bio event @", value: e.ts });
    if (e.message) rows.push({ label: "Last bio event msg", value: e.message });
  } else {
    rows.push({ label: "Last bio event", value: "(none)" });
  }
  return rows;
}

function accountRows(snap: DiagnosticsSnapshot) {
  const rows: { label: string; value: string }[] = [
    { label: "Signed in", value: snap.account.signedIn ? "yes" : "no" },
  ];
  if (snap.account.userId) rows.push({ label: "User ID", value: snap.account.userId });
  if (snap.account.email) rows.push({ label: "Email", value: snap.account.email });
  if (snap.account.primaryRole) rows.push({ label: "Primary role", value: snap.account.primaryRole });
  if (snap.account.roles.length > 0)
    rows.push({ label: "Roles", value: snap.account.roles.join(", ") });
  return rows;
}

function permissionsRows(snap: DiagnosticsSnapshot) {
  const rows = [
    { label: "Microphone", value: snap.permissions.microphone },
    { label: "Camera", value: snap.permissions.camera },
    { label: "Notifications", value: snap.permissions.notifications },
    { label: "Biometric", value: snap.permissions.biometric },
  ];
  if (snap.nativeContext) {
    rows.push(
      { label: "Notif. auth (native)", value: snap.nativeContext.notificationAuthorizationStatus },
      { label: "Alert style", value: snap.nativeContext.notificationAlertStyle },
      { label: "Sound enabled", value: snap.nativeContext.notificationSoundEnabled ? "yes" : "no" },
      { label: "Lock screen", value: snap.nativeContext.notificationLockScreenEnabled ? "yes" : "no" },
    );
  }
  return rows;
}

function audioRows(audio: NativeAudioDiagnostics) {
  const rows = [
    {
      label: "Native plugin reachable",
      value:
        audio.pluginReachable === undefined
          ? "(not probed)"
          : audio.pluginReachable
            ? "yes (getStatus round-trip OK)"
            : "no — JS↔Swift bridge not responding",
    },
    { label: "Category", value: `${plainEnglishCategory(audio.category)}  [raw: ${audio.category}]` },
    { label: "Mode", value: `${plainEnglishMode(audio.mode)}  [raw: ${audio.mode}]` },
    { label: "Category options", value: String(audio.categoryOptions) },
    { label: "Output volume", value: `${(audio.outputVolume * 100).toFixed(0)}%` },
    { label: "Other audio playing", value: audio.isOtherAudioPlaying ? "yes" : "no" },
    { label: "Mix in silence hint", value: audio.secondaryAudioShouldBeSilencedHint ? "yes" : "no" },
    { label: "Microphone permission", value: audio.microphonePermission },
  ];
  if (audio.outputs.length === 0) {
    rows.push({ label: "Output route", value: "(none)" });
  } else {
    for (const o of audio.outputs) {
      rows.push({ label: "Output route", value: `${o.portName} (${o.portType})` });
    }
  }
  for (const i of audio.inputs) {
    rows.push({ label: "Input route", value: `${i.portName} (${i.portType})` });
  }
  rows.push({ label: "Last launch session", value: audio.lastLaunchConfigure || "(not yet recorded)" });
  rows.push({ label: "Player loaded", value: audio.playerHasItem ? "yes" : "no" });
  if (audio.playerCurrentURL) rows.push({ label: "Player URL", value: audio.playerCurrentURL });
  rows.push({ label: "Player rate", value: String(audio.playerRate) });
  rows.push({ label: "Player playing", value: audio.playerIsPlaying ? "yes" : "no" });
  if (audio.playerDuration !== undefined)
    rows.push({ label: "Player duration", value: `${audio.playerDuration.toFixed(2)}s` });
  if (audio.playerPosition !== undefined)
    rows.push({ label: "Player position", value: `${audio.playerPosition.toFixed(2)}s` });
  return rows;
}

function supportSessionRows(snap: DiagnosticsSnapshot) {
  return [
    { label: "Session ID", value: snap.supportSession.sessionId },
    {
      label: "Note",
      value: "Sent on every API request as X-Support-Session-Id; lets support correlate this snapshot to server logs.",
    },
  ];
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

interface AppDiagnosticsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AppDiagnosticsModal({ open, onOpenChange }: AppDiagnosticsModalProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [tonePending, setTonePending] = useState(false);
  const [reassertPending, setReassertPending] = useState(false);
  const [redact, setRedact] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      // Each section is loaded independently; a single failure becomes
      // its own degraded state in the rendered card (or a `*Error`
      // field on the snapshot) rather than blanking the whole modal.
      const [
        app,
        device,
        nativeContext,
        nativeErrors,
        network,
        audioResult,
        storage,
      ] = await Promise.all([
        loadAppInfo().catch(() => undefined),
        loadDeviceInfo().catch(() => undefined),
        getNativeDeviceContext().catch(() => null),
        getNativeRecentErrors().catch(() => null),
        loadNetworkInfo().catch((err): NetworkInfo => ({
          online: false,
          apiBaseUrl: getApiBaseUrl(),
          pingError: err instanceof Error ? err.message : String(err),
        })),
        getNativeAudioDiagnostics()
          .then((audio) => ({ audio, error: undefined as string | undefined }))
          .catch((err) => ({ audio: null, error: err instanceof Error ? err.message : String(err) })),
        loadStorageInfo().catch((err): StorageInfo => ({
          localStorageWorking: false,
          authTokenPresent: false,
          localStorageError: err instanceof Error ? err.message : String(err),
        })),
      ]);

      const permissions = await loadPermissions(audioResult.audio?.microphonePermission).catch(
        (): PermissionStatus => ({
          microphone: "unknown",
          camera: "unknown",
          notifications: "unknown",
          biometric: "unknown",
        }),
      );

      const rolesList = (user?.roles ?? []).map((r) => r.name).filter(Boolean);
      const snap: DiagnosticsSnapshot = {
        schemaVersion: 2,
        capturedAt: new Date().toISOString(),
        app,
        device,
        nativeContext,
        buildChannel: detectBuildChannel(app, nativeContext),
        commitSha: readCommitSha(),
        testFlight: nativeContext?.isTestFlight ?? false,
        locale: typeof navigator !== "undefined" ? navigator.language : "unknown",
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        network,
        context: loadContextInfo(),
        storage,
        account: {
          signedIn: !!user,
          userId: user?.id ? String(user.id) : undefined,
          email: user?.email,
          primaryRole: user?.role,
          roles: rolesList,
        },
        permissions,
        audio: audioResult.audio,
        audioError: audioResult.error,
        realtime: getWebSocketDiagnostics(),
        push: getPushDiagnostics(),
        streaming: await loadStreamingInfo(),
        nativeErrors: nativeErrors?.entries,
        errors: getRecentDiagnosticErrors(),
        supportSession: { sessionId: getSupportSessionId() },
      };
      setSnapshot(snap);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (open) {
      void refresh();
    }
  }, [open, refresh]);

  // Compute the rendered snapshot once per (snapshot, redact) change so
  // every card sees the same shape.
  const visibleSnapshot = useMemo(() => {
    if (!snapshot) return null;
    return redact ? redactSnapshot(snapshot) : snapshot;
  }, [snapshot, redact]);

  async function handleCopy() {
    if (!visibleSnapshot) return;
    const text = buildPlainTextReport(visibleSnapshot);
    try {
      await copyTextToClipboard(text);
      toast({ title: "Copied", description: "Diagnostics copied to clipboard." });
    } catch {
      toast({
        title: "Copy failed",
        description: "Couldn't access the clipboard. Long-press the report to select & copy manually.",
        variant: "destructive",
      });
    }
  }

  async function handleCopyJson() {
    if (!visibleSnapshot) return;
    try {
      await copyTextToClipboard(JSON.stringify(visibleSnapshot, null, 2));
      toast({ title: "JSON copied", description: "Diagnostics JSON copied to clipboard." });
    } catch {
      toast({
        title: "Copy failed",
        description: "Couldn't access the clipboard.",
        variant: "destructive",
      });
    }
  }

  async function handlePlayTone() {
    setTonePending(true);
    try {
      const result = await playNativeDiagnosticTone();
      toast({
        title: result.ok ? "Tone played" : "Tone failed",
        description: result.message,
        variant: result.ok ? undefined : "destructive",
      });
      await refresh();
    } finally {
      setTonePending(false);
    }
  }

  async function handleReassert() {
    setReassertPending(true);
    try {
      await assertVoicePlaybackSession();
      await refresh();
      toast({
        title: "Re-asserted",
        description: "Playback audio session was re-applied. Check the Audio section for the new state.",
      });
    } catch (err) {
      toast({
        title: "Re-assert failed",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setReassertPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>App Diagnostics</DialogTitle>
          <DialogDescription>
            A read-only snapshot of how the app sees its environment. If
            support asks for it, tap "Copy JSON" (or "Copy text") and paste
            the result into your message to them.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between gap-3 px-1 py-2 border-y bg-muted/30 rounded-md">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-muted-foreground" />
            <Label htmlFor="redact-pii" className="text-xs cursor-pointer">
              Redact email, user ID, and device name
            </Label>
          </div>
          <Switch id="redact-pii" checked={redact} onCheckedChange={setRedact} />
        </div>

        <ScrollArea className="flex-1 -mx-6 px-6 max-h-[55vh]">
          {loading || !visibleSnapshot ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
            </div>
          ) : (
            <div className="space-y-3 pb-2">
              <SectionCard title="App" rows={appRows(visibleSnapshot)} />
              <SectionCard title="Device" rows={deviceRows(visibleSnapshot)} />
              <SectionCard title="Network" rows={networkRows(visibleSnapshot)} />
              <SectionCard title="Realtime (WebSocket)" rows={realtimeRows(visibleSnapshot)} />
              <SectionCard title="Push notifications" rows={pushRows(visibleSnapshot)} />
              <SectionCard title="Streaming" rows={streamingRows(visibleSnapshot)} />
              <SectionCard title="Context" rows={contextRows(visibleSnapshot)} />
              <SectionCard title="Storage" rows={storageRows(visibleSnapshot)} />
              <SectionCard title="Account" rows={accountRows(visibleSnapshot)} />
              <SectionCard title="Permissions" rows={permissionsRows(visibleSnapshot)} />
              {visibleSnapshot.audio && (
                <SectionCard title="Audio (iOS)" rows={audioRows(visibleSnapshot.audio)} />
              )}
              {!visibleSnapshot.audio && visibleSnapshot.audioError && (
                <SectionCard
                  title="Audio (iOS)"
                  rows={[{ label: "Status", value: `(unavailable: ${visibleSnapshot.audioError})` }]}
                />
              )}
              <SectionCard
                title="Support session"
                rows={supportSessionRows(visibleSnapshot)}
                note="anonymous correlation key"
              />
              <div className="border rounded-md overflow-hidden">
                <div className="bg-muted/60 px-3 py-2 text-sm font-semibold">
                  Native errors{visibleSnapshot.nativeErrors ? ` (${visibleSnapshot.nativeErrors.length})` : ""}
                </div>
                <div className="px-3 py-2 text-xs font-mono space-y-1">
                  {!visibleSnapshot.nativeErrors ? (
                    <div className="text-muted-foreground">
                      (unavailable — native diagnostics plugin not reachable on this platform)
                    </div>
                  ) : visibleSnapshot.nativeErrors.length === 0 ? (
                    <div className="text-muted-foreground">(none)</div>
                  ) : (
                    visibleSnapshot.nativeErrors.map((e, idx) => (
                      <div key={idx} className="break-all">
                        <span className="text-muted-foreground">[{e.timestamp}]</span>{" "}
                        <span className="font-semibold">
                          {e.source} ({e.level}):
                        </span>{" "}
                        {e.message}
                      </div>
                    ))
                  )}
                </div>
              </div>
              <div className="border rounded-md overflow-hidden">
                <div className="bg-muted/60 px-3 py-2 text-sm font-semibold">
                  Recent JS errors ({visibleSnapshot.errors.length})
                </div>
                <div className="px-3 py-2 text-xs font-mono space-y-1">
                  {visibleSnapshot.errors.length === 0 ? (
                    <div className="text-muted-foreground">(none)</div>
                  ) : (
                    visibleSnapshot.errors.map((e, idx) => (
                      <div key={idx} className="break-all">
                        <span className="text-muted-foreground">[{e.timestamp}]</span>{" "}
                        <span className="font-semibold">{e.source}:</span> {e.message}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </ScrollArea>

        <DialogFooter className="flex-col-reverse sm:flex-row gap-2 flex-wrap">
          {isIOS && (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleReassert}
                disabled={reassertPending}
              >
                {reassertPending ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : (
                  <RotateCw className="w-4 h-4 mr-2" />
                )}
                Re-assert audio
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handlePlayTone}
                disabled={tonePending}
              >
                {tonePending ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : (
                  <Volume2 className="w-4 h-4 mr-2" />
                )}
                Test tone
              </Button>
            </>
          )}
          <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-2 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={handleCopyJson} disabled={!visibleSnapshot}>
            <FileJson className="w-4 h-4 mr-2" />
            Copy JSON
          </Button>
          <Button type="button" size="sm" onClick={handleCopy} disabled={!visibleSnapshot}>
            <Copy className="w-4 h-4 mr-2" />
            Copy text
          </Button>
        </DialogFooter>

        <p className="text-[10px] text-muted-foreground text-center pt-1">
          Platform: {platform} {isNativePlatform ? "(native)" : "(web)"}
        </p>
      </DialogContent>
    </Dialog>
  );
}

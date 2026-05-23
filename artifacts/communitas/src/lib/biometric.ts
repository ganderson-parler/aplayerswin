import { isNativePlatform } from "./capacitor";

const BIOMETRIC_SERVER = "com.lionsnotsheep.den";
const BIOMETRIC_OPTED_OUT_KEY = "lns_biometric_opted_out";
const BIOMETRIC_ENABLED_KEY = "lns_biometric_enabled";
const BIOMETRIC_AVAILABLE_KEY = "lns_biometric_available";
const BIOMETRIC_LAST_EVENT_KEY = "lns_biometric_last_event";
const BIOMETRIC_STATE_EVENT = "lns:biometric-state-change";

export type BiometricEventAction =
  | "enroll_success"
  | "enroll_failed"
  | "auto_attempt_success"
  | "auto_attempt_failed"
  | "manual_attempt_success"
  | "manual_attempt_failed"
  | "delete"
  | "opted_out"
  | "opted_in";

export interface LastBiometricEvent {
  ts: string;
  action: BiometricEventAction;
  code?: string;
  message?: string;
}

function recordBiometricEvent(
  action: BiometricEventAction,
  code?: string,
  message?: string,
): void {
  if (typeof window === "undefined") return;
  try {
    const evt: LastBiometricEvent = { ts: new Date().toISOString(), action };
    if (code) evt.code = code;
    if (message) evt.message = message.slice(0, 500);
    localStorage.setItem(BIOMETRIC_LAST_EVENT_KEY, JSON.stringify(evt));
  } catch {
    /* localStorage is best-effort for diagnostics */
  }
}

export function getLastBiometricEvent(): LastBiometricEvent | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(BIOMETRIC_LAST_EVENT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as LastBiometricEvent;
  } catch {
    return null;
  }
}

/** Synchronous read of the last cached availability check. Used to render
 * the manual biometric login button on first paint without waiting for
 * the async iOS plugin call. */
export function getCachedBiometricAvailability(): boolean {
  if (typeof window === "undefined") return false;
  return localStorage.getItem(BIOMETRIC_AVAILABLE_KEY) === "true";
}

export interface BiometricAvailability {
  isAvailable: boolean;
  biometryType?: string;
}

export class BiometricError extends Error {
  code: "NOT_NATIVE" | "UNAVAILABLE" | "VERIFY_FAILED" | "KEYCHAIN_FAILED";
  constructor(
    message: string,
    code: "NOT_NATIVE" | "UNAVAILABLE" | "VERIFY_FAILED" | "KEYCHAIN_FAILED",
  ) {
    super(message);
    this.name = "BiometricError";
    this.code = code;
  }
}

function notifyBiometricStateChange(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(BIOMETRIC_STATE_EVENT));
  }
}

export function onBiometricStateChange(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(BIOMETRIC_STATE_EVENT, handler);
  return () => window.removeEventListener(BIOMETRIC_STATE_EVENT, handler);
}

export async function checkBiometricAvailability(): Promise<BiometricAvailability> {
  if (!isNativePlatform) return { isAvailable: false };
  try {
    const { NativeBiometric } = await import("@capgo/capacitor-native-biometric");
    const result = await NativeBiometric.isAvailable();
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(BIOMETRIC_AVAILABLE_KEY, result.isAvailable ? "true" : "false");
      } catch {
        /* best-effort */
      }
    }
    return {
      isAvailable: result.isAvailable,
      biometryType: getBiometryLabel(result.biometryType),
    };
  } catch {
    return { isAvailable: false };
  }
}

function getBiometryLabel(type?: number): string {
  switch (type) {
    case 1: return "Touch ID";
    case 2: return "Face ID";
    case 3: return "Fingerprint";
    case 4: return "Face Authentication";
    case 5: return "Iris Authentication";
    default: return "Biometric";
  }
}

/**
 * Enroll credentials into the device keychain, gated behind a fresh
 * biometric verification. Throws a BiometricError on any failure so
 * callers can surface a real toast instead of silently no-op'ing.
 *
 * Flow:
 *   1. Confirm biometrics are available on this device.
 *   2. Prompt the OS biometric scan (Face ID / Touch ID).
 *      - This is what the user perceives as "opting in".
 *      - The one-time iOS permission consent is NOT a verify; we need
 *        an explicit verifyIdentity to confirm enrollment.
 *   3. Persist credentials to the keychain.
 *   4. Mark biometric as enabled and notify subscribers.
 */
export async function storeBiometricCredentials(
  email: string,
  password: string,
  promptCopy?: { reason?: string; title?: string; subtitle?: string; description?: string },
): Promise<void> {
  if (!isNativePlatform) {
    recordBiometricEvent("enroll_failed", "NOT_NATIVE");
    throw new BiometricError("Biometrics are only available in the mobile app.", "NOT_NATIVE");
  }

  const { NativeBiometric } = await import("@capgo/capacitor-native-biometric");

  const availability = await NativeBiometric.isAvailable();
  if (!availability.isAvailable) {
    recordBiometricEvent("enroll_failed", "UNAVAILABLE");
    throw new BiometricError(
      "Biometric authentication is not set up on this device.",
      "UNAVAILABLE",
    );
  }

  try {
    await NativeBiometric.verifyIdentity({
      reason: promptCopy?.reason ?? "Confirm to enable biometric login",
      title: promptCopy?.title ?? "Enable biometric login",
      subtitle: promptCopy?.subtitle ?? "Verify your identity",
      description:
        promptCopy?.description ??
        "Confirm with your face or fingerprint to save your credentials securely on this device.",
    });
  } catch (err: any) {
    const message = err?.message || "Biometric verification was cancelled.";
    recordBiometricEvent("enroll_failed", "VERIFY_FAILED", message);
    throw new BiometricError(message, "VERIFY_FAILED");
  }

  try {
    await NativeBiometric.setCredentials({
      username: email,
      password: password,
      server: BIOMETRIC_SERVER,
    });
  } catch (err: any) {
    const message = err?.message || "Could not save credentials to the keychain.";
    recordBiometricEvent("enroll_failed", "KEYCHAIN_FAILED", message);
    throw new BiometricError(message, "KEYCHAIN_FAILED");
  }

  localStorage.setItem(BIOMETRIC_ENABLED_KEY, "true");
  localStorage.removeItem(BIOMETRIC_OPTED_OUT_KEY);
  recordBiometricEvent("enroll_success");
  notifyBiometricStateChange();
}

export async function getBiometricCredentials(): Promise<{
  email: string;
  password: string;
} | null> {
  if (!isNativePlatform) return null;
  if (!isBiometricEnabled()) return null;
  try {
    const { NativeBiometric } = await import("@capgo/capacitor-native-biometric");
    const { isAvailable } = await NativeBiometric.isAvailable();
    if (!isAvailable) return null;

    await NativeBiometric.verifyIdentity({
      reason: "Log in to Lions Not Sheep",
      title: "Biometric Login",
      subtitle: "Verify your identity",
      description: "Use biometrics to sign in to your account",
    });

    const credentials = await NativeBiometric.getCredentials({
      server: BIOMETRIC_SERVER,
    });

    return {
      email: credentials.username,
      password: credentials.password,
    };
  } catch {
    return null;
  }
}

export async function deleteBiometricCredentials(): Promise<void> {
  if (!isNativePlatform) return;
  localStorage.removeItem(BIOMETRIC_ENABLED_KEY);
  try {
    const { NativeBiometric } = await import("@capgo/capacitor-native-biometric");
    await NativeBiometric.deleteCredentials({ server: BIOMETRIC_SERVER });
  } catch {
  }
  recordBiometricEvent("delete");
  notifyBiometricStateChange();
}

export function isBiometricEnabled(): boolean {
  return localStorage.getItem(BIOMETRIC_ENABLED_KEY) === "true";
}

export function hasBiometricOptedOut(): boolean {
  return localStorage.getItem(BIOMETRIC_OPTED_OUT_KEY) === "true";
}

export function setBiometricOptedOut(reason?: string): void {
  localStorage.setItem(BIOMETRIC_OPTED_OUT_KEY, "true");
  recordBiometricEvent("opted_out", reason);
  notifyBiometricStateChange();
}

export function clearBiometricOptedOut(): void {
  localStorage.removeItem(BIOMETRIC_OPTED_OUT_KEY);
  recordBiometricEvent("opted_in");
  notifyBiometricStateChange();
}

const BIOMETRIC_SUPPRESS_AUTO_KEY = "lns_biometric_suppress_auto";

/** Call during voluntary logout so the login page does not immediately
 *  re-authenticate the user with Face ID / Touch ID on the next render. */
export function suppressNextBiometricAutoAttempt(): void {
  try {
    sessionStorage.setItem(BIOMETRIC_SUPPRESS_AUTO_KEY, "1");
  } catch {
    /* best-effort */
  }
}

/** Reads and clears the suppress flag in one shot. Returns true if the
 *  auto-attempt should be skipped this render cycle. */
export function consumeBiometricAutoSuppressed(): boolean {
  try {
    const set = sessionStorage.getItem(BIOMETRIC_SUPPRESS_AUTO_KEY) === "1";
    sessionStorage.removeItem(BIOMETRIC_SUPPRESS_AUTO_KEY);
    return set;
  } catch {
    return false;
  }
}

/** Record an auto-attempt or manual-attempt outcome from login.tsx so the
 * diagnostic dump can show why the silent biometric login flow exited. */
export function recordBiometricLoginOutcome(
  trigger: "auto" | "manual",
  outcome: "success" | "failed",
  code?: string,
  message?: string,
): void {
  const action: BiometricEventAction =
    trigger === "auto"
      ? outcome === "success"
        ? "auto_attempt_success"
        : "auto_attempt_failed"
      : outcome === "success"
        ? "manual_attempt_success"
        : "manual_attempt_failed";
  recordBiometricEvent(action, code, message);
}

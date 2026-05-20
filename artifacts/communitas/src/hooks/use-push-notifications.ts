import { useEffect, useCallback, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import { isNativePlatform, getApiBaseUrl } from "@/lib/capacitor";
import { useAuth } from "@/hooks/use-auth";

type PushPlugin = typeof import("@capacitor/push-notifications").PushNotifications;
let cachedPlugin: { plugin: PushPlugin } | null = null;
let currentPushToken: string | null = null;
let lastPushReceivedAt: number | null = null;
let lastPushReceivedTitle: string | null = null;
let lastPushActionAt: number | null = null;
let pushRegistrationError: string | null = null;

const PUSH_LOG = "[push]";

/**
 * Read-only snapshot of push-notification state for diagnostics.
 */
export function getPushDiagnostics(): {
  hasToken: boolean;
  tokenPrefix: string | null;
  tokenLength: number;
  lastReceivedAt: number | null;
  lastReceivedTitle: string | null;
  lastActionAt: number | null;
  registrationError: string | null;
} {
  return {
    hasToken: currentPushToken !== null,
    tokenPrefix: currentPushToken ? currentPushToken.slice(0, 8) : null,
    tokenLength: currentPushToken?.length ?? 0,
    lastReceivedAt: lastPushReceivedAt,
    lastReceivedTitle: lastPushReceivedTitle,
    lastActionAt: lastPushActionAt,
    registrationError: pushRegistrationError,
  };
}

async function loadPushPlugin(): Promise<{ plugin: PushPlugin } | null> {
  const native = isNativePlatform || Capacitor.isNativePlatform();
  if (!native) {
    console.log(`${PUSH_LOG} loadPushPlugin: not native, skipping`);
    return null;
  }
  if (cachedPlugin) return cachedPlugin;
  try {
    const mod = await import("@capacitor/push-notifications");
    cachedPlugin = { plugin: mod.PushNotifications };
    return cachedPlugin;
  } catch (err) {
    console.error(`${PUSH_LOG} loadPushPlugin: dynamic import failed`, err);
    return null;
  }
}

async function registerDeviceToken(token: string, platform: string, authToken: string) {
  const apiBase = getApiBaseUrl();
  const url = `${apiBase}api/notifications/register-device`;
  console.log(`${PUSH_LOG} POST register-device ->`, url);
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${authToken}`,
    },
    body: JSON.stringify({ token, platform }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Registration failed: ${res.status} ${body}`);
  }
  console.log(`${PUSH_LOG} register-device OK`);
}

export async function unregisterPushToken(): Promise<void> {
  if (!isNativePlatform && !Capacitor.isNativePlatform()) return;
  const token = currentPushToken;
  const authToken = localStorage.getItem("lns_auth_token");
  currentPushToken = null;
  if (!token || !authToken) return;
  try {
    const apiBase = getApiBaseUrl();
    await fetch(`${apiBase}api/notifications/unregister-device`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ token }),
    });
  } catch {
  }
}

export function usePushNotifications() {
  const { user } = useAuth();
  const registeredRef = useRef(false);
  const inFlightRef = useRef(false);

  const requestPermission = useCallback(async () => {
    const loaded = await loadPushPlugin();
    if (!loaded) return false;
    const push = loaded.plugin;

    const permResult = await push.checkPermissions();
    console.log(`${PUSH_LOG} checkPermissions ->`, permResult.receive);
    if (permResult.receive === "prompt") {
      const requested = await push.requestPermissions();
      console.log(`${PUSH_LOG} requestPermissions ->`, requested.receive);
      return requested.receive === "granted";
    }
    return permResult.receive === "granted";
  }, []);

  useEffect(() => {
    const native = isNativePlatform || Capacitor.isNativePlatform();
    console.log(`${PUSH_LOG} effect run`, {
      native,
      hasUser: !!user,
      userId: user?.id ?? null,
      alreadyRegistered: registeredRef.current,
      inFlight: inFlightRef.current,
    });

    if (!native) return;
    if (!user) return;
    if (registeredRef.current) return;
    if (inFlightRef.current) return;

    inFlightRef.current = true;
    let cleanup: (() => void) | undefined;
    let cancelled = false;

    (async () => {
      try {
        const loaded = await loadPushPlugin();
        if (!loaded || cancelled) return;
        const push = loaded.plugin;

        const granted = await requestPermission();
        console.log(`${PUSH_LOG} permission granted?`, granted);
        if (!granted || cancelled) return;

        const regListener = await push.addListener("registration", async (token) => {
          console.log(`${PUSH_LOG} registration callback fired, token len=${token.value.length}`);
          const authToken = localStorage.getItem("lns_auth_token");
          if (!authToken) {
            console.warn(`${PUSH_LOG} no auth token in storage when registering device`);
            return;
          }
          const { platform: plat } = await import("@/lib/capacitor");

          const MAX_RETRIES = 3;
          for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
            try {
              await registerDeviceToken(token.value, plat, authToken);
              currentPushToken = token.value;
              registeredRef.current = true;
              return;
            } catch (e) {
              console.error(`${PUSH_LOG} register-device attempt ${attempt + 1} failed:`, e);
              if (attempt < MAX_RETRIES - 1) {
                await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
              }
            }
          }
        });

        const errorListener = await push.addListener("registrationError", (error) => {
          console.error(`${PUSH_LOG} registrationError`, error);
          pushRegistrationError = (error as { error?: string })?.error ?? String(error);
        });

        const notifListener = await push.addListener(
          "pushNotificationActionPerformed",
          async (notification) => {
            lastPushActionAt = Date.now();
            const data = notification.notification.data;
            if (data?.url) {
              const { navigate } = await import("wouter/use-browser-location");
              navigate(data.url);
            }
          }
        );

        // Track passive in-app notification deliveries so the diagnostic
        // snapshot can show "got a push 12s ago" — confirms whether
        // delivery is working when a user reports "I never got the
        // notification". The listener intentionally does nothing else;
        // notification display while the app is foregrounded is handled
        // by APNS itself.
        const recvListener = await push.addListener(
          "pushNotificationReceived",
          (notification) => {
            lastPushReceivedAt = Date.now();
            lastPushReceivedTitle = notification.title ?? notification.body ?? null;
          }
        );

        if (cancelled) {
          regListener.remove();
          errorListener.remove();
          notifListener.remove();
          recvListener.remove();
          return;
        }

        console.log(`${PUSH_LOG} calling push.register()`);
        await push.register();
        console.log(`${PUSH_LOG} push.register() returned`);

        cleanup = () => {
          regListener.remove();
          errorListener.remove();
          notifListener.remove();
          recvListener.remove();
        };
      } catch (err) {
        console.error(`${PUSH_LOG} setup threw`, err);
      } finally {
        inFlightRef.current = false;
      }
    })();

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [user, requestPermission]);
}

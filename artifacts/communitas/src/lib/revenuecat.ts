/**
 * RevenueCat initialization and helper utilities.
 *
 * The appUserId is always String(userId) — matching the server-side
 * rcAppUserId() convention in billing.ts. Call initRevenueCat(user.id.toString())
 * after login to bind the RC customer record to the authenticated user.
 *
 * The SDK import is intentionally dynamic so the web/mobile Vite build does
 * not attempt to statically resolve the native-only package at bundle time.
 */

import { Capacitor } from "@capacitor/core";

export const RC_ENTITLEMENT = "membership";

/** Lazily load the native SDK — never imported at bundle time on web. */
async function getSDK() {
  return import("@revenuecat/purchases-capacitor");
}

/** Returns the Purchases singleton for callers that need direct SDK access. */
export async function getPurchases() {
  return (await getSDK()).Purchases;
}

function getRcApiKey(): string | null {
  const platform = Capacitor.getPlatform();
  if (platform === "ios") {
    return import.meta.env.VITE_REVENUECAT_IOS_API_KEY ?? null;
  }
  if (platform === "android") {
    return import.meta.env.VITE_REVENUECAT_ANDROID_API_KEY ?? null;
  }
  return import.meta.env.VITE_REVENUECAT_TEST_API_KEY ?? null;
}

/**
 * Single promise that resolves once configure() has completed.
 * All callers await this — subsequent invocations reuse the same promise.
 */
let configurePromise: Promise<void> | null = null;

/**
 * Serialised logIn queue. Each call appends itself to the tail so that
 * concurrent callers (e.g. RcSetup re-rendering at the same time as
 * handleNativePurchase) never send overlapping logIn requests to the SDK,
 * which was causing getOfferings() to hang indefinitely.
 */
let loginQueue: Promise<void> = Promise.resolve();

/**
 * Waits for all pending initRevenueCat calls to drain before returning.
 * Call this immediately before getOfferings() / purchasePackage() to ensure
 * no concurrent logIn is still in flight that could invalidate the SDK state.
 */
export async function waitForPendingInit(): Promise<void> {
  await loginQueue;
}

/**
 * Configure the RevenueCat SDK and optionally identify the user.
 * Safe to call multiple times — configure() is only ever invoked once.
 * Concurrent logIn calls are serialised through loginQueue so the RC
 * SDK never receives two identify requests simultaneously.
 *
 * @param userId The authenticated user's numeric ID as a string,
 *               or undefined to configure without identifying.
 */
export async function initRevenueCat(userId?: string): Promise<void> {
  const apiKey = getRcApiKey();
  if (!apiKey) {
    console.warn("[RevenueCat] No API key for platform:", Capacitor.getPlatform());
    return;
  }

  const { Purchases, LOG_LEVEL } = await getSDK();

  // Configure exactly once — all concurrent callers await the same promise.
  if (!configurePromise) {
    configurePromise = (async () => {
      await Purchases.configure({ apiKey });
      if (import.meta.env.DEV) {
        await Purchases.setLogLevel({ level: LOG_LEVEL.DEBUG });
      }
    })();
  }
  await configurePromise;

  if (!userId) return;

  // Serialise logIn: wait for any in-flight logIn to finish, then run ours.
  const prev = loginQueue;
  let resolveLogin!: () => void;
  loginQueue = new Promise<void>((r) => { resolveLogin = r; });

  try {
    await prev;
    await Promise.race([
      Purchases.logIn({ appUserID: userId }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("logIn timed out")), 8000),
      ),
    ]);
  } catch (err) {
    console.warn("[RevenueCat] logIn failed or timed out:", err);
  } finally {
    resolveLogin();
  }
}

/**
 * Returns true if the 'membership' entitlement is currently active
 * for the identified customer.
 */
export async function hasActiveEntitlement(): Promise<boolean> {
  try {
    const { Purchases } = await getSDK();
    const { customerInfo } = await Purchases.getCustomerInfo();
    return !!customerInfo.entitlements.active[RC_ENTITLEMENT];
  } catch (err) {
    console.warn("[RevenueCat] getCustomerInfo failed:", err);
    return false;
  }
}

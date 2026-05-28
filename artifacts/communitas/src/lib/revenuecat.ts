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

/** Cached promise for the native SDK module — created once, reused on all calls. */
let sdkPromise: Promise<typeof import("@revenuecat/purchases-capacitor")> | null = null;

/**
 * Synchronous reference to the Purchases class, set once initRevenueCat()
 * has completed. Callers that need Purchases during a user interaction
 * (e.g. the purchase flow) use getPurchasesSync() to avoid any async/await
 * scheduling in the WKWebView microtask queue, which can hang indefinitely
 * when called from a touch-event handler on iOS.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _purchases: any = null;

/**
 * Lazily load the native SDK — never imported at bundle time on web.
 * The Promise is cached after the first call so subsequent imports return
 * immediately from the same resolved Promise rather than triggering a new
 * dynamic import in the WKWebView, which can hang on iOS.
 */
function getSDK(): Promise<typeof import("@revenuecat/purchases-capacitor")> {
  if (!sdkPromise) {
    sdkPromise = import("@revenuecat/purchases-capacitor");
  }
  return sdkPromise;
}

/**
 * Returns the Purchases class synchronously.
 * Only available after initRevenueCat() has been called at least once.
 * Returns null if the SDK has not been initialised yet.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getPurchasesSync(): any {
  return _purchases;
}

/** Returns the Purchases singleton for callers that need direct SDK access. */
export async function getPurchases() {
  if (_purchases) return _purchases;
  const sdk = await getSDK();
  _purchases = sdk.Purchases;
  return _purchases;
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
 * Configure the RevenueCat SDK and optionally identify the user.
 * Safe to call multiple times — configure() is only ever invoked once.
 *
 * setLogLevel is called before configure so the SDK's own initialisation
 * messages appear in the verbose output (RevenueCat's recommendation).
 *
 * No login serialisation queue — login() is deferred until after
 * purchasePackage() completes, so RcSetup never fires a competing
 * initRevenueCat during the purchase window.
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

  // Cache synchronously so getPurchasesSync() works in touch-event handlers.
  _purchases = Purchases;

  // Configure exactly once — all concurrent callers await the same promise.
  if (!configurePromise) {
    configurePromise = (async () => {
      if (import.meta.env.DEV) {
        await Purchases.setLogLevel({ level: LOG_LEVEL.DEBUG });
      }
      await Purchases.configure({ apiKey });
    })();
  }
  await configurePromise;

  if (!userId) return;

  try {
    await Purchases.logIn({ appUserID: userId });
  } catch (err) {
    console.warn("[RevenueCat] logIn failed:", err);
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

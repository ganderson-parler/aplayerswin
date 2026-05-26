/**
 * Restore Purchases helper for iOS / Android in-app subscriptions
 * (App Review 3.1.1 / 3.1.2). On non-native runtimes this is a no-op
 * (returns `unavailable: true`) so the button can stay rendered for
 * the screenshot capture script.
 *
 * Uses the RevenueCat Capacitor SDK — CdvPurchase has been removed.
 */

import { isNativePlatform } from "./capacitor";
import { billingApi } from "./billing-api";

export interface RestoreResult {
  /** Number of subscriptions restored and verified with the backend. */
  restoredCount: number;
  /** Runtime cannot perform a restore (web or missing SDK configuration). */
  unavailable: boolean;
  /**
   * Last error raised during the restore flow. A non-null `lastError`
   * with `restoredCount === 0` means the restore was attempted but failed —
   * surface it to the user instead of the neutral "no purchases found" copy.
   */
  lastError?: string;
}

/**
 * Restore previous RevenueCat purchases for the authenticated user.
 *
 * The `plans` parameter is kept for API compatibility with existing callers
 * but is no longer used — RevenueCat manages product resolution internally.
 *
 * Flow:
 * 1. Calls Purchases.restorePurchases() which contacts the App Store / Play Store.
 * 2. If the 'membership' entitlement is active on the returned customerInfo,
 *    calls POST /billing/iap/revenuecat/verify to sync the subscription with
 *    our backend.
 * 3. Returns a RestoreResult compatible with the existing checkout UI.
 */
export async function restoreIapPurchases(
  _plans?: unknown[],
): Promise<RestoreResult> {
  if (!isNativePlatform) {
    return { restoredCount: 0, unavailable: true };
  }

  try {
    const { getPurchases, RC_ENTITLEMENT } = await import("./revenuecat");
    const Purchases = await getPurchases();

    const { customerInfo } = await Purchases.restorePurchases();

    const hasActive = !!customerInfo.entitlements.active[RC_ENTITLEMENT];
    if (!hasActive) {
      return { restoredCount: 0, unavailable: false };
    }

    await billingApi.verifyRevenueCatIap();

    return { restoredCount: 1, unavailable: false };
  } catch (err) {
    const lastError = err instanceof Error ? err.message : String(err);
    console.warn("[RestoreIAP] restore failed:", err);
    return { restoredCount: 0, unavailable: false, lastError };
  }
}

/**
 * Restore Purchases helper for iOS / Android in-app subscriptions
 * (App Review 3.1.1 / 3.1.2). On non-native runtimes this is a no-op
 * (returns `unavailable: true`) so the button can stay rendered for
 * the screenshot capture script.
 */

import { isAndroid, isIOS, isNativePlatform } from "./capacitor";
import { billingApi } from "./billing-api";

interface RestoreablePlan {
  appleProductIdMonthly?: string | null;
  appleProductIdAnnual?: string | null;
  googleProductIdMonthly?: string | null;
  googleProductIdAnnual?: string | null;
}

export interface RestoreResult {
  /** Number of receipts forwarded to the server and successfully verified. */
  restoredCount: number;
  /** Runtime cannot perform a restore (web, missing plugin, no IAP product IDs). */
  unavailable: boolean;
  /**
   * Last error raised while verifying a receipt. A non-null `lastError`
   * with `restoredCount === 0` means StoreKit returned receipts but the
   * backend rejected every one of them — surface it to the user instead
   * of the neutral "no purchases found" copy.
   */
  lastError?: string;
}

// Minimal local typing for the subset of cordova-plugin-purchase we use.
// The plugin ships its own .d.ts but it's not always in the workspace
// resolution path on web builds, and we only need a few fields here.
interface CdvNativePurchase {
  transactionIdentifier?: string;
  originalTransactionId?: string;
  purchaseToken?: string;
  orderId?: string;
}

interface CdvTransaction {
  transactionId?: string;
  purchaseToken?: string;
  products?: Array<{ id: string }>;
  nativePurchase?: CdvNativePurchase;
  finish?: () => Promise<void> | void;
}

interface CdvWhenChain {
  approved(cb: (txn: CdvTransaction) => void | Promise<void>): CdvWhenChain;
}

interface CdvProductRegistration {
  id: string;
  type: string;
  platform: string;
}

interface CdvIError {
  code?: number | string;
  message?: string;
}

interface CdvStoreInitOption {
  platform: string;
  options?: { needAppReceipt?: boolean };
}

interface CdvStore {
  register(products: CdvProductRegistration[]): void;
  initialize(platforms: Array<string | CdvStoreInitOption>): Promise<void>;
  when(): CdvWhenChain;
  restorePurchases(): Promise<CdvIError | undefined | void>;
  finish?(txn: CdvTransaction): Promise<void> | void;
  off?(handler: (txn: CdvTransaction) => void | Promise<void>): void;
}

interface CdvPurchaseGlobal {
  store: CdvStore;
  Platform: { APPLE_APPSTORE: string; GOOGLE_PLAY: string };
  ProductType: { PAID_SUBSCRIPTION: string };
}

export async function restoreIapPurchases(
  plans: RestoreablePlan[],
): Promise<RestoreResult> {
  if (!isNativePlatform || (!isIOS && !isAndroid)) {
    return { restoredCount: 0, unavailable: true };
  }

  const cdv = (window as unknown as { CdvPurchase?: CdvPurchaseGlobal })
    .CdvPurchase;
  if (!cdv?.store) {
    return { restoredCount: 0, unavailable: true };
  }

  const store = cdv.store;
  const platform = isIOS ? cdv.Platform.APPLE_APPSTORE : cdv.Platform.GOOGLE_PLAY;

  const productIds = new Set<string>();
  for (const p of plans) {
    if (isIOS) {
      if (p.appleProductIdMonthly) productIds.add(p.appleProductIdMonthly);
      if (p.appleProductIdAnnual) productIds.add(p.appleProductIdAnnual);
    } else {
      if (p.googleProductIdMonthly) productIds.add(p.googleProductIdMonthly);
      if (p.googleProductIdAnnual) productIds.add(p.googleProductIdAnnual);
    }
  }

  if (productIds.size === 0) {
    return { restoredCount: 0, unavailable: true };
  }

  store.register(
    Array.from(productIds).map((id) => ({
      id,
      type: cdv.ProductType.PAID_SUBSCRIPTION,
      platform,
    })),
  );

  try {
    await store.initialize(
      isIOS
        ? [{ platform, options: { needAppReceipt: false } }]
        : [platform],
    );
  } catch (err) {
    console.warn("restoreIapPurchases: store.initialize failed", err);
  }

  let restoredCount = 0;
  let lastError: string | undefined;
  const pendingVerifications: Promise<void>[] = [];

  // cordova-plugin-purchase fires `.approved()` with a Transaction
  // (not a Receipt). Verify against the backend, then finish the
  // transaction so StoreKit/Play stops re-delivering it. We track each
  // verification promise so we can await them all instead of relying
  // on a fixed sleep — backend verify can be slow.
  const verifyOne = async (txn: CdvTransaction): Promise<void> => {
    try {
      if (!txn) return;
      const productId =
        txn.products?.[0]?.id ?? Array.from(productIds)[0];
      if (!productId) return;

      if (isIOS) {
        const txId =
          txn.transactionId
          ?? txn.nativePurchase?.transactionIdentifier
          ?? txn.nativePurchase?.originalTransactionId;
        if (!txId) return;
        await billingApi.verifyAppleIap({ transactionId: txId, productId });
      } else {
        const token =
          txn.purchaseToken ?? txn.nativePurchase?.purchaseToken;
        if (!token) return;
        await billingApi.verifyGoogleIap({
          purchaseToken: token,
          productId,
          orderId: txn.nativePurchase?.orderId,
        });
      }

      try {
        if (typeof txn.finish === "function") {
          await txn.finish();
        } else if (typeof store.finish === "function") {
          await store.finish(txn);
        }
      } catch {
        /* finish is best-effort; verify is the source of truth */
      }
      restoredCount += 1;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      console.warn("restoreIapPurchases: verify failed for transaction", err);
    }
  };

  const handler = (txn: CdvTransaction) => {
    pendingVerifications.push(verifyOne(txn));
  };

  store.when().approved(handler);

  try {
    const restoreErr = await store.restorePurchases();
    if (restoreErr && typeof restoreErr === "object" && "message" in restoreErr) {
      lastError = (restoreErr as CdvIError).message ?? String(restoreErr);
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    console.warn("restoreIapPurchases: store.restorePurchases() failed", err);
  }

  // Brief settle window for any approved callbacks that fire after
  // restorePurchases resolves, then await every queued verification.
  await new Promise<void>((resolve) => setTimeout(resolve, 500));
  await Promise.allSettled(pendingVerifications);

  try {
    if (typeof store.off === "function") {
      store.off(handler);
    }
  } catch {
    /* listener cleanup is best-effort */
  }

  return { restoredCount, unavailable: false, lastError };
}

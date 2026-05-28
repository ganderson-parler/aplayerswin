import { getApiBaseUrl } from "./capacitor";
import { assertArray, assertPaginatedList, type PaginatedList } from "./api-shape";

const TOKEN_KEY = "lns_auth_token";

export class BillingApiError extends Error {
  status: number;
  retryable: boolean;
  constructor(message: string, status: number, retryable: boolean) {
    super(message);
    this.name = "BillingApiError";
    this.status = status;
    this.retryable = retryable;
  }
}

async function request(path: string, options: RequestInit = {}) {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers: Record<string, string> = {
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (options.body) headers["Content-Type"] = "application/json";

  const url = `${getApiBaseUrl()}api${path}`;
  console.log("[billing-api]", options.method || "GET", url, "token=", !!token);
  const res = await fetch(url, { ...options, headers });
  console.log("[billing-api] response", res.status, res.url);
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    console.error("[billing-api] non-JSON response (", res.status, "):", text.slice(0, 300));
    throw new BillingApiError(`Server error ${res.status} — endpoint may not be deployed`, res.status, false);
  }
  if (!res.ok) {
    throw new BillingApiError(
      json.error || "Request failed",
      res.status,
      !!json.retryable,
    );
  }
  return json.data;
}

async function requestList<T = any>(path: string, options: RequestInit = {}): Promise<T[]> {
  const data = await request(path, options);
  return assertArray<T>(data, path);
}

export const billingApi = {
  getConfig: () => request("/billing/config"),
  listPlans: () => requestList("/billing/plans"),
  getSubscription: () => request("/billing/subscription"),
  checkout: (data: { planId: number; interval: string; successUrl?: string; cancelUrl?: string }) =>
    request("/billing/checkout", { method: "POST", body: JSON.stringify(data) }),

  createPortalSession: (): Promise<{ url: string }> =>
    request("/billing/portal-session", { method: "POST" }),

  cancelSubscription: (): Promise<{ cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null }> =>
    request("/billing/cancel", { method: "POST" }),

  resumeSubscription: (): Promise<{ cancelAtPeriodEnd: boolean; status: string }> =>
    request("/billing/resume", { method: "POST" }),

  getIapHealth: () => request("/admin/iap/health"),

  checkoutIntent: (data: {
    planId: number;
    interval: string;
    email?: string;
    password?: string;
    firstName?: string;
    lastName?: string;
    phone?: string;
    // Sent on new-account checkouts only; omitted on logged-in upgrades.
    acceptedCodeOfConductVersion?: string;
    acceptedTermsVersion?: string;
    acceptedPrivacyVersion?: string;
  }) => request("/billing/checkout-intent", { method: "POST", body: JSON.stringify(data) }),

  checkoutConfirm: (data: {
    subscriptionId: string;
    checkoutToken: string;
  }) => request("/billing/checkout-confirm", { method: "POST", body: JSON.stringify(data) }),

  adminListPlans: () => requestList("/admin/plans"),
  adminGetPlan: (id: number) => request(`/admin/plans/${id}`),
  adminCreatePlan: (data: Record<string, unknown>) =>
    request("/admin/plans", { method: "POST", body: JSON.stringify(data) }),
  adminUpdatePlan: (id: number, data: Record<string, unknown>) =>
    request(`/admin/plans/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  adminDeletePlan: (id: number) =>
    request(`/admin/plans/${id}`, { method: "DELETE" }),
  adminSyncStripe: (id: number) =>
    request(`/admin/plans/${id}/sync-stripe`, { method: "POST" }),

  verifyRevenueCatIap: () =>
    request("/billing/iap/revenuecat/verify", { method: "POST" }),
};

export const referralApi = {
  getMyReferral: () => request("/referral/me"),
  getLeaderboard: () => request("/referral/leaderboard"),

  adminGetSettings: () => request("/admin/referral/settings"),
  adminUpdateSettings: (data: Record<string, unknown>) =>
    request("/admin/referral/settings", { method: "PATCH", body: JSON.stringify(data) }),
  adminGetStats: () => request("/admin/referral/stats"),
  adminGetLedger: async (params?: { status?: string; cursor?: string }): Promise<PaginatedList<any>> => {
    const token = localStorage.getItem(TOKEN_KEY);
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.cursor) qs.set("cursor", params.cursor);
    const q = qs.toString();
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const path = `/admin/referral/ledger${q ? `?${q}` : ""}`;
    const res = await fetch(`${getApiBaseUrl()}api${path}`, { headers });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Request failed");
    return assertPaginatedList(json, path);
  },
};

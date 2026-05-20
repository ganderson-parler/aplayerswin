import { getApiBaseUrl } from "./capacitor";
import { LEGAL_FALLBACK, type LegalKind, type LegalDoc } from "./legal-fallback";

const TOKEN_KEY = "lns_auth_token";

function getHeaders(): Record<string, string> {
  const token = localStorage.getItem(TOKEN_KEY);
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${getApiBaseUrl()}api${path}`, {
    method,
    headers: getHeaders(),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!res.ok) {
    // Build a short, user-safe error message. When the API is down or
    // unreachable, the workspace proxy returns an HTML 404 page; without
    // this guard we used to throw the entire HTML document as the error
    // message, which then rendered as a massive red error blob inside any
    // toast or error banner. Now we only surface JSON `{ error }` strings
    // verbatim and replace any non-JSON body with a short status-aware
    // message.
    const apiError =
      json && typeof json === "object" && "error" in (json as Record<string, unknown>)
        ? String((json as { error: unknown }).error)
        : null;
    const msg = apiError ?? statusFallbackMessage(res.status);
    const err = new Error(msg) as Error & { status?: number; data?: unknown };
    err.status = res.status;
    err.data = json;
    throw err;
  }
  return (json as { data?: T })?.data !== undefined ? (json as { data: T }).data : (json as T);
}

function statusFallbackMessage(status: number): string {
  if (status === 401) return "You need to sign in to do that.";
  if (status === 403) return "You don't have permission to do that.";
  if (status === 404) return "That isn't available right now. The server may be restarting — please try again in a moment.";
  if (status >= 500) return "The server hit an error. Please try again in a moment.";
  return `Request failed (${status})`;
}

export interface BlockedUser {
  id: number;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  avatarUrl?: string | null;
  blockedAt: string;
}

export interface HiddenItem {
  id: number;
  targetType: "card" | "comment" | "message" | "user";
  targetId: string;
  createdAt: string;
}

export interface ReportPayload {
  targetType: "card" | "comment" | "message" | "user" | "profile";
  targetId: string;
  reason: "spam" | "harassment" | "hate_speech" | "violence" | "sexual_content" | "self_harm" | "impersonation" | "illegal" | "other";
  details?: string;
}

export interface BlockStatus {
  iBlocked: boolean;
  theyBlocked: boolean;
}

export interface ReportResponse {
  ticketCode: string;
  state: string;
}

export interface LegalDocResponse extends LegalDoc {
  publishedAt: string;
}

export interface CodeOfConductStatus {
  needsAcceptance: boolean;
  currentVersion: string | null;
  body?: string;
}

export interface AccountDeletionResponse {
  deleted: true;
  requestedAt: string;
  hardDeleteAfter: string;
  message: string;
}

export interface AccountDeletionStatus {
  deletionRequestedAt: string | null;
  deletedAt: string | null;
  hardDeleteAfter: string | null;
}

export interface LegalVersionListItem {
  version: string;
  publishedAt: string;
  isCurrent: boolean;
}

// Backwards-compatible alias kept so existing imports of CodeOfConductDoc
// (CodeOfConductGate, code-of-conduct page) keep type-checking while we
// migrate everything to LegalDocResponse.
export type CodeOfConductDoc = LegalDocResponse;

export const safetyApi = {
  listBlocks: () => call<BlockedUser[]>("GET", "/safety/blocks"),
  blockUser: (userId: number) =>
    call<{ blocked: true }>("POST", "/safety/blocks", { blockedId: userId }),
  unblockUser: (userId: number) =>
    call<{ blocked: false }>("DELETE", `/safety/blocks/${userId}`),
  getBlockStatus: (userId: number) =>
    call<BlockStatus>("GET", `/safety/blocks/status/${userId}`),

  listHides: () => call<HiddenItem[]>("GET", "/safety/hides"),
  hide: (targetType: HiddenItem["targetType"], targetId: string) =>
    call<{ hidden: true }>("POST", "/safety/hides", { targetType, targetId }),
  unhide: (targetType: HiddenItem["targetType"], targetId: string) =>
    call<{ hidden: false }>("DELETE", "/safety/hides", { targetType, targetId }),

  report: (payload: ReportPayload) => call<ReportResponse>("POST", "/safety/reports", payload),

  // Code of Conduct shims — kept for the in-app CodeOfConductGate dialog
  // that prompts for re-acceptance after a publish. Internally these use
  // the new generalized /api/legal/:kind endpoints.
  getCodeOfConduct: () => legalApi.get("coc"),
  getCodeOfConductStatus: () =>
    call<CodeOfConductStatus>("GET", "/safety/code-of-conduct/status"),
  acceptCodeOfConduct: (version: string) =>
    legalApi.accept("coc", version),

  requestAccountDeletion: (password: string) =>
    call<AccountDeletionResponse>("POST", "/safety/account/delete", {
      password,
      confirmation: "DELETE",
    }),
  cancelAccountDeletion: () =>
    call<{ canceled: boolean }>("POST", "/safety/account/delete/cancel"),
  getAccountDeletionStatus: () =>
    call<AccountDeletionStatus>("GET", "/safety/account/delete/status"),
};

/**
 * Generalized legal-document API client.
 *
 * Public endpoints (`GET /api/legal/:kind`) are unauthenticated reads
 * used to show the current version of each document on the static
 * /legal/* pages and on the Subscribe screen. Acceptance recording
 * (`POST /api/legal/:kind/accept`) is authenticated and used by the
 * in-app re-acceptance dialog when a new version is published.
 *
 * Admin endpoints (`POST /api/admin/legal/:kind`,
 * `GET /api/admin/legal/:kind/versions`) require the admin role and are
 * called from /admin/legal to publish a new version of any document.
 */
export const legalApi = {
  get: (kind: LegalKind) => call<LegalDocResponse | null>("GET", `/legal/${kind}`),
  /**
   * Public read with bundled-fallback. Use this on user-facing surfaces
   * (Subscribe, /legal/*) so a network/server failure never leaves the
   * user staring at a blank screen or a destructive error banner.
   */
  getWithFallback: async (kind: LegalKind): Promise<LegalDocResponse> => {
    try {
      const live = await legalApi.get(kind);
      if (live) return live;
    } catch {
      // fall through to bundled
    }
    const fb = LEGAL_FALLBACK[kind];
    return { version: fb.version, body: fb.body, publishedAt: "" };
  },
  accept: (kind: LegalKind, version: string) =>
    call<{ accepted: true; version: string; kind: LegalKind }>(
      "POST",
      `/legal/${kind}/accept`,
      { version },
    ),
  // Admin-only — list every published version of `kind` newest first.
  adminListVersions: (kind: LegalKind) =>
    call<LegalVersionListItem[]>("GET", `/admin/legal/${kind}/versions`),
  // Admin-only — publish a new version. The server enforces unique
  // (kind, version) and atomically demotes any other current row.
  adminPublish: (kind: LegalKind, payload: { version: string; body: string }) =>
    call<{ kind: LegalKind; version: string; publishedAt: string }>(
      "POST",
      `/admin/legal/${kind}`,
      payload,
    ),
};

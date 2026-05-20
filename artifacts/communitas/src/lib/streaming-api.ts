import { getApiBaseUrl } from "./capacitor";
import { assertPaginatedList, type PaginatedList } from "./api-shape";

const TOKEN_KEY = "lns_auth_token";

async function request(path: string, options: RequestInit = {}) {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers: Record<string, string> = {
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (options.body) headers["Content-Type"] = "application/json";

  const res = await fetch(`${getApiBaseUrl()}api${path}`, { ...options, headers });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Request failed");
  return json.data;
}

export const streamingApi = {
  getStatus: () => request("/streaming/status"),
  getToken: () => request("/streaming/token"),
  startStream: (data: { title: string; topicId?: string }) =>
    request("/streaming/start", { method: "POST", body: JSON.stringify(data) }),
  endStream: () => request("/streaming/end", { method: "POST" }),
  getSessions: async (cursor?: string): Promise<PaginatedList<any>> => {
    const token = localStorage.getItem(TOKEN_KEY);
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const qs = cursor ? `?cursor=${cursor}` : "";
    const path = `/streaming/sessions${qs}`;
    const res = await fetch(`${getApiBaseUrl()}api${path}`, { headers });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Request failed");
    return assertPaginatedList(json, path);
  },
  getBreakoutPeers: () => request("/streaming/breakout/peers"),
  startBreakout: (data: { groupCount: number; method: "random" | "manual"; manualAssignments?: Record<string, string[]> }) =>
    request("/streaming/breakout/start", { method: "POST", body: JSON.stringify(data) }),
  endBreakout: () =>
    request("/streaming/breakout/end", { method: "POST" }),
  getBreakoutStatus: () =>
    request("/streaming/breakout/status"),
  sendBreakoutMessage: (message: string) =>
    request("/streaming/breakout/message", { method: "POST", body: JSON.stringify({ message }) }),
  getSessionBreakouts: (sessionId: number) =>
    request(`/streaming/sessions/${sessionId}/breakouts`),
  getRecordings: async (
    opts: { cursor?: string; q?: string; topic?: string } = {},
  ): Promise<PaginatedList<{
    id: number;
    cardId: string | null;
    startedBy: number | null;
    title: string;
    hostName: string;
    hasRecording: boolean;
    hasTeaserCard: boolean;
    startedAt: string | null;
    endedAt: string | null;
    durationMs: number | null;
    playbackUrl: string;
    summaryText: string | null;
    keyTopics: string[];
    actionItems: string[];
    transcriptText: string | null;
    canRefreshSummary: boolean;
  }>> => {
    const token = localStorage.getItem(TOKEN_KEY);
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const params = new URLSearchParams();
    if (opts.cursor) params.set("cursor", opts.cursor);
    if (opts.q) params.set("q", opts.q);
    if (opts.topic) params.set("topic", opts.topic);
    const qs = params.toString() ? `?${params.toString()}` : "";
    const path = `/streaming/recordings${qs}`;
    const res = await fetch(`${getApiBaseUrl()}api${path}`, { headers });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Request failed");
    return assertPaginatedList(json, path);
  },
  getRecordingTopics: async (): Promise<{ topic: string; count: number }[]> => {
    const token = localStorage.getItem(TOKEN_KEY);
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const res = await fetch(`${getApiBaseUrl()}api/streaming/recordings/topics`, { headers });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Request failed");
    return json.data ?? [];
  },
  refreshRecordingSummary: (sessionId: number, opts?: { force?: boolean }) =>
    request(
      `/streaming/recordings/${sessionId}/refresh-summary${opts?.force ? "?force=1" : ""}`,
      { method: "POST" },
    ),
  deleteRecording: (sessionId: number) =>
    request(`/streaming/recordings/${sessionId}`, { method: "DELETE" }),
  updateRecording: (sessionId: number, data: { title: string }) =>
    request(`/streaming/recordings/${sessionId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  /**
   * Admin-only: manually trigger the recording teaser card for a session that
   * has a recordingUrl but whose feed card was never created (e.g. because the
   * 100ms webhook was delivered to the wrong URL).
   */
  postToFeed: (sessionId: number): Promise<{ posted: boolean; alreadyExisted?: boolean; reason?: string }> =>
    request(`/streaming/recordings/${sessionId}/post-to-feed`, { method: "POST" }),

  /**
   * Admin-only: return recent webhook events received from 100ms.
   * Used to verify the 100ms dashboard webhook URL is correct.
   */
  getWebhookStatus: (): Promise<{
    events: Array<{ type: string; receivedAt: string; hmsSessionId?: string; authenticated: boolean }>;
    webhookUrl: string;
    note: string;
  }> => request("/streaming/webhook/status"),

  /**
   * Build the absolute URL for the recording playback redirect endpoint,
   * including the auth token as a query param so the <video> element (which
   * cannot send custom headers) can authenticate.
   */
  buildPlaybackUrl: (sessionId: number): string => {
    const token = localStorage.getItem(TOKEN_KEY);
    const qs = token ? `?token=${encodeURIComponent(token)}` : "";
    return `${getApiBaseUrl()}api/streaming/recordings/${sessionId}/playback${qs}`;
  },
};

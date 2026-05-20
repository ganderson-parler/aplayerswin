import { useState, useEffect, useCallback } from "react";
import { useToast } from "@/hooks/use-toast";
import { streamingApi } from "@/lib/streaming-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Loader2,
  Radio,
  Settings,
  Clock,
  Users,
  Eye,
  Video,
  Save,
  StopCircle,
  Key,
  Shield,
  Plus,
  X,
  GitBranch,
  Webhook,
  Upload,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";

import { getApiBaseUrl } from "@/lib/capacitor";

const TOKEN_KEY = "lns_auth_token";

async function fetchSettings() {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers: Record<string, string> = {};
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${getApiBaseUrl()}api/admin/settings`, { headers });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Request failed");
  return json.data;
}

async function updateSettings(data: Record<string, unknown>) {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${getApiBaseUrl()}api/admin/settings`, {
    method: "PATCH",
    headers,
    body: JSON.stringify(data),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Request failed");
  return json.data;
}

function formatBreakoutDuration(ms: number | null) {
  if (!ms) return "ongoing";
  const secs = Math.floor(ms / 1000);
  const mins = Math.floor(secs / 60);
  const remainSecs = secs % 60;
  if (mins === 0) return `${remainSecs}s`;
  return `${mins}m ${remainSecs}s`;
}

function formatDuration(ms: number | null) {
  if (!ms) return "—";
  const totalSecs = Math.floor(ms / 1000);
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
}

interface StreamSessionItem {
  id: number;
  hostName?: string;
  hostEmail?: string;
  startedAt: string;
  endedAt: string | null;
  endedBy: "host" | "admin" | "webhook" | "reaper" | "stale_4h" | null;
  peakViewers: number;
  viewerCount: number;
  breakoutCount: number;
}

const ENDED_BY_LABEL: Record<NonNullable<StreamSessionItem["endedBy"]>, string> = {
  host: "Host",
  admin: "Admin",
  webhook: "100ms webhook",
  reaper: "Auto (reaper)",
  stale_4h: "Auto (4h timeout)",
};

function EndedByBadge({ endedBy }: { endedBy: StreamSessionItem["endedBy"] }) {
  if (!endedBy) return null;
  const auto = endedBy === "reaper" || endedBy === "stale_4h";
  return (
    <Badge
      variant="outline"
      className={
        auto
          ? "border-amber-300 text-amber-700 bg-amber-50 dark:bg-amber-950/20"
          : "border-border text-muted-foreground"
      }
      title={
        auto
          ? "Closed automatically — 100ms webhook may not be configured."
          : `Ended by ${ENDED_BY_LABEL[endedBy]}`
      }
    >
      {ENDED_BY_LABEL[endedBy]}
    </Badge>
  );
}

interface BreakoutEventItem {
  id: number;
  groupCount: number;
  groupSizes: Record<string, number>;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
}

function SessionHistory({ sessions, sessionsLoading }: { sessions: StreamSessionItem[]; sessionsLoading: boolean }) {
  const [expandedSession, setExpandedSession] = useState<number | null>(null);
  const [breakoutEvents, setBreakoutEvents] = useState<Record<number, BreakoutEventItem[]>>({});
  const [loadingBreakouts, setLoadingBreakouts] = useState<number | null>(null);

  const toggleSession = async (sessionId: number) => {
    if (expandedSession === sessionId) {
      setExpandedSession(null);
      return;
    }
    setExpandedSession(sessionId);
    if (!breakoutEvents[sessionId]) {
      setLoadingBreakouts(sessionId);
      try {
        const data = await streamingApi.getSessionBreakouts(sessionId);
        setBreakoutEvents((prev) => ({ ...prev, [sessionId]: data }));
      } catch {
        setBreakoutEvents((prev) => ({ ...prev, [sessionId]: [] }));
      } finally {
        setLoadingBreakouts(null);
      }
    }
  };

  return (
    <Card>
      <div className="p-6 border-b border-border bg-muted/50 flex items-center gap-3">
        <Clock className="w-5 h-5 text-primary" />
        <h2 className="text-lg font-medium text-foreground">
          Stream Sessions
        </h2>
      </div>
      <CardContent className="p-6">
        {sessionsLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="w-6 h-6 animate-spin text-primary/50" />
          </div>
        ) : sessions.length === 0 ? (
          <p className="text-center text-muted-foreground py-8">
            No stream sessions yet.
          </p>
        ) : (
          <div className="space-y-3">
            {sessions.map((s) => (
              <div key={s.id} className="border border-border rounded-lg overflow-hidden">
                <div
                  className="flex items-center justify-between p-4 cursor-pointer hover:bg-muted/30 transition-colors"
                  onClick={() => s.breakoutCount > 0 ? toggleSession(s.id) : undefined}
                >
                  <div className="flex items-center gap-4">
                    <div>
                      <p className="font-medium text-foreground">
                        {s.hostName || s.hostEmail || "Unknown"}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {new Date(s.startedAt).toLocaleString()}
                        {s.endedAt && (
                          <>
                            {" → "}
                            {new Date(s.endedAt).toLocaleString()}
                          </>
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-4 text-sm text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Eye className="w-4 h-4" /> {s.peakViewers} peak
                    </span>
                    <span className="flex items-center gap-1">
                      <Users className="w-4 h-4" /> {s.viewerCount}
                    </span>
                    {s.breakoutCount > 0 && (
                      <span className="flex items-center gap-1 text-primary">
                        <GitBranch className="w-4 h-4" /> {s.breakoutCount} breakout{s.breakoutCount !== 1 ? "s" : ""}
                        <span className="text-xs">{expandedSession === s.id ? "▲" : "▼"}</span>
                      </span>
                    )}
                    {!s.endedAt ? (
                      <Badge className="bg-red-100 text-red-700">Live</Badge>
                    ) : (
                      <>
                        <Badge variant="secondary">Ended</Badge>
                        <EndedByBadge endedBy={s.endedBy} />
                      </>
                    )}
                  </div>
                </div>
                {expandedSession === s.id && (
                  <div className="border-t border-border bg-muted/20 p-4">
                    {loadingBreakouts === s.id ? (
                      <div className="flex justify-center py-4">
                        <Loader2 className="w-4 h-4 animate-spin text-primary/50" />
                      </div>
                    ) : (breakoutEvents[s.id] || []).length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-2">
                        No breakout event details available.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                          Breakout Events
                        </p>
                        {(breakoutEvents[s.id] || []).map((b, idx) => (
                          <div key={b.id} className="bg-background rounded-lg p-3 border border-border">
                            <div className="flex items-center justify-between mb-2">
                              <span className="text-sm font-medium text-foreground">
                                Breakout #{idx + 1}
                              </span>
                              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                                <span>{b.groupCount} groups</span>
                                <span>{formatBreakoutDuration(b.durationMs)}</span>
                                {b.endedAt ? (
                                  <Badge variant="secondary" className="text-xs">Ended</Badge>
                                ) : (
                                  <Badge className="bg-green-100 text-green-700 text-xs">Active</Badge>
                                )}
                              </div>
                            </div>
                            <div className="flex gap-2 flex-wrap">
                              {Object.entries(b.groupSizes as Record<string, number>).map(([group, size]) => (
                                <div key={group} className="flex items-center gap-1 text-xs bg-muted px-2 py-1 rounded">
                                  <span className="capitalize text-muted-foreground">{group.replace("-", " ")}</span>
                                  <span className="font-medium text-foreground">{size}</span>
                                </div>
                              ))}
                            </div>
                            <p className="text-xs text-muted-foreground mt-1">
                              {new Date(b.startedAt).toLocaleTimeString()}
                              {b.endedAt && ` → ${new Date(b.endedAt).toLocaleTimeString()}`}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface RecordingItem {
  id: number;
  title: string;
  hostName: string;
  hasRecording: boolean;
  hasTeaserCard: boolean;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
}

function RecordingsTab() {
  const { toast } = useToast();
  const [recordings, setRecordings] = useState<RecordingItem[]>([]);
  const [recordingsLoading, setRecordingsLoading] = useState(true);
  const [postingId, setPostingId] = useState<number | null>(null);
  const [webhookStatus, setWebhookStatus] = useState<{
    events: Array<{ type: string; receivedAt: string; hmsSessionId?: string; authenticated: boolean }>;
    webhookUrl: string;
    note: string;
  } | null>(null);
  const [webhookLoading, setWebhookLoading] = useState(true);

  const load = useCallback(async () => {
    setRecordingsLoading(true);
    try {
      const data = await streamingApi.getRecordings({ cursor: undefined });
      setRecordings(data.data as RecordingItem[]);
    } catch {
    } finally {
      setRecordingsLoading(false);
    }
  }, []);

  const loadWebhookStatus = useCallback(async () => {
    setWebhookLoading(true);
    try {
      const data = await streamingApi.getWebhookStatus();
      setWebhookStatus(data);
    } catch {
    } finally {
      setWebhookLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    loadWebhookStatus();
  }, [load, loadWebhookStatus]);

  const handlePostToFeed = async (sessionId: number) => {
    setPostingId(sessionId);
    try {
      const result = await streamingApi.postToFeed(sessionId);
      if (!result.posted) {
        toast({ variant: "destructive", description: result.reason || "Could not post to feed." });
      } else if (result.alreadyExisted) {
        toast({ description: "Recording card already exists in the feed." });
      } else {
        toast({ description: "Recording posted to feed successfully." });
        setRecordings((prev) =>
          prev.map((r) => (r.id === sessionId ? { ...r, hasTeaserCard: true } : r)),
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to post to feed";
      toast({ variant: "destructive", description: msg });
    } finally {
      setPostingId(null);
    }
  };

  const hasRecentEvents = webhookStatus && webhookStatus.events.length > 0;

  return (
    <div className="space-y-4">
      {/* Webhook diagnostics */}
      <Card>
        <div className="p-6 border-b border-border bg-muted/50 flex items-center gap-3">
          <Webhook className="w-5 h-5 text-primary" />
          <h2 className="text-lg font-medium text-foreground">100ms Webhook Status</h2>
          {webhookLoading ? (
            <Loader2 className="w-4 h-4 animate-spin ml-auto text-muted-foreground" />
          ) : hasRecentEvents ? (
            <Badge className="bg-green-100 text-green-700 ml-auto flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" /> Receiving events
            </Badge>
          ) : (
            <Badge variant="outline" className="border-amber-300 text-amber-700 bg-amber-50 ml-auto flex items-center gap-1">
              <AlertCircle className="w-3 h-3" /> No events yet
            </Badge>
          )}
        </div>
        <CardContent className="p-6 space-y-4">
          {webhookStatus && (
            <>
              <div className="rounded-lg bg-muted p-3">
                <p className="text-xs font-medium text-muted-foreground mb-1">Expected webhook URL</p>
                <p className="font-mono text-sm text-foreground break-all">{webhookStatus.webhookUrl}</p>
              </div>
              <p className="text-sm text-muted-foreground">{webhookStatus.note}</p>
              {webhookStatus.events.length === 0 ? (
                <p className="text-sm text-amber-700 dark:text-amber-400">
                  No webhook events have been received since the last server restart. Check that the
                  100ms dashboard webhook URL matches the URL above and that
                  <code className="mx-1 px-1 rounded bg-muted text-xs">HMS_WEBHOOK_SECRET</code>
                  matches the token configured in your 100ms template.
                </p>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                    Recent events (most recent first)
                  </p>
                  {webhookStatus.events.map((ev, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between text-sm border border-border rounded-lg px-3 py-2 bg-background"
                    >
                      <span className="font-mono text-foreground">{ev.type}</span>
                      <div className="flex items-center gap-3 text-muted-foreground text-xs">
                        {ev.hmsSessionId && (
                          <span className="hidden sm:block truncate max-w-[160px]" title={ev.hmsSessionId}>
                            {ev.hmsSessionId.slice(0, 8)}…
                          </span>
                        )}
                        <span>{new Date(ev.receivedAt).toLocaleTimeString()}</span>
                        <Badge
                          variant="outline"
                          className={ev.authenticated ? "border-green-400 text-green-700" : "border-red-400 text-red-700"}
                        >
                          {ev.authenticated ? "auth ✓" : "unauth"}
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Recordings list */}
      <Card>
        <div className="p-6 border-b border-border bg-muted/50 flex items-center gap-3">
          <Video className="w-5 h-5 text-primary" />
          <h2 className="text-lg font-medium text-foreground">Past Recordings</h2>
          <Button variant="ghost" size="sm" onClick={load} className="ml-auto text-muted-foreground">
            Refresh
          </Button>
        </div>
        <CardContent className="p-6">
          {recordingsLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-primary/50" />
            </div>
          ) : recordings.length === 0 ? (
            <p className="text-center text-muted-foreground py-8">No recordings yet.</p>
          ) : (
            <div className="space-y-3">
              {recordings.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between border border-border rounded-lg p-4 gap-4"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-foreground truncate">{r.title}</p>
                    <p className="text-sm text-muted-foreground">
                      {r.hostName}
                      {r.startedAt && ` · ${new Date(r.startedAt).toLocaleDateString()}`}
                      {r.durationMs !== null && ` · ${formatDuration(r.durationMs)}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {r.hasRecording ? (
                      r.hasTeaserCard ? (
                        <Badge className="bg-green-100 text-green-700 flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" /> In feed
                        </Badge>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handlePostToFeed(r.id)}
                          disabled={postingId === r.id}
                        >
                          {postingId === r.id ? (
                            <Loader2 className="w-4 h-4 animate-spin mr-1" />
                          ) : (
                            <Upload className="w-4 h-4 mr-1" />
                          )}
                          Post to feed
                        </Button>
                      )
                    ) : (
                      <Badge variant="secondary">No recording</Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

type TabType = "config" | "sessions" | "recordings";

export default function AdminStreamingPage() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabType>("config");

  const [hmsRoomCodeHost, setHmsRoomCodeHost] = useState("");
  const [hmsRoomCodeGuest, setHmsRoomCodeGuest] = useState("");
  const [hmsBreakoutRoomCodes, setHmsBreakoutRoomCodes] = useState<string[]>([]);
  const [hmsAccessKey, setHmsAccessKey] = useState("");
  const [hmsSecret, setHmsSecret] = useState("");
  const [hmsRoomId, setHmsRoomId] = useState("");
  const [hmsTemplateId, setHmsTemplateId] = useState("");
  const [saving, setSaving] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [sessions, setSessions] = useState<StreamSessionItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [liveStatus, setLiveStatus] = useState<{ isLive: boolean; session: { title?: string; startedAt?: string; hostName?: string; hostEmail?: string; viewerCount?: number } | null } | null>(null);

  const loadSettings = useCallback(async () => {
    try {
      const data = await fetchSettings();
      setHmsRoomCodeHost(data.hmsRoomCodeHost || "");
      setHmsRoomCodeGuest(data.hmsRoomCodeGuest || "");
      setHmsBreakoutRoomCodes(data.hmsBreakoutRoomCodes || []);
      setHmsAccessKey(data.hmsAccessKey || "");
      setHmsSecret(data.hmsSecret || "");
      setHmsRoomId(data.hmsRoomId || "");
      setHmsTemplateId(data.hmsTemplateId || "");
      if (data.hmsAccessKey || data.hmsSecret) setShowAdvanced(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to load settings";
      toast({ variant: "destructive", description: msg });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const data = await streamingApi.getSessions();
      setSessions(data.data);
    } catch {
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  const loadLiveStatus = useCallback(async () => {
    try {
      const data = await streamingApi.getStatus();
      setLiveStatus(data);
    } catch {
    }
  }, []);

  useEffect(() => {
    loadSettings();
    loadLiveStatus();
  }, [loadSettings, loadLiveStatus]);

  useEffect(() => {
    if (activeTab === "sessions") loadSessions();
  }, [activeTab, loadSessions]);

  const handleSaveConfig = async () => {
    setSaving(true);
    try {
      await updateSettings({
        hmsRoomCodeHost,
        hmsRoomCodeGuest,
        hmsBreakoutRoomCodes: hmsBreakoutRoomCodes.filter(c => c.trim()),
        hmsAccessKey,
        hmsSecret,
        hmsRoomId,
        hmsTemplateId,
      });
      toast({ description: "Streaming configuration saved." });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to save";
      toast({ variant: "destructive", description: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleEndStream = async () => {
    try {
      await streamingApi.endStream();
      toast({ description: "Stream ended." });
      setLiveStatus({ isLive: false, session: null });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to end stream";
      toast({ variant: "destructive", description: msg });
    }
  };

  const addBreakoutCode = () => {
    if (hmsBreakoutRoomCodes.length >= 6) return;
    setHmsBreakoutRoomCodes([...hmsBreakoutRoomCodes, ""]);
  };

  const updateBreakoutCode = (index: number, value: string) => {
    const updated = [...hmsBreakoutRoomCodes];
    updated[index] = value;
    setHmsBreakoutRoomCodes(updated);
  };

  const removeBreakoutCode = (index: number) => {
    setHmsBreakoutRoomCodes(hmsBreakoutRoomCodes.filter((_, i) => i !== index));
  };

  if (loading) {
    return (
      <div className="flex justify-center p-24">
        <Loader2 className="w-8 h-8 animate-spin text-primary/50" />
      </div>
    );
  }

  const isConfigured = !!(hmsRoomCodeHost && hmsRoomCodeGuest);
  const hasBreakoutCodes = hmsBreakoutRoomCodes.filter(c => c.trim()).length >= 2;

  return (
    <div className="max-w-4xl space-y-6 animate-in fade-in duration-500">
      <header>
        <h1 className="text-3xl font-serif font-bold text-foreground mb-2">
          Live Streaming
        </h1>
        <p className="text-muted-foreground">
          Configure 100ms Prebuilt room codes, breakout rooms, and manage stream sessions.
        </p>
      </header>

      {liveStatus?.isLive && (
        <Card className="border-red-200 bg-red-50 dark:bg-red-950/20">
          <CardContent className="p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-3 h-3 bg-red-500 rounded-full animate-pulse" />
              <div>
                <p className="font-medium text-foreground">Stream is LIVE</p>
                <p className="text-sm text-muted-foreground">
                  Host: {liveStatus.session?.hostName || liveStatus.session?.hostEmail}
                  {" · "}{liveStatus.session?.viewerCount || 0} viewers
                </p>
              </div>
            </div>
            <Button variant="destructive" size="sm" onClick={handleEndStream}>
              <StopCircle className="w-4 h-4 mr-1" /> End Stream
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="flex gap-2 flex-wrap">
        <Button
          variant={activeTab === "config" ? "default" : "outline"}
          size="sm"
          onClick={() => setActiveTab("config")}
        >
          <Settings className="w-4 h-4 mr-1" /> Configuration
        </Button>
        <Button
          variant={activeTab === "sessions" ? "default" : "outline"}
          size="sm"
          onClick={() => setActiveTab("sessions")}
        >
          <Clock className="w-4 h-4 mr-1" /> Session History
        </Button>
        <Button
          variant={activeTab === "recordings" ? "default" : "outline"}
          size="sm"
          onClick={() => setActiveTab("recordings")}
        >
          <Radio className="w-4 h-4 mr-1" /> Recordings
        </Button>
      </div>

      {activeTab === "config" && (
        <div className="space-y-4">
          <Card>
            <div className="p-6 border-b border-border bg-muted/50 flex items-center gap-3">
              <Key className="w-5 h-5 text-primary" />
              <h2 className="text-lg font-medium text-foreground">
                Room Codes
              </h2>
              {isConfigured ? (
                <Badge className="bg-green-100 text-green-700 ml-auto">
                  Configured
                </Badge>
              ) : (
                <Badge variant="secondary" className="ml-auto">
                  Not Configured
                </Badge>
              )}
            </div>
            <CardContent className="p-6 space-y-4">
              <p className="text-sm text-muted-foreground">
                Get room codes from your{" "}
                <a
                  href="https://dashboard.100ms.live"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary underline"
                >
                  100ms Dashboard
                </a>
                . Create a template with host and guest roles, then copy the room codes for each role.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium mb-1 block">
                    Host Room Code
                  </label>
                  <Input
                    value={hmsRoomCodeHost}
                    onChange={(e) => setHmsRoomCodeHost(e.target.value)}
                    placeholder="abc-defg-hij"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    For streamers with go_live permission
                  </p>
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">
                    Guest Room Code
                  </label>
                  <Input
                    value={hmsRoomCodeGuest}
                    onChange={(e) => setHmsRoomCodeGuest(e.target.value)}
                    placeholder="abc-defg-hij"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    For viewers watching the stream
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <div className="p-6 border-b border-border bg-muted/50 flex items-center gap-3">
              <GitBranch className="w-5 h-5 text-primary" />
              <h2 className="text-lg font-medium text-foreground">
                Breakout Room Codes
              </h2>
              {hasBreakoutCodes ? (
                <Badge className="bg-green-100 text-green-700 ml-auto">
                  {hmsBreakoutRoomCodes.filter(c => c.trim()).length} Groups
                </Badge>
              ) : (
                <Badge variant="secondary" className="ml-auto">
                  Not Configured
                </Badge>
              )}
            </div>
            <CardContent className="p-6 space-y-4">
              <p className="text-sm text-muted-foreground">
                Add room codes for breakout roles (breakout-1, breakout-2, etc.) from your 100ms Dashboard.
                Each code maps to a breakout group. You need at least 2 codes to enable breakout rooms.
                Access Key, Secret, and Room ID (in Advanced Settings) are required for breakout functionality.
              </p>
              <div className="space-y-3">
                {hmsBreakoutRoomCodes.map((code, index) => (
                  <div key={`bo-${index}`} className="flex items-center gap-2">
                    <span className="text-sm font-medium text-muted-foreground w-24 shrink-0">
                      Group {index + 1}
                    </span>
                    <Input
                      value={code}
                      onChange={(e) => updateBreakoutCode(index, e.target.value)}
                      placeholder="abc-defg-hij"
                      className="flex-1"
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => removeBreakoutCode(index)}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  </div>
                ))}
                {hmsBreakoutRoomCodes.length < 6 && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={addBreakoutCode}
                  >
                    <Plus className="w-4 h-4 mr-1" /> Add Breakout Group
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <div
              className="p-6 border-b border-border bg-muted/50 flex items-center gap-3 cursor-pointer"
              onClick={() => setShowAdvanced(!showAdvanced)}
            >
              <Shield className="w-5 h-5 text-muted-foreground" />
              <h2 className="text-lg font-medium text-foreground">
                Advanced Settings
              </h2>
              <span className="ml-auto text-muted-foreground text-sm">
                {showAdvanced ? "▲ Hide" : "▼ Show"}
              </span>
            </div>
            {showAdvanced && (
              <CardContent className="p-6 space-y-4">
                <p className="text-sm text-muted-foreground">
                  Access Key, Secret, and Room ID are required for breakout rooms (server-side peer role changes)
                  and webhook signature verification.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium mb-1 block">
                      Access Key
                    </label>
                    <Input
                      value={hmsAccessKey}
                      onChange={(e) => setHmsAccessKey(e.target.value)}
                      placeholder="HMS Access Key"
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium mb-1 block">
                      Secret
                    </label>
                    <Input
                      type="password"
                      value={hmsSecret}
                      onChange={(e) => setHmsSecret(e.target.value)}
                      placeholder="HMS Secret"
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium mb-1 block">
                      Room ID
                    </label>
                    <Input
                      value={hmsRoomId}
                      onChange={(e) => setHmsRoomId(e.target.value)}
                      placeholder="HMS Room ID"
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium mb-1 block">
                      Template ID
                    </label>
                    <Input
                      value={hmsTemplateId}
                      onChange={(e) => setHmsTemplateId(e.target.value)}
                      placeholder="HMS Template ID"
                    />
                  </div>
                </div>
              </CardContent>
            )}
          </Card>

          <div className="flex justify-end">
            <Button onClick={handleSaveConfig} disabled={saving}>
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : (
                <Save className="w-4 h-4 mr-2" />
              )}
              Save Configuration
            </Button>
          </div>
        </div>
      )}

      {activeTab === "sessions" && (
        <SessionHistory
          sessions={sessions}
          sessionsLoading={sessionsLoading}
        />
      )}

      {activeTab === "recordings" && <RecordingsTab />}
    </div>
  );
}

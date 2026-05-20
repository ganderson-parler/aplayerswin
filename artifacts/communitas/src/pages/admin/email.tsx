import { useState, useEffect, useCallback } from "react";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Loader2,
  Mail,
  BarChart3,
  FileText,
  UserCheck,
  RefreshCw,
  AlertTriangle,
  Send,
  CheckCircle2,
  XCircle,
  Eye,
  MousePointer,
} from "lucide-react";

import { getApiBaseUrl } from "@/lib/capacitor";
import { EmptyState } from "@/components/ui/empty-state";

const TOKEN_KEY = "lns_auth_token";

type TabType = "activity" | "stats" | "templates" | "senders";

async function apiFetch(path: string) {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers: Record<string, string> = {};
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${getApiBaseUrl()}api${path}`, { headers });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Request failed");
  return json.data;
}

export default function AdminEmailPage() {
  const { toast } = useToast();
  const [tab, setTab] = useState<TabType>("activity");
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<any>(null);
  const [unconfigured, setUnconfigured] = useState(false);
  const [health, setHealth] = useState<{
    configured: boolean;
    healthy: boolean;
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
    lastError: string | null;
    totalAttempts: number;
    totalFailures: number;
  } | null>(null);

  // Stats date range
  const [startDate, setStartDate] = useState(() => {
    const d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    return d.toISOString().split("T")[0];
  });
  const [endDate, setEndDate] = useState(() => new Date().toISOString().split("T")[0]);

  const loadTab = useCallback(async (t: TabType) => {
    setLoading(true);
    setData(null);
    setUnconfigured(false);
    try {
      let result;
      switch (t) {
        case "activity":
          result = await apiFetch("/email/admin/activity?limit=50");
          break;
        case "stats":
          result = await apiFetch(`/email/admin/stats?start_date=${startDate}&end_date=${endDate}`);
          break;
        case "templates":
          result = await apiFetch("/email/admin/templates");
          break;
        case "senders":
          result = await apiFetch("/email/admin/senders");
          break;
      }
      setData(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed";
      if (msg.includes("not configured")) {
        setUnconfigured(true);
      } else {
        toast({ title: "Error", description: msg, variant: "destructive" });
      }
    } finally {
      setLoading(false);
    }
  }, [toast, startDate, endDate]);

  useEffect(() => { loadTab(tab); }, [tab, loadTab]);

  const loadHealth = useCallback(() => {
    let cancelled = false;
    apiFetch("/email/admin/health")
      .then((h) => { if (!cancelled) setHealth(h); })
      .catch(() => { /* health is best-effort */ });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const cancel = loadHealth();
    const interval = setInterval(loadHealth, 60_000);
    return () => {
      cancel();
      clearInterval(interval);
    };
  }, [loadHealth]);

  const tabs: { key: TabType; label: string; icon: typeof Mail }[] = [
    { key: "activity", label: "Activity", icon: Mail },
    { key: "stats", label: "Stats", icon: BarChart3 },
    { key: "templates", label: "Templates", icon: FileText },
    { key: "senders", label: "Senders", icon: UserCheck },
  ];

  if (unconfigured) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-serif font-bold text-foreground">Email</h1>
        <Card>
          <CardContent className="p-12 text-center">
            <AlertTriangle className="w-12 h-12 mx-auto text-amber-500 mb-4" />
            <h3 className="text-lg font-medium text-foreground mb-2">SendGrid Not Configured</h3>
            <p className="text-muted-foreground max-w-md mx-auto">
              Set the <code className="px-1 py-0.5 bg-muted rounded text-sm">SENDGRID_API_KEY</code> environment variable to enable email monitoring and transactional emails.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-serif font-bold text-foreground">Email</h1>
          <p className="text-muted-foreground mt-1">Monitor email delivery via SendGrid</p>
        </div>
        <div className="flex items-center gap-2">
          {health && (
            <Badge
              variant={health.healthy ? "default" : "destructive"}
              data-testid={`badge-email-health-${health.healthy ? "ok" : "down"}`}
              className="flex items-center gap-1.5"
              title={
                health.healthy
                  ? health.lastSuccessAt
                    ? `Last successful send: ${new Date(health.lastSuccessAt).toLocaleString()}`
                    : "No sends since restart, but service is configured"
                  : health.lastError ?? "Email delivery is currently failing"
              }
            >
              {health.healthy ? (
                <CheckCircle2 className="w-3.5 h-3.5" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5" />
              )}
              {health.healthy ? "Email healthy" : "Email failing"}
            </Badge>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              loadTab(tab);
              loadHealth();
            }}
          >
            <RefreshCw className="w-4 h-4 mr-1" /> Refresh
          </Button>
        </div>
      </div>

      {health && !health.healthy && (
        <Card className="border-destructive/40 bg-destructive/5">
          <CardContent className="p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-destructive shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground">
                Transactional email delivery is currently failing
              </p>
              {health.lastError && (
                <p className="text-xs text-muted-foreground mt-1 break-words">
                  Last error: {health.lastError}
                </p>
              )}
              <p className="text-xs text-muted-foreground mt-1">
                {health.totalFailures} failure{health.totalFailures === 1 ? "" : "s"} of{" "}
                {health.totalAttempts} attempt{health.totalAttempts === 1 ? "" : "s"} since the
                server last restarted.
                {health.lastSuccessAt && (
                  <> Last successful send: {new Date(health.lastSuccessAt).toLocaleString()}.</>
                )}
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="flex gap-1 border-b">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              tab === t.key
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <t.icon className="w-4 h-4" />
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
        </div>
      ) : (
        <>
          {tab === "activity" && <ActivityTab data={data} />}
          {tab === "stats" && (
            <StatsTab
              data={data}
              startDate={startDate}
              endDate={endDate}
              onStartDate={setStartDate}
              onEndDate={setEndDate}
              onRefresh={() => loadTab("stats")}
            />
          )}
          {tab === "templates" && <TemplatesTab data={data} />}
          {tab === "senders" && <SendersTab data={data} />}
        </>
      )}
    </div>
  );
}

function ActivityTab({ data }: { data: any }) {
  const messages = data?.messages || [];
  if (messages.length === 0) {
    return (
      <EmptyState
        icon={Mail}
        title="No recent email activity"
        description="Sent and delivered messages will show up here."
      />
    );
  }
  return (
    <div className="space-y-2">
      {messages.map((msg: any, i: number) => (
        <Card key={msg.msg_id || msg.id || `${msg.to_email}-${msg.last_event_time}-${i}`}>
          <CardContent className="p-4 flex items-center gap-4">
            <div className="shrink-0">
              {msg.status === "delivered" ? (
                <CheckCircle2 className="w-5 h-5 text-green-500" />
              ) : msg.status === "not_delivered" ? (
                <XCircle className="w-5 h-5 text-destructive" />
              ) : (
                <Send className="w-5 h-5 text-blue-500" />
              )}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate">{msg.to_email}</p>
              <p className="text-xs text-muted-foreground truncate">{msg.subject}</p>
            </div>
            <Badge variant={msg.status === "delivered" ? "default" : "secondary"}>
              {msg.status}
            </Badge>
            <span className="text-xs text-muted-foreground shrink-0">
              {new Date(msg.last_event_time).toLocaleString()}
            </span>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function StatsTab({
  data,
  startDate,
  endDate,
  onStartDate,
  onEndDate,
  onRefresh,
}: {
  data: any;
  startDate: string;
  endDate: string;
  onStartDate: (v: string) => void;
  onEndDate: (v: string) => void;
  onRefresh: () => void;
}) {
  const stats = Array.isArray(data) ? data : [];

  const totals = stats.reduce(
    (acc: any, day: any) => {
      const m = day.stats?.[0]?.metrics || {};
      acc.requests += m.requests || 0;
      acc.delivered += m.delivered || 0;
      acc.opens += m.unique_opens || 0;
      acc.clicks += m.unique_clicks || 0;
      acc.bounces += m.bounces || 0;
      acc.spam += m.spam_reports || 0;
      return acc;
    },
    { requests: 0, delivered: 0, opens: 0, clicks: 0, bounces: 0, spam: 0 }
  );

  return (
    <div className="space-y-4">
      <div className="flex gap-3 items-end">
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">Start Date</label>
          <Input type="date" value={startDate} onChange={(e) => onStartDate(e.target.value)} className="w-40" />
        </div>
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">End Date</label>
          <Input type="date" value={endDate} onChange={(e) => onEndDate(e.target.value)} className="w-40" />
        </div>
        <Button variant="outline" size="sm" onClick={onRefresh}>Apply</Button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: "Sent", value: totals.requests, icon: Send, color: "text-blue-500" },
          { label: "Delivered", value: totals.delivered, icon: CheckCircle2, color: "text-green-500" },
          { label: "Opens", value: totals.opens, icon: Eye, color: "text-purple-500" },
          { label: "Clicks", value: totals.clicks, icon: MousePointer, color: "text-amber-500" },
          { label: "Bounces", value: totals.bounces, icon: XCircle, color: "text-red-500" },
          { label: "Spam", value: totals.spam, icon: AlertTriangle, color: "text-orange-500" },
        ].map((s) => (
          <Card key={s.label}>
            <CardContent className="p-4 text-center">
              <s.icon className={`w-5 h-5 mx-auto mb-2 ${s.color}`} />
              <p className="text-2xl font-bold">{s.value.toLocaleString()}</p>
              <p className="text-xs text-muted-foreground">{s.label}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {stats.length === 0 && (
        <EmptyState
          icon={BarChart3}
          title="No stats for this range"
          description="Try selecting a different date range to see delivery metrics."
        />
      )}
    </div>
  );
}

function TemplatesTab({ data }: { data: any }) {
  const templates = data?.templates || data?.result || [];
  if (templates.length === 0) {
    return (
      <EmptyState
        icon={FileText}
        title="No dynamic templates"
        description="Create a template in SendGrid to see it here."
      />
    );
  }
  return (
    <div className="space-y-2">
      {templates.map((t: any) => (
        <Card key={t.id}>
          <CardContent className="p-4 flex items-center gap-4">
            <FileText className="w-5 h-5 text-muted-foreground shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">{t.name}</p>
              <p className="text-xs text-muted-foreground font-mono">{t.id}</p>
            </div>
            {t.versions?.length > 0 && (
              <Badge variant="outline">{t.versions.length} version{t.versions.length !== 1 ? "s" : ""}</Badge>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function SendersTab({ data }: { data: any }) {
  const senders = data?.results || [];
  if (senders.length === 0) {
    return (
      <EmptyState
        icon={UserCheck}
        title="No verified senders"
        description="Verify a sender address in SendGrid to start sending email."
      />
    );
  }
  return (
    <div className="space-y-2">
      {senders.map((s: any) => (
        <Card key={s.id}>
          <CardContent className="p-4 flex items-center gap-4">
            <UserCheck className="w-5 h-5 text-green-500 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">{s.from_name || s.nickname}</p>
              <p className="text-xs text-muted-foreground">{s.from_email}</p>
            </div>
            <Badge variant={s.verified ? "default" : "secondary"}>
              {s.verified ? "Verified" : "Pending"}
            </Badge>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

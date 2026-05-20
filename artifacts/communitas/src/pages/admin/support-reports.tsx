import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Search, ChevronDown, ChevronRight, Copy, RefreshCw } from "lucide-react";
import { getApiBaseUrl } from "@/lib/capacitor";
import { getSupportSessionId } from "@workspace/api-client-react";
import { EmptyState } from "@/components/ui/empty-state";

const TOKEN_KEY = "lns_auth_token";

interface SupportReport {
  id: number;
  ticketCode: string;
  supportSessionId: string | null;
  userId: number | null;
  snapshot: Record<string, unknown>;
  redacted: boolean;
  userNote: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
}

interface ReportsResponse {
  data: SupportReport[];
  nextCursor: string | null;
  hasMore: boolean;
}

async function fetchReports(params: { ticketCode?: string; cursor?: string | null }): Promise<ReportsResponse> {
  const token = localStorage.getItem(TOKEN_KEY);
  const search = new URLSearchParams();
  if (params.ticketCode) search.set("ticketCode", params.ticketCode);
  if (params.cursor) search.set("cursor", params.cursor);
  search.set("limit", "25");
  const url = `${getApiBaseUrl()}api/admin/support-reports${search.toString() ? `?${search.toString()}` : ""}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Support-Session-Id": getSupportSessionId(),
    },
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
  return json.data as ReportsResponse;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

// Lightweight JSON syntax highlighter — colors keys, strings, numbers,
// booleans/null. Input is the already-formatted JSON.stringify output.
function highlightJson(json: string): string {
  const escaped = escapeHtml(json);
  return escaped.replace(
    /("(\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+\-]?\d+)?)/g,
    (match) => {
      let cls = "text-amber-700 dark:text-amber-300"; // number
      if (/^"/.test(match)) {
        cls = /:$/.test(match) ? "text-sky-700 dark:text-sky-300 font-medium" : "text-emerald-700 dark:text-emerald-300";
      } else if (/true|false/.test(match)) {
        cls = "text-purple-700 dark:text-purple-300";
      } else if (/null/.test(match)) {
        cls = "text-muted-foreground italic";
      }
      return `<span class="${cls}">${match}</span>`;
    },
  );
}

function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function ReportCard({ report }: { report: SupportReport }) {
  const [expanded, setExpanded] = useState(false);
  const { toast } = useToast();
  const snap = report.snapshot;

  // Pull a few highly-useful fields out of the snapshot for the
  // collapsed summary. Best-effort — different schema versions may
  // shape these differently, so every access is defensive.
  const summary = (() => {
    const get = (path: string[]) => path.reduce<unknown>((acc, k) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[k] : undefined), snap);
    return {
      app: `${get(["app", "version"]) ?? "?"} (${get(["app", "build"]) ?? "?"})`,
      device: `${get(["device", "manufacturer"]) ?? "?"} ${get(["device", "model"]) ?? ""} • ${get(["device", "operatingSystem"]) ?? ""} ${get(["device", "osVersion"]) ?? ""}`,
      buildChannel: String(get(["buildChannel"]) ?? "unknown"),
      commit: String(get(["commitSha"]) ?? "unknown"),
      online: get(["network", "online"]) ? "online" : "offline",
      pingMs: get(["network", "pingMs"]),
      pingError: get(["network", "pingError"]),
    };
  })();

  async function copyJson() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(snap, null, 2));
      toast({ title: "Copied", description: "Snapshot JSON copied to clipboard." });
    } catch {
      toast({ title: "Copy failed", variant: "destructive" });
    }
  }

  return (
    <Card>
      <CardContent className="p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              className="flex items-center gap-2 text-sm font-mono font-bold hover:text-primary"
              aria-label={expanded ? "Collapse" : "Expand"}
            >
              {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              #{report.ticketCode}
            </button>
            <Badge variant="outline" className="text-[10px]">{summary.buildChannel}</Badge>
            {report.redacted && <Badge variant="secondary" className="text-[10px]">redacted</Badge>}
            {report.userId === null && <Badge variant="outline" className="text-[10px]">anonymous</Badge>}
            {report.userId !== null && <Badge variant="outline" className="text-[10px]">user #{report.userId}</Badge>}
          </div>
          <div className="text-xs text-muted-foreground">
            {formatTimestamp(report.createdAt)}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-xs">
          <div><span className="text-muted-foreground">App:</span> <span className="font-mono">{summary.app}</span></div>
          <div><span className="text-muted-foreground">Device:</span> <span className="font-mono">{summary.device}</span></div>
          <div><span className="text-muted-foreground">Commit:</span> <span className="font-mono">{summary.commit}</span></div>
          <div>
            <span className="text-muted-foreground">Network:</span>{" "}
            <span className="font-mono">
              {summary.online}
              {summary.pingMs !== undefined && ` • ${summary.pingMs}ms`}
              {typeof summary.pingError === "string" && ` • ${summary.pingError}`}
            </span>
          </div>
          {report.supportSessionId && (
            <div className="col-span-full">
              <span className="text-muted-foreground">Session:</span>{" "}
              <span className="font-mono">{report.supportSessionId}</span>
            </div>
          )}
          {report.userAgent && (
            <div className="col-span-full">
              <span className="text-muted-foreground">UA:</span>{" "}
              <span className="font-mono break-all">{report.userAgent}</span>
            </div>
          )}
        </div>

        {report.userNote && (
          <div className="text-sm border-l-2 border-primary pl-2 italic">
            “{report.userNote}”
          </div>
        )}

        {expanded && (
          <div className="space-y-2 pt-2 border-t">
            <div className="flex justify-end">
              <Button type="button" size="sm" variant="outline" onClick={copyJson}>
                <Copy className="w-3 h-3 mr-1" /> Copy JSON
              </Button>
            </div>
            <pre
              className="bg-muted rounded p-3 overflow-x-auto text-[11px] leading-relaxed max-h-[60vh]"
              dangerouslySetInnerHTML={{ __html: highlightJson(JSON.stringify(snap, null, 2)) }}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function AdminSupportReportsPage() {
  const { toast } = useToast();
  const [reports, setReports] = useState<SupportReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [ticketQuery, setTicketQuery] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await fetchReports({});
      setReports(result.data);
      setNextCursor(result.nextCursor);
    } catch (err) {
      toast({
        title: "Could not load reports",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const result = await fetchReports({ cursor: nextCursor });
      setReports((prev) => [...prev, ...result.data]);
      setNextCursor(result.nextCursor);
    } catch (err) {
      toast({
        title: "Could not load more",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const code = ticketQuery.trim().toUpperCase();
    if (!code) {
      void load();
      return;
    }
    setSearching(true);
    try {
      const result = await fetchReports({ ticketCode: code });
      setReports(result.data);
      setNextCursor(null);
      if (result.data.length === 0) {
        toast({ title: "No report", description: `No diagnostic report found for #${code}.` });
      }
    } catch (err) {
      toast({
        title: "Search failed",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="space-y-4 max-w-5xl mx-auto p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Support Reports</h1>
          <p className="text-sm text-muted-foreground">
            Historical diagnostic snapshots. In-app self-submission is currently disabled — members now share their diagnostics by tapping "Copy JSON" or "Copy text" in App Diagnostics and pasting it into a support conversation.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-2 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      <form onSubmit={handleSearch} className="flex flex-wrap gap-2 items-end">
        <div className="flex-1 min-w-[200px]">
          <Label htmlFor="ticket-search" className="text-xs">Ticket code</Label>
          <Input
            id="ticket-search"
            value={ticketQuery}
            onChange={(e) => setTicketQuery(e.target.value)}
            placeholder="e.g. K7FQ2H"
            className="font-mono uppercase"
            maxLength={12}
          />
        </div>
        <Button type="submit" disabled={searching}>
          {searching ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Search className="w-4 h-4 mr-2" />}
          Look up
        </Button>
        {ticketQuery && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setTicketQuery("");
              void load();
            }}
          >
            Clear
          </Button>
        )}
      </form>

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
        </div>
      ) : reports.length === 0 ? (
        <EmptyState
          title="No reports"
          description="In-app self-submission is currently disabled. Any reports collected before the lockdown (or imported in the future) will appear here."
        />
      ) : (
        <div className="space-y-3">
          {reports.map((r) => (
            <ReportCard key={r.id} report={r} />
          ))}
          {nextCursor && (
            <div className="flex justify-center pt-2">
              <Button type="button" variant="outline" onClick={() => void loadMore()} disabled={loadingMore}>
                {loadingMore ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
                Load more
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

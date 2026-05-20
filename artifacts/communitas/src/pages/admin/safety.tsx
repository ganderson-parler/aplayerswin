import { useEffect, useState, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Loader2, ShieldAlert, Inbox, CheckCircle2, AlertTriangle, Plus, Trash2, ListFilter } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { getApiBaseUrl } from "@/lib/capacitor";

const TOKEN_KEY = "lns_auth_token";
function authHeaders(): Record<string, string> {
  const token = localStorage.getItem(TOKEN_KEY);
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

interface ReportListItem {
  id: number;
  ticketCode: string;
  reason: string;
  state: string;
  targetType: string;
  targetId: string;
  reporter: { id: number; firstName: string | null; lastName: string | null; username: string | null } | null;
  targetAuthor: { id: number; firstName: string | null; lastName: string | null; username: string | null } | null;
  createdAt: string;
  resolvedAt: string | null;
}

interface ReportDetail extends ReportListItem {
  details: string | null;
  resolutionAction: string | null;
  resolutionNotes: string | null;
  contentSnapshot: { type: string; title?: string; content?: string; mediaUrls?: string[]; mediaUrl?: string | null; cardId?: string; conversationId?: string; status?: string } | null;
  targetAuthor: (NonNullable<ReportListItem["targetAuthor"]> & { warnCount?: number; suspendedUntil?: string | null; bannedAt?: string | null }) | null;
  priorReports?: Array<{ id: number; ticketCode: string; reason: string; state: string; createdAt: string; resolutionAction: string | null }>;
  priorReportCount?: number;
}

const REASONS_FILTER = [
  { value: "", label: "All reasons" },
  { value: "spam", label: "Spam" },
  { value: "harassment", label: "Harassment" },
  { value: "hate_speech", label: "Hate speech" },
  { value: "violence", label: "Violence" },
  { value: "sexual_content", label: "Sexual content" },
  { value: "self_harm", label: "Self-harm" },
  { value: "impersonation", label: "Impersonation" },
  { value: "illegal", label: "Illegal / IP" },
  { value: "other", label: "Other" },
] as const;

const TARGET_TYPES_FILTER = [
  { value: "", label: "All target types" },
  { value: "card", label: "Feed post" },
  { value: "comment", label: "Comment" },
  { value: "message", label: "Direct message" },
  { value: "user", label: "Member profile" },
] as const;

const STATES = [
  { value: "pending", label: "Pending" },
  { value: "resolved", label: "Resolved" },
  { value: "dismissed", label: "Dismissed" },
] as const;

type StateValue = typeof STATES[number]["value"];

const ACTIONS = [
  { value: "dismiss", label: "Dismiss (no violation)" },
  { value: "remove_content", label: "Remove content" },
  { value: "warn_user", label: "Warn user" },
  { value: "suspend_user", label: "Suspend user (days)" },
  { value: "ban_user", label: "Ban user permanently" },
] as const;

type ActionValue = typeof ACTIONS[number]["value"];

const REASON_LABELS: Record<string, string> = {
  spam: "Spam",
  harassment: "Harassment",
  hate_speech: "Hate speech",
  violence: "Violence",
  sexual_content: "Sexual content",
  self_harm: "Self-harm",
  impersonation: "Impersonation",
  illegal: "Illegal / IP",
  other: "Other",
};

type TopSection = "reports" | "wordlist";

export default function AdminSafetyPage() {
  const [section, setSection] = useState<TopSection>("reports");

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <ShieldAlert className="w-7 h-7 text-primary" />
        <div>
          <h1 className="text-2xl font-serif font-bold">Safety &amp; Moderation</h1>
          <p className="text-sm text-muted-foreground">Review reports and manage the content filter.</p>
        </div>
      </div>

      <Tabs value={section} onValueChange={(v) => setSection(v as TopSection)}>
        <TabsList>
          <TabsTrigger value="reports" data-testid="section-reports">
            <Inbox className="w-4 h-4 mr-2" />
            Reports
          </TabsTrigger>
          <TabsTrigger value="wordlist" data-testid="section-wordlist">
            <ListFilter className="w-4 h-4 mr-2" />
            Word List
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {section === "reports" ? <ReportsSection /> : <WordListSection />}
    </div>
  );
}

function ReportsSection() {
  const { toast } = useToast();
  const [tab, setTab] = useState<StateValue>("pending");
  const [reasonFilter, setReasonFilter] = useState<string>("");
  const [targetTypeFilter, setTargetTypeFilter] = useState<string>("");
  const [list, setList] = useState<ReportListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<ReportDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionOpen, setActionOpen] = useState(false);
  const [action, setAction] = useState<ActionValue>("dismiss");
  const [notes, setNotes] = useState("");
  const [suspendDays, setSuspendDays] = useState("7");
  const [submitting, setSubmitting] = useState(false);

  const loadList = useCallback(async (state: StateValue, reason: string, targetType: string) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ state });
      if (reason) params.set("reason", reason);
      if (targetType) params.set("targetType", targetType);
      const res = await fetch(`${getApiBaseUrl()}api/admin/reports?${params.toString()}`, { headers: authHeaders() });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed");
      setList(json.data?.reports || json.reports || []);
    } catch (err: unknown) {
      toast({ variant: "destructive", title: "Could not load reports", description: err instanceof Error ? err.message : "" });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { loadList(tab, reasonFilter, targetTypeFilter); }, [tab, reasonFilter, targetTypeFilter, loadList]);

  const openDetail = async (id: number) => {
    setSelectedId(id);
    setDetailLoading(true);
    setDetail(null);
    try {
      const res = await fetch(`${getApiBaseUrl()}api/admin/reports/${id}`, { headers: authHeaders() });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed");
      setDetail(json.data || json);
    } catch (err: unknown) {
      toast({ variant: "destructive", title: "Could not load report", description: err instanceof Error ? err.message : "" });
    } finally {
      setDetailLoading(false);
    }
  };

  const submitAction = async () => {
    if (!selectedId) return;
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = { action, notes: notes.trim() || undefined };
      if (action === "suspend_user") {
        const days = Number(suspendDays);
        if (!Number.isFinite(days) || days < 1 || days > 365) {
          toast({ variant: "destructive", title: "Invalid days", description: "1-365 days." });
          setSubmitting(false);
          return;
        }
        body.suspendDays = days;
      }
      const res = await fetch(`${getApiBaseUrl()}api/admin/reports/${selectedId}/action`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed");
      toast({ title: "Action recorded", description: "The sanctioned member has been notified by email with the ticket code." });
      setActionOpen(false);
      setNotes("");
      await loadList(tab, reasonFilter, targetTypeFilter);
      setSelectedId(null);
      setDetail(null);
    } catch (err: unknown) {
      toast({ variant: "destructive", title: "Action failed", description: err instanceof Error ? err.message : "" });
    } finally {
      setSubmitting(false);
    }
  };

  const renderName = (u: { firstName: string | null; lastName: string | null; username: string | null } | null) => {
    if (!u) return "—";
    return u.firstName ? `${u.firstName} ${u.lastName ?? ""}`.trim() : u.username || "Unknown";
  };

  return (
    <div className="space-y-6">
      <Tabs value={tab} onValueChange={(v) => { setTab(v as StateValue); setSelectedId(null); setDetail(null); }}>
        <TabsList>
          {STATES.map((s) => (
            <TabsTrigger key={s.value} value={s.value} data-testid={`tab-${s.value}`}>
              {s.value === "pending" && <Inbox className="w-4 h-4 mr-2" />}
              {s.value === "resolved" && <CheckCircle2 className="w-4 h-4 mr-2" />}
              {s.value === "dismissed" && <AlertTriangle className="w-4 h-4 mr-2" />}
              {s.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <Label htmlFor="filter-reason" className="text-xs text-muted-foreground">Reason</Label>
          <select
            id="filter-reason"
            value={reasonFilter}
            onChange={(e) => { setReasonFilter(e.target.value); setSelectedId(null); setDetail(null); }}
            className="rounded-md border bg-background px-2 py-1 text-sm"
            data-testid="select-filter-reason"
          >
            {REASONS_FILTER.map((r) => (
              <option key={r.value || "all"} value={r.value}>{r.label}</option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="filter-target" className="text-xs text-muted-foreground">Target</Label>
          <select
            id="filter-target"
            value={targetTypeFilter}
            onChange={(e) => { setTargetTypeFilter(e.target.value); setSelectedId(null); setDetail(null); }}
            className="rounded-md border bg-background px-2 py-1 text-sm"
            data-testid="select-filter-target"
          >
            {TARGET_TYPES_FILTER.map((t) => (
              <option key={t.value || "all"} value={t.value}>{t.label}</option>
            ))}
          </select>
        </div>
        {(reasonFilter || targetTypeFilter) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => { setReasonFilter(""); setTargetTypeFilter(""); }}
            data-testid="button-clear-filters"
          >
            Clear filters
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">Queue ({list.length})</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {loading ? (
              <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
            ) : list.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">No reports in this queue.</p>
            ) : (
              <ul className="divide-y divide-border">
                {list.map((r) => (
                  <li
                    key={r.id}
                    className={`p-4 cursor-pointer hover:bg-muted transition-colors ${selectedId === r.id ? "bg-muted" : ""}`}
                    onClick={() => openDetail(r.id)}
                    data-testid={`row-report-${r.id}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-mono text-muted-foreground">#{r.ticketCode}</div>
                      <Badge variant="outline" className="text-[10px]">{REASON_LABELS[r.reason] || r.reason}</Badge>
                    </div>
                    <div className="text-sm mt-1">
                      <span className="text-muted-foreground">{r.targetType}</span> by{" "}
                      <span className="font-medium">{renderName(r.targetAuthor)}</span>
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      Reported by {renderName(r.reporter)} · {new Date(r.createdAt).toLocaleString()}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle className="text-base">Report detail</CardTitle>
          </CardHeader>
          <CardContent>
            {!selectedId ? (
              <p className="text-sm text-muted-foreground py-12 text-center">Select a report to view details.</p>
            ) : detailLoading ? (
              <div className="flex justify-center py-12"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
            ) : !detail ? null : (
              <div className="space-y-4 text-sm">
                <div className="flex items-center justify-between">
                  <div className="font-mono text-xs">#{detail.ticketCode}</div>
                  <Badge variant={detail.state === "pending" ? "default" : "secondary"}>{detail.state}</Badge>
                </div>

                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <Label className="text-xs text-muted-foreground">Reason</Label>
                    <div>{REASON_LABELS[detail.reason] || detail.reason}</div>
                  </div>
                  <div>
                    <Label className="text-xs text-muted-foreground">Target type</Label>
                    <div className="capitalize">{detail.targetType}</div>
                  </div>
                  <div>
                    <Label className="text-xs text-muted-foreground">Reporter</Label>
                    <div>{renderName(detail.reporter)}</div>
                  </div>
                  <div>
                    <Label className="text-xs text-muted-foreground">Target author</Label>
                    <div>
                      {renderName(detail.targetAuthor)}
                      {detail.targetAuthor?.warnCount ? (
                        <Badge className="ml-2" variant="outline">warns: {detail.targetAuthor.warnCount}</Badge>
                      ) : null}
                      {detail.targetAuthor?.suspendedUntil && (
                        <Badge className="ml-2" variant="destructive">suspended</Badge>
                      )}
                      {detail.targetAuthor?.bannedAt && (
                        <Badge className="ml-2" variant="destructive">banned</Badge>
                      )}
                    </div>
                  </div>
                </div>

                {detail.details && (
                  <div>
                    <Label className="text-xs text-muted-foreground">Reporter notes</Label>
                    <div className="mt-1 rounded border bg-muted/40 p-3 text-sm whitespace-pre-wrap">{detail.details}</div>
                  </div>
                )}

                <div>
                  <Label className="text-xs text-muted-foreground">Reported content</Label>
                  {detail.contentSnapshot ? (
                    <div className="mt-1 rounded border bg-muted/40 p-3 text-sm whitespace-pre-wrap" data-testid="text-content-snapshot">
                      {detail.contentSnapshot.title && <div className="font-medium mb-1">{detail.contentSnapshot.title}</div>}
                      {detail.contentSnapshot.content || <span className="italic text-muted-foreground">[no text]</span>}
                      {(detail.contentSnapshot.status === "removed" ||
                        detail.contentSnapshot.status === "deleted") && (
                        <div className="mt-2 text-xs text-destructive">Already removed.</div>
                      )}
                    </div>
                  ) : (
                    <div className="mt-1 text-xs text-muted-foreground italic">Content no longer available.</div>
                  )}
                </div>

                {detail.state !== "pending" && (
                  <div className="rounded border p-3 bg-muted/40">
                    <div className="text-xs text-muted-foreground">Resolution</div>
                    <div className="font-medium capitalize">{detail.resolutionAction?.replace(/_/g, " ") || "—"}</div>
                    {detail.resolutionNotes && (
                      <div className="text-sm mt-1 whitespace-pre-wrap">{detail.resolutionNotes}</div>
                    )}
                    {detail.resolvedAt && (
                      <div className="text-xs text-muted-foreground mt-1">
                        Resolved {new Date(detail.resolvedAt).toLocaleString()}
                      </div>
                    )}
                  </div>
                )}

                {detail.priorReports && detail.priorReports.length > 0 && (
                  <div>
                    <Label className="text-xs text-muted-foreground">
                      Prior reports against this member ({detail.priorReportCount ?? detail.priorReports.length})
                    </Label>
                    <ul className="mt-1 rounded border divide-y divide-border bg-muted/40" data-testid="list-prior-reports">
                      {detail.priorReports.map((p) => (
                        <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                          <span className="font-mono">#{p.ticketCode}</span>
                          <span className="capitalize">{REASON_LABELS[p.reason] || p.reason}</span>
                          <span className="capitalize text-muted-foreground">
                            {p.state}
                            {p.resolutionAction && p.state !== "pending" ? ` · ${p.resolutionAction.replace(/_/g, " ")}` : ""}
                          </span>
                          <span className="text-muted-foreground">{new Date(p.createdAt).toLocaleDateString()}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {detail.state === "pending" && (
                  <div className="pt-2 border-t">
                    <Button onClick={() => setActionOpen(true)} data-testid="button-take-action">Take action</Button>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog open={actionOpen} onOpenChange={setActionOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Resolve report</DialogTitle>
            <DialogDescription>
              Choose an action. The sanctioned member will be notified by email with the
              outcome and the support address.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-sm">Action</Label>
              <select
                value={action}
                onChange={(e) => setAction(e.target.value as ActionValue)}
                className="mt-1 w-full rounded-md border bg-background p-2 text-sm"
                data-testid="select-action"
              >
                {ACTIONS.map((a) => (
                  <option key={a.value} value={a.value}>{a.label}</option>
                ))}
              </select>
            </div>
            {action === "suspend_user" && (
              <div>
                <Label htmlFor="suspend-days" className="text-sm">Suspension length (days)</Label>
                <Input
                  id="suspend-days"
                  type="number"
                  min={1}
                  max={365}
                  value={suspendDays}
                  onChange={(e) => setSuspendDays(e.target.value)}
                  className="mt-1"
                  data-testid="input-suspend-days"
                />
              </div>
            )}
            <div>
              <Label htmlFor="notes" className="text-sm">Internal notes (included in the email to the sanctioned member)</Label>
              <Textarea
                id="notes"
                rows={3}
                maxLength={2000}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="mt-1"
                data-testid="textarea-action-notes"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setActionOpen(false)} disabled={submitting}>Cancel</Button>
            <Button onClick={submitAction} disabled={submitting} data-testid="button-submit-action">
              {submitting ? "Submitting…" : "Submit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface FilterWord {
  id: number;
  word: string;
  createdAt: string;
  addedBy: { id: number; username: string | null; firstName: string | null; lastName: string | null } | null;
}

function WordListSection() {
  const { toast } = useToast();
  const [words, setWords] = useState<FilterWord[]>([]);
  const [total, setTotal] = useState(0);
  const [max, setMax] = useState(200);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [pendingDelete, setPendingDelete] = useState<FilterWord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 50;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${getApiBaseUrl()}api/admin/content-filter/words`, { headers: authHeaders() });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed");
      const payload = json.data || json;
      setWords(payload.words || []);
      setTotal(payload.total || 0);
      setMax(payload.max || 200);
    } catch (err: unknown) {
      toast({ variant: "destructive", title: "Could not load word list", description: err instanceof Error ? err.message : "" });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  const addWord = async () => {
    const word = draft.trim();
    if (!word) return;
    setAdding(true);
    try {
      const res = await fetch(`${getApiBaseUrl()}api/admin/content-filter/words`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ word }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed");
      toast({ title: "Added", description: `"${word.toLowerCase()}" is now blocked.` });
      setDraft("");
      await load();
    } catch (err: unknown) {
      toast({ variant: "destructive", title: "Could not add word", description: err instanceof Error ? err.message : "" });
    } finally {
      setAdding(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const res = await fetch(`${getApiBaseUrl()}api/admin/content-filter/words/${pendingDelete.id}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "Failed");
      toast({ title: "Removed", description: `"${pendingDelete.word}" is no longer blocked.` });
      setPendingDelete(null);
      await load();
    } catch (err: unknown) {
      toast({ variant: "destructive", title: "Could not remove word", description: err instanceof Error ? err.message : "" });
    } finally {
      setDeleting(false);
    }
  };

  const renderAddedBy = (b: FilterWord["addedBy"]) => {
    if (!b) return <span className="text-muted-foreground italic">system seed</span>;
    if (b.firstName) return `${b.firstName} ${b.lastName ?? ""}`.trim();
    return b.username || `User #${b.id}`;
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          Blocked terms ({total} / {max})
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Posts, comments, direct messages, and profile fields containing any of these
          terms are rejected before they are saved. Phrases (with a space) match as
          substrings; single tokens match on a word boundary. Changes take effect
          immediately.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Label htmlFor="add-word" className="text-xs text-muted-foreground">New term</Label>
            <Input
              id="add-word"
              placeholder="Enter a word or phrase to block"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addWord(); } }}
              maxLength={200}
              disabled={adding || total >= max}
              data-testid="input-new-word"
            />
          </div>
          <Button
            onClick={addWord}
            disabled={adding || !draft.trim() || total >= max}
            data-testid="button-add-word"
          >
            {adding ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Plus className="w-4 h-4 mr-2" />}
            Add
          </Button>
        </div>

        {loading ? (
          <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
        ) : words.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-8">No blocked terms yet.</p>
        ) : (() => {
          const pageCount = Math.max(1, Math.ceil(words.length / PAGE_SIZE));
          const safePage = Math.min(page, pageCount - 1);
          const start = safePage * PAGE_SIZE;
          const visible = words.slice(start, start + PAGE_SIZE);
          return (
            <>
              <ul className="divide-y divide-border rounded border" data-testid="list-filter-words">
                {visible.map((w) => (
                  <li key={w.id} className="flex items-center justify-between gap-3 px-3 py-2" data-testid={`row-filter-word-${w.id}`}>
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-sm break-all">{w.word}</div>
                      <div className="text-xs text-muted-foreground">
                        Added by {renderAddedBy(w.addedBy)} · {new Date(w.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => setPendingDelete(w)}
                      aria-label={`Remove ${w.word}`}
                      data-testid={`button-remove-word-${w.id}`}
                    >
                      <Trash2 className="w-4 h-4 text-destructive" />
                    </Button>
                  </li>
                ))}
              </ul>
              {pageCount > 1 && (
                <div className="flex items-center justify-between pt-2 text-sm" data-testid="pagination-words">
                  <span className="text-muted-foreground">
                    Showing {start + 1}–{Math.min(start + PAGE_SIZE, words.length)} of {words.length}
                  </span>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                      disabled={safePage === 0}
                      data-testid="button-words-prev"
                    >
                      Previous
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                      disabled={safePage >= pageCount - 1}
                      data-testid="button-words-next"
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </>
          );
        })()}
      </CardContent>

      <AlertDialog open={!!pendingDelete} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove blocked term?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete && (
                <>
                  <span className="font-mono">"{pendingDelete.word}"</span> will no longer
                  be filtered. New posts, comments, and messages containing this term will
                  be allowed immediately.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); confirmDelete(); }}
              disabled={deleting}
              data-testid="button-confirm-remove-word"
            >
              {deleting ? "Removing…" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

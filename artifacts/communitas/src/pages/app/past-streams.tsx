import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Edit2, Loader2, Play, PlayCircle, RefreshCw, Search, Sparkles, Trash2, Video, X } from "lucide-react";
import { ShareToChatButton } from "@/components/messaging/ShareToChatButton";
import { format } from "date-fns";
import { streamingApi } from "@/lib/streaming-api";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { isNativePlatform, playNativeVideo } from "@/lib/capacitor";

interface RecordingRow {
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
}

// How long after a stream ends we'll proactively poll the REST fallback.
// 100ms's post-call AI usually lands within ~3 minutes; we give it 24h
// to cover anyone opening a recording the next day.
const REFRESH_FALLBACK_WINDOW_MS = 24 * 60 * 60 * 1000;

function formatDuration(ms: number | null): string {
  if (ms == null || ms <= 0) return "—";
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s.toString().padStart(2, "0")}s`;
  return `${s}s`;
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}

export default function PastStreamsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const isAdmin = user?.role === "admin";
  // Per-row regenerating state — a Set so multiple rows can refresh in
  // parallel and the spinner only shows on the row that was clicked.
  const [regenerating, setRegenerating] = useState<Set<number>>(new Set());
  const [nativeLaunching, setNativeLaunching] = useState<Set<number>>(new Set());
  const [nativeFailed, setNativeFailed] = useState<Set<number>>(new Set());
  const [items, setItems] = useState<RecordingRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [expandedSummaries, setExpandedSummaries] = useState<Set<number>>(new Set());
  const [expandedActions, setExpandedActions] = useState<Set<number>>(new Set());
  const [expandedTranscripts, setExpandedTranscripts] = useState<Set<number>>(new Set());
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState<string | null>(null);
  const [topics, setTopics] = useState<{ topic: string; count: number }[]>([]);
  const debouncedQuery = useDebouncedValue(query, 250);
  const reqIdRef = useRef(0);

  // Tracks which session ids we've already kicked a fallback fetch for
  // during this page lifetime so we don't hammer it on every re-render.
  const fallbackTriedRef = useRef<Set<number>>(new Set());

  function maybeBackfillSummaries(rows: RecordingRow[]) {
    const now = Date.now();
    for (const row of rows) {
      if (!row.canRefreshSummary) continue;
      if (fallbackTriedRef.current.has(row.id)) continue;
      const ended = row.endedAt ? new Date(row.endedAt).getTime() : 0;
      if (!ended || now - ended > REFRESH_FALLBACK_WINDOW_MS) continue;
      fallbackTriedRef.current.add(row.id);
      streamingApi
        .refreshRecordingSummary(row.id)
        .then((updated) => {
          if (!updated || !updated.summaryText) return;
          setItems((prev) =>
            prev.map((r) =>
              r.id === row.id
                ? {
                    ...r,
                    summaryText: updated.summaryText ?? r.summaryText,
                    keyTopics: updated.keyTopics ?? r.keyTopics,
                    actionItems: updated.actionItems ?? r.actionItems,
                    canRefreshSummary: false,
                  }
                : r,
            ),
          );
        })
        .catch(() => {
          // Endpoint returns 409 (no hms session id) or 429 (cooldown) —
          // both are fine to swallow. The user will just see the row
          // without an AI summary panel.
        });
    }
  }

  async function handleRegenerate(rowId: number) {
    if (regenerating.has(rowId)) return;
    setRegenerating((prev) => {
      const next = new Set(prev);
      next.add(rowId);
      return next;
    });
    try {
      const updated = await streamingApi.refreshRecordingSummary(rowId, { force: true });
      // Splice the fresh summary into the row in place — same pattern as
      // the auto-fallback. Done with a functional setState so we don't
      // race with other in-flight regenerations.
      setItems((prev) =>
        prev.map((r) =>
          r.id === rowId
            ? {
                ...r,
                summaryText: updated?.summaryText ?? r.summaryText,
                keyTopics: updated?.keyTopics ?? r.keyTopics,
                actionItems: updated?.actionItems ?? r.actionItems,
                canRefreshSummary: false,
              }
            : r,
        ),
      );
      toast({ title: "Summary refreshed" });
    } catch (err) {
      toast({
        title: "Regenerate failed",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setRegenerating((prev) => {
        const next = new Set(prev);
        next.delete(rowId);
        return next;
      });
    }
  }

  async function loadPage(opts: { cursor?: string; q?: string; topic?: string } = {}) {
    const myId = ++reqIdRef.current;
    try {
      if (opts.cursor) setLoadingMore(true);
      else setLoading(true);
      const page = await streamingApi.getRecordings(opts);
      if (myId !== reqIdRef.current) return; // a newer request superseded us
      const newItems = (page.data ?? []) as RecordingRow[];
      setItems((prev) => (opts.cursor ? [...prev, ...newItems] : newItems));
      setCursor(page.nextCursor ?? null);
      setError(null);
      maybeBackfillSummaries(newItems);
    } catch (err) {
      if (myId !== reqIdRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load recordings");
    } finally {
      if (myId === reqIdRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }

  // Initial topic chips load.
  useEffect(() => {
    void streamingApi
      .getRecordingTopics()
      .then(setTopics)
      .catch(() => setTopics([]));
  }, []);

  // Reload when search or topic changes.
  useEffect(() => {
    void loadPage({
      q: debouncedQuery || undefined,
      topic: topic || undefined,
    });
  }, [debouncedQuery, topic]);

  function canManage(item: RecordingRow) {
    return isAdmin || item.startedBy === user?.id;
  }

  function toggleSummary(id: number) {
    setExpandedSummaries((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleActions(id: number) {
    setExpandedActions((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleTranscript(id: number) {
    setExpandedTranscripts((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleDelete(id: number) {
    if (deletingId === id) return;
    if (!window.confirm("Delete this recording? This cannot be undone.")) return;
    setDeletingId(id);
    try {
      await streamingApi.deleteRecording(id);
      setItems((prev) => prev.filter((r) => r.id !== id));
      toast({ title: "Recording deleted" });
    } catch (err) {
      toast({
        title: "Delete failed",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setDeletingId(null);
    }
  }

  async function handleSaveTitle(id: number) {
    if (!editTitle.trim()) return;
    try {
      await streamingApi.updateRecording(id, { title: editTitle.trim() });
      setItems((prev) =>
        prev.map((r) => (r.id === id ? { ...r, title: editTitle.trim() } : r)),
      );
      setEditingId(null);
      toast({ title: "Title updated" });
    } catch (err) {
      toast({
        title: "Update failed",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    }
  }

  const hasFilters = !!debouncedQuery || !!topic;
  const showingResultCount = useMemo(() => items.length, [items]);

  return (
    <div className="max-w-4xl mx-auto p-4 sm:p-6 space-y-4">
      <div className="mb-2">
        <h1 className="text-2xl font-semibold tracking-tight">Past Streams</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Catch up on every recorded stream from the Den.
        </p>
      </div>

      <div className="space-y-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by title, summary, topic, or transcript…"
            className="pl-9 pr-9"
            data-testid="past-streams-search"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              aria-label="Clear search"
              data-testid="past-streams-search-clear"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {topics.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
            <button
              type="button"
              onClick={() => setTopic(null)}
              data-testid="topic-chip-all"
              className={`shrink-0 text-xs px-3 py-1 rounded-full border transition ${
                !topic
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-card hover:bg-muted border-border"
              }`}
            >
              All
            </button>
            {topics.map((t) => (
              <button
                key={t.topic}
                type="button"
                onClick={() => setTopic(t.topic === topic ? null : t.topic)}
                data-testid={`topic-chip-${t.topic}`}
                className={`shrink-0 text-xs px-3 py-1 rounded-full border transition ${
                  topic === t.topic
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-card hover:bg-muted border-border"
                }`}
              >
                {t.topic}
                <span className="ml-1 opacity-60"> {t.count}</span>
              </button>
            ))}
          </div>
        )}

        {hasFilters && !loading && (
          <p className="text-xs text-muted-foreground">
            {showingResultCount === 0
              ? "No matches"
              : `${showingResultCount} match${showingResultCount === 1 ? "" : "es"}`}
            {topic && ` · topic: ${topic}`}
          </p>
        )}
      </div>

      {loading ? (
        <div className="flex items-center justify-center min-h-[40vh]">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : error ? (
        <div className="p-6">
          <p className="text-sm text-destructive">{error}</p>
          <Button variant="outline" className="mt-4" onClick={() => void loadPage({ q: debouncedQuery || undefined, topic: topic || undefined })}>
            Try again
          </Button>
        </div>
      ) : items.length === 0 ? (
        <div className="p-6">
          <EmptyState
            icon={Video}
            title={hasFilters ? "No recordings match your search" : "No recordings yet"}
            description={
              hasFilters
                ? "Try a different word, or clear your filters."
                : "Your first finished stream will appear here."
            }
          />
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => {
            const isActive = activeId === item.id;
            const date = item.startedAt ? new Date(item.startedAt) : null;
            const actionsExpanded = expandedActions.has(item.id);
            return (
              <li
                key={item.id}
                className="rounded-xl border bg-card overflow-hidden"
                data-testid={`recording-row-${item.id}`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-4">
                  <div className="flex-1 min-w-0">
                    {editingId === item.id ? (
                      <div className="flex items-center gap-2">
                        <Input
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void handleSaveTitle(item.id);
                            if (e.key === "Escape") setEditingId(null);
                          }}
                          className="h-8 text-base font-medium"
                          autoFocus
                        />
                        <Button size="sm" className="h-8" onClick={() => void handleSaveTitle(item.id)}>Save</Button>
                        <Button size="sm" variant="ghost" className="h-8" onClick={() => setEditingId(null)}>Cancel</Button>
                      </div>
                    ) : (
                      <h2 className="font-medium text-base">{item.title}</h2>
                    )}
                    <div className="text-xs text-muted-foreground mt-1 flex flex-wrap gap-x-3 gap-y-1">
                      <span>Hosted by {item.hostName}</span>
                      {date && <span>{format(date, "MMM d, yyyy · h:mm a")}</span>}
                      <span>Duration: {formatDuration(item.durationMs)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {canManage(item) && editingId !== item.id && (
                      <>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-8 w-8"
                          onClick={() => { setEditingId(item.id); setEditTitle(item.title); }}
                          title="Edit title"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-8 w-8 text-destructive hover:text-destructive"
                          disabled={deletingId === item.id}
                          onClick={() => void handleDelete(item.id)}
                          title="Delete recording"
                        >
                          {deletingId === item.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </Button>
                      </>
                    )}
                    <ShareToChatButton
                      shareRef={{
                        kind: "past_stream",
                        id: item.id,
                        snapshot: {
                          title: item.title,
                          subtitle: item.hostName ? `Hosted by ${item.hostName}` : "Past stream",
                        },
                      }}
                    />
                    {item.hasRecording && (
                      <Button
                        size="sm"
                        variant={isActive ? "secondary" : "default"}
                        onClick={() => setActiveId(isActive ? null : item.id)}
                        data-testid={`recording-play-${item.id}`}
                      >
                        <PlayCircle className="h-4 w-4 mr-2" />
                        {isActive ? "Hide" : "Watch"}
                      </Button>
                    )}
                  </div>
                </div>

                {isActive && item.hasRecording && (
                  <div className="px-4 pb-4">
                    <div className="bg-black rounded-lg overflow-hidden">
                      {isNativePlatform && !nativeFailed.has(item.id) ? (
                        <button
                          type="button"
                          className="w-full flex items-center justify-center"
                          style={{ minHeight: "200px" }}
                          disabled={nativeLaunching.has(item.id)}
                          onClick={async () => {
                            setNativeLaunching((prev) => { const s = new Set(prev); s.add(item.id); return s; });
                            try {
                              const ok = await playNativeVideo(streamingApi.buildPlaybackUrl(item.id));
                              if (!ok) {
                                setNativeFailed((prev) => { const s = new Set(prev); s.add(item.id); return s; });
                              }
                            } catch {
                              setNativeFailed((prev) => { const s = new Set(prev); s.add(item.id); return s; });
                            } finally {
                              setNativeLaunching((prev) => { const s = new Set(prev); s.delete(item.id); return s; });
                            }
                          }}
                        >
                          {nativeLaunching.has(item.id) ? (
                            <Loader2 className="h-12 w-12 text-white/60 animate-spin" />
                          ) : (
                            <Play className="h-12 w-12 text-white/80" fill="currentColor" />
                          )}
                        </button>
                      ) : (
                        <div className="flex justify-center py-2">
                          {/* Aspect-ratio wrapper sized to a max height of 70 vh.
                              Width is derived from the 9:16 ratio so the container
                              never shrinks the video — no max-h cap on the <video>. */}
                          <div
                            className="aspect-[9/16] w-full"
                            style={{ maxWidth: "calc(70vh * 9 / 16)" }}
                          >
                            <video
                              key={`video-${item.id}`}
                              controls
                              controlsList="nodownload"
                              autoPlay
                              playsInline
                              preload="metadata"
                              className="w-full h-full object-contain"
                              src={streamingApi.buildPlaybackUrl(item.id)}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {(item.summaryText || item.keyTopics.length > 0 || item.actionItems.length > 0 || item.transcriptText || (isAdmin && item.canRefreshSummary)) && (
                  <div className="border-t bg-muted/30 px-4 py-2 space-y-2">
                    {(item.summaryText || item.keyTopics.length > 0 || item.actionItems.length > 0 || (isAdmin && item.canRefreshSummary)) && (
                      <button
                        type="button"
                        onClick={() => toggleSummary(item.id)}
                        className="flex items-center justify-between gap-2 w-full py-1"
                      >
                        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">
                          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expandedSummaries.has(item.id) ? "rotate-0" : "-rotate-90"}`} />
                          <Sparkles className="h-3.5 w-3.5" />
                          AI Summary
                        </div>
                        {isAdmin && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            disabled={regenerating.has(item.id)}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              void handleRegenerate(item.id);
                            }}
                            data-testid={`recording-regenerate-${item.id}`}
                          >
                            {regenerating.has(item.id) ? (
                              <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                            )}
                            Regenerate
                          </Button>
                        )}
                      </button>
                    )}
                    {expandedSummaries.has(item.id) && (
                      <div className="space-y-3 pb-1">
                        {!item.summaryText && !item.keyTopics.length && !item.actionItems.length && isAdmin && (
                          <p className="text-xs text-muted-foreground italic">
                            No summary yet.
                          </p>
                        )}
                        {item.summaryText && (
                          <p className="text-sm leading-relaxed text-foreground/90" data-testid={`recording-summary-${item.id}`}>
                            {item.summaryText}
                          </p>
                        )}
                        {item.keyTopics.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {item.keyTopics.map((kt) => (
                              <Badge
                                key={kt}
                                variant="secondary"
                                className="cursor-pointer hover:bg-primary hover:text-primary-foreground"
                                onClick={() => setTopic(kt)}
                              >
                                {kt}
                              </Badge>
                            ))}
                          </div>
                        )}
                        {item.actionItems.length > 0 && (
                          <div>
                            <button
                              type="button"
                              onClick={() => toggleActions(item.id)}
                              className="flex items-center gap-1 text-xs font-medium text-foreground/80 hover:text-foreground"
                              data-testid={`recording-actions-toggle-${item.id}`}
                            >
                              <ChevronDown
                                className={`h-3.5 w-3.5 transition-transform ${actionsExpanded ? "rotate-0" : "-rotate-90"}`}
                              />
                              Action items ({item.actionItems.length})
                            </button>
                            {actionsExpanded && (
                              <ul className="mt-2 ml-5 list-disc space-y-1 text-sm text-foreground/85">
                                {item.actionItems.map((a, i) => (
                                  <li key={`${item.id}-action-${i}`}>{a}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    {item.transcriptText && (
                      <div>
                        <button
                          type="button"
                          onClick={() => toggleTranscript(item.id)}
                          className="flex items-center gap-1 text-xs font-medium text-foreground/80 hover:text-foreground py-1"
                          data-testid={`recording-transcript-toggle-${item.id}`}
                        >
                          <ChevronDown
                            className={`h-3.5 w-3.5 transition-transform ${expandedTranscripts.has(item.id) ? "rotate-0" : "-rotate-90"}`}
                          />
                          Full transcript
                        </button>
                        {expandedTranscripts.has(item.id) && (
                          <pre
                            className="mt-2 max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-background/60 p-3 text-xs leading-relaxed text-foreground/85 font-sans"
                            data-testid={`recording-transcript-${item.id}`}
                          >
                            {item.transcriptText}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {cursor && (
        <div className="flex justify-center pt-4">
          <Button
            variant="outline"
            onClick={() => void loadPage({ cursor, q: debouncedQuery || undefined, topic: topic || undefined })}
            disabled={loadingMore}
            data-testid="recordings-load-more"
          >
            {loadingMore ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
            Load more
          </Button>
        </div>
      )}
    </div>
  );
}

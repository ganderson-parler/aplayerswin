import { useState, useEffect, useCallback } from "react";
import { useToast } from "@/hooks/use-toast";
import { assertArray } from "@/lib/api-shape";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Loader2,
  Plus,
  Trash2,
  TestTube,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Globe,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Pencil,
} from "lucide-react";

import { getApiBaseUrl } from "@/lib/capacitor";
import { EmptyState } from "@/components/ui/empty-state";

const TOKEN_KEY = "lns_auth_token";

interface WebhookSub {
  id: string;
  url: string;
  events: string[];
  isActive: boolean;
  failureCount: number;
  maxFailures: number;
  lastDeliveryAt: string | null;
  lastDeliveryStatus: number | null;
  createdAt: string;
  signingSecret?: string;
}

interface DeliveryLog {
  id: number;
  event: string;
  responseStatus: number | null;
  durationMs: number | null;
  attempt: number;
  success: boolean;
  createdAt: string;
}

const ALL_EVENTS = [
  "member.joined",
  "member.left",
  "card.published",
  "card.deleted",
  "purchase.completed",
  "enrollment.created",
  "enrollment.completed",
  "comment.created",
  "stream.started",
  "stream.ended",
];

async function apiFetch(path: string, options?: RequestInit) {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers: Record<string, string> = { ...((options?.headers as Record<string, string>) || {}) };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (options?.method && options.method !== "GET") headers["Content-Type"] = "application/json";
  const res = await fetch(`${getApiBaseUrl()}api${path}`, { ...options, headers });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Request failed");
  return json.data;
}

export default function AdminIntegrationsPage() {
  const { toast } = useToast();
  const [webhooks, setWebhooks] = useState<WebhookSub[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [newUrl, setNewUrl] = useState("");
  const [newEvents, setNewEvents] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<DeliveryLog[]>([]);
  const [loadingDeliveries, setLoadingDeliveries] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [editingWh, setEditingWh] = useState<WebhookSub | null>(null);
  const [editUrl, setEditUrl] = useState("");
  const [editEvents, setEditEvents] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const loadWebhooks = useCallback(async () => {
    try {
      setLoading(true);
      const data = await apiFetch("/integrations/webhooks");
      setWebhooks(data);
    } catch (err: unknown) {
      toast({ title: "Error", description: err instanceof Error ? err.message : "Failed to load webhooks", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { loadWebhooks(); }, [loadWebhooks]);

  async function handleCreate() {
    if (!newUrl || newEvents.length === 0) return;
    try {
      setCreating(true);
      const data = await apiFetch("/integrations/webhooks", {
        method: "POST",
        body: JSON.stringify({ url: newUrl, events: newEvents }),
      });
      setNewSecret(data.signingSecret);
      setNewUrl("");
      setNewEvents([]);
      await loadWebhooks();
      toast({ title: "Webhook created" });
    } catch (err: unknown) {
      toast({ title: "Error", description: err instanceof Error ? err.message : "Failed", variant: "destructive" });
    } finally {
      setCreating(false);
    }
  }

  function startEdit(wh: WebhookSub) {
    setEditingWh(wh);
    setEditUrl(wh.url);
    setEditEvents([...wh.events]);
  }

  async function handleSaveEdit() {
    if (!editingWh || !editUrl || editEvents.length === 0) return;
    try {
      setSaving(true);
      await apiFetch(`/integrations/webhooks/${editingWh.id}`, {
        method: "PATCH",
        body: JSON.stringify({ url: editUrl, events: editEvents }),
      });
      setEditingWh(null);
      await loadWebhooks();
      toast({ title: "Webhook updated" });
    } catch (err: unknown) {
      toast({ title: "Error", description: err instanceof Error ? err.message : "Failed", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  function toggleEditEvent(event: string) {
    setEditEvents((prev) => prev.includes(event) ? prev.filter((e) => e !== event) : [...prev, event]);
  }

  async function handleToggle(id: string, isActive: boolean) {
    try {
      await apiFetch(`/integrations/webhooks/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !isActive }),
      });
      await loadWebhooks();
    } catch (err: unknown) {
      toast({ title: "Error", description: err instanceof Error ? err.message : "Failed", variant: "destructive" });
    }
  }

  async function handleDelete(id: string) {
    try {
      await apiFetch(`/integrations/webhooks/${id}`, { method: "DELETE" });
      await loadWebhooks();
      toast({ title: "Webhook deleted" });
    } catch (err: unknown) {
      toast({ title: "Error", description: err instanceof Error ? err.message : "Failed", variant: "destructive" });
    }
  }

  async function handleTest(id: string) {
    try {
      setTestingId(id);
      const data = await apiFetch(`/integrations/webhooks/${id}/test`, { method: "POST" });
      toast({
        title: data.success ? "Test successful" : "Test failed",
        description: `Status: ${data.responseStatus} — ${data.durationMs}ms`,
        variant: data.success ? "default" : "destructive",
      });
      await loadWebhooks();
    } catch (err: unknown) {
      toast({ title: "Error", description: err instanceof Error ? err.message : "Failed", variant: "destructive" });
    } finally {
      setTestingId(null);
    }
  }

  async function handleExpand(id: string) {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    setLoadingDeliveries(true);
    try {
      const data = await apiFetch(`/integrations/webhooks/${id}/deliveries?limit=10`);
      setDeliveries(assertArray(data.data, "/api/integrations/deliveries"));
    } catch {
      setDeliveries([]);
    } finally {
      setLoadingDeliveries(false);
    }
  }

  function toggleEvent(event: string) {
    setNewEvents((prev) => prev.includes(event) ? prev.filter((e) => e !== event) : [...prev, event]);
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-serif font-bold text-foreground">Webhooks</h1>
          <p className="text-muted-foreground mt-1">Configure outbound webhooks for external integrations</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={loadWebhooks}>
            <RefreshCw className="w-4 h-4 mr-1" /> Refresh
          </Button>
          <Button size="sm" onClick={() => setShowCreate(!showCreate)}>
            <Plus className="w-4 h-4 mr-1" /> Add Webhook
          </Button>
        </div>
      </div>

      {newSecret && (
        <Card className="border-amber-500/50 bg-amber-50 dark:bg-amber-950/20">
          <CardContent className="p-4">
            <p className="font-medium text-amber-800 dark:text-amber-200 mb-2">Signing Secret (copy now — shown only once)</p>
            <code className="block p-2 bg-white dark:bg-black rounded text-sm break-all">{newSecret}</code>
            <Button variant="ghost" size="sm" className="mt-2" onClick={() => setNewSecret(null)}>Dismiss</Button>
          </CardContent>
        </Card>
      )}

      {showCreate && (
        <Card>
          <CardContent className="p-6 space-y-4">
            <div>
              <label className="text-sm font-medium text-foreground mb-1 block">Endpoint URL</label>
              <Input placeholder="https://hooks.example.com/webhook" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} />
            </div>
            <div>
              <label className="text-sm font-medium text-foreground mb-2 block">Events</label>
              <div className="flex flex-wrap gap-2">
                {ALL_EVENTS.map((event) => (
                  <Badge
                    key={event}
                    variant={newEvents.includes(event) ? "default" : "outline"}
                    className="cursor-pointer select-none"
                    onClick={() => toggleEvent(event)}
                  >
                    {event}
                  </Badge>
                ))}
              </div>
            </div>
            <div className="flex gap-2">
              <Button onClick={handleCreate} disabled={creating || !newUrl || newEvents.length === 0}>
                {creating && <Loader2 className="w-4 h-4 mr-1 animate-spin" />} Create Webhook
              </Button>
              <Button variant="ghost" onClick={() => setShowCreate(false)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {editingWh && (
        <Card className="border-primary/30">
          <CardContent className="p-6 space-y-4">
            <h3 className="text-sm font-medium">Edit Webhook</h3>
            <div>
              <label className="text-sm font-medium text-foreground mb-1 block">Endpoint URL</label>
              <Input value={editUrl} onChange={(e) => setEditUrl(e.target.value)} />
            </div>
            <div>
              <label className="text-sm font-medium text-foreground mb-2 block">Events</label>
              <div className="flex flex-wrap gap-2">
                {ALL_EVENTS.map((event) => (
                  <Badge
                    key={event}
                    variant={editEvents.includes(event) ? "default" : "outline"}
                    className="cursor-pointer select-none"
                    onClick={() => toggleEditEvent(event)}
                  >
                    {event}
                  </Badge>
                ))}
              </div>
            </div>
            <div className="flex gap-2">
              <Button onClick={handleSaveEdit} disabled={saving || !editUrl || editEvents.length === 0}>
                {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />} Save Changes
              </Button>
              <Button variant="ghost" onClick={() => setEditingWh(null)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {webhooks.length === 0 ? (
        <EmptyState
          icon={Globe}
          title="No webhooks configured"
          description="Add a webhook to push real-time event notifications to external services."
        />
      ) : (
        <div className="space-y-3">
          {webhooks.map((wh) => (
            <Card key={wh.id} className={!wh.isActive ? "opacity-60" : ""}>
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <code className="text-sm font-mono truncate">{wh.url}</code>
                      <Badge variant={wh.isActive ? "default" : "secondary"} className="shrink-0">
                        {wh.isActive ? "Active" : "Inactive"}
                      </Badge>
                      {wh.failureCount > 0 && (
                        <Badge variant="destructive" className="shrink-0">
                          {wh.failureCount} failures
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1 mt-2">
                      {wh.events.map((e) => (
                        <Badge key={e} variant="outline" className="text-xs">{e}</Badge>
                      ))}
                    </div>
                    {wh.lastDeliveryAt && (
                      <p className="text-xs text-muted-foreground mt-2">
                        Last delivery: {new Date(wh.lastDeliveryAt).toLocaleString()} — Status {wh.lastDeliveryStatus}
                      </p>
                    )}
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <Button variant="ghost" size="icon" onClick={() => startEdit(wh)} title="Edit">
                      <Pencil className="w-4 h-4" />
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => handleTest(wh.id)} disabled={testingId === wh.id} title="Test">
                      {testingId === wh.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <TestTube className="w-4 h-4" />}
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => handleToggle(wh.id, wh.isActive)} title={wh.isActive ? "Disable" : "Enable"}>
                      {wh.isActive ? <XCircle className="w-4 h-4" /> : <RotateCcw className="w-4 h-4" />}
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => handleExpand(wh.id)} title="Deliveries">
                      {expandedId === wh.id ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => handleDelete(wh.id)} title="Delete">
                      <Trash2 className="w-4 h-4 text-destructive" />
                    </Button>
                  </div>
                </div>

                {expandedId === wh.id && (
                  <div className="mt-4 border-t pt-4">
                    <h4 className="text-sm font-medium mb-2">Recent Deliveries</h4>
                    {loadingDeliveries ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : deliveries.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No deliveries yet</p>
                    ) : (
                      <div className="space-y-2">
                        {deliveries.map((d) => (
                          <div key={d.id} className="flex items-center gap-3 text-sm">
                            {d.success ? (
                              <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0" />
                            ) : (
                              <XCircle className="w-4 h-4 text-destructive shrink-0" />
                            )}
                            <span className="font-mono text-xs">{d.event}</span>
                            <span className="text-muted-foreground">
                              Status {d.responseStatus} — {d.durationMs}ms — Attempt {d.attempt}
                            </span>
                            <span className="text-muted-foreground ml-auto text-xs">
                              {new Date(d.createdAt).toLocaleString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

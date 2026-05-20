import { useState, useEffect, useCallback } from "react";
import { assertArray } from "@/lib/api-shape";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Loader2,
  Plus,
  Trash2,
  Key,
  Copy,
  Eye,
  EyeOff,
  ArrowDownToLine,
  CheckCircle2,
  XCircle,
  Clock,
  SkipForward,
} from "lucide-react";

import { getApiBaseUrl } from "@/lib/capacitor";
import { EmptyState } from "@/components/ui/empty-state";

const TOKEN_KEY = "lns_auth_token";

interface ApiKey {
  id: number;
  label: string;
  keyPrefix: string;
  rawKey?: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface InboundEvent {
  id: number;
  apiKeyId: number;
  eventType: string;
  externalId: string | null;
  payload: Record<string, unknown>;
  status: string;
  errorMessage: string | null;
  processedAt: string | null;
  createdAt: string;
}

async function apiFetch(path: string, opts?: RequestInit) {
  const token = localStorage.getItem(TOKEN_KEY);
  const res = await fetch(`${getApiBaseUrl()}api${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...opts?.headers },
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Request failed");
  return json.data;
}

export default function AdminInboundPage() {
  const { toast } = useToast();
  const [tab, setTab] = useState<"keys" | "events">("keys");
  const [loading, setLoading] = useState(true);

  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [events, setEvents] = useState<InboundEvent[]>([]);
  const [stats, setStats] = useState<Record<string, number>>({});

  const [showCreate, setShowCreate] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newExpiry, setNewExpiry] = useState("");
  const [creating, setCreating] = useState(false);

  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<string | null>(null);

  const fetchKeys = useCallback(async () => {
    try {
      const data = await apiFetch("/admin/inbound/keys");
      setKeys(data);
    } catch (err: unknown) {
      toast({ title: "Error", description: err instanceof Error ? err.message : "Failed to load keys", variant: "destructive" });
    }
  }, [toast]);

  const fetchEvents = useCallback(async () => {
    try {
      const [evts, st] = await Promise.all([
        apiFetch("/admin/inbound/events?limit=50"),
        apiFetch("/admin/inbound/stats"),
      ]);
      setEvents(assertArray(evts?.data, "/admin/inbound/events"));
      setStats(st);
    } catch (err: unknown) {
      toast({ title: "Error", description: err instanceof Error ? err.message : "Failed to load events", variant: "destructive" });
    }
  }, [toast]);

  useEffect(() => {
    setLoading(true);
    Promise.all([fetchKeys(), fetchEvents()]).finally(() => setLoading(false));
  }, [fetchKeys, fetchEvents]);

  const handleCreateKey = async () => {
    if (!newLabel) return;
    setCreating(true);
    try {
      const data = await apiFetch("/admin/inbound/keys", {
        method: "POST",
        body: JSON.stringify({
          label: newLabel,
          expiresInDays: newExpiry ? parseInt(newExpiry, 10) : undefined,
        }),
      });
      setNewlyCreatedKey(data.rawKey);
      setShowCreate(false);
      setNewLabel(""); setNewExpiry("");
      toast({ title: "API key created", description: "Copy the key now — it won't be shown again" });
      fetchKeys();
    } catch (err: unknown) {
      toast({ title: "Error", description: err instanceof Error ? err.message : "Failed", variant: "destructive" });
    } finally {
      setCreating(false);
    }
  };

  const handleRevokeKey = async (id: number) => {
    try {
      await apiFetch(`/admin/inbound/keys/${id}`, { method: "DELETE" });
      toast({ title: "API key revoked" });
      fetchKeys();
    } catch (err: unknown) {
      toast({ title: "Error", description: err instanceof Error ? err.message : "Failed", variant: "destructive" });
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    toast({ title: "Copied to clipboard" });
  };

  const statusIcon = (status: string) => {
    switch (status) {
      case "processed": return <CheckCircle2 className="w-3.5 h-3.5 text-green-500" />;
      case "failed": return <XCircle className="w-3.5 h-3.5 text-destructive" />;
      case "skipped": return <SkipForward className="w-3.5 h-3.5 text-yellow-500" />;
      default: return <Clock className="w-3.5 h-3.5 text-muted-foreground" />;
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-serif font-bold text-foreground">Inbound API</h1>
        <p className="text-muted-foreground">Manage API keys and view inbound events from external systems</p>
      </div>

      {newlyCreatedKey && (
        <Card className="border-green-500/30 bg-green-500/5">
          <CardContent className="p-4">
            <p className="text-sm font-medium text-foreground mb-2">New API Key Created — Copy it now!</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 bg-background border rounded px-3 py-2 text-xs font-mono break-all">{newlyCreatedKey}</code>
              <Button variant="ghost" size="icon" onClick={() => copyToClipboard(newlyCreatedKey)}>
                <Copy className="w-4 h-4" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground mt-2">This key will not be shown again. Store it securely.</p>
            <Button variant="ghost" size="sm" className="mt-2" onClick={() => setNewlyCreatedKey(null)}>Dismiss</Button>
          </CardContent>
        </Card>
      )}

      <div className="flex gap-4 flex-wrap">
        {Object.entries(stats).map(([status, count]) => (
          <Card key={status} className="flex-1 min-w-[120px]">
            <CardContent className="p-4 text-center">
              <p className="text-2xl font-bold text-foreground">{count}</p>
              <p className="text-xs text-muted-foreground capitalize">{status}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="flex gap-2 border-b border-border">
        <button
          className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${tab === "keys" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          onClick={() => setTab("keys")}
        >
          API Keys ({keys.length})
        </button>
        <button
          className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${tab === "events" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          onClick={() => setTab("events")}
        >
          Events ({events.length})
        </button>
      </div>

      {tab === "keys" && (
        <div className="space-y-4">
          <Button onClick={() => setShowCreate(!showCreate)}>
            <Plus className="w-4 h-4 mr-1" /> Generate API Key
          </Button>

          {showCreate && (
            <Card>
              <CardContent className="p-6 space-y-4">
                <Input placeholder="Key label (e.g. GoHighLevel Production)" value={newLabel} onChange={(e) => setNewLabel(e.target.value)} />
                <Input placeholder="Expires in days (optional, e.g. 90)" type="number" value={newExpiry} onChange={(e) => setNewExpiry(e.target.value)} />
                <div className="flex gap-2">
                  <Button onClick={handleCreateKey} disabled={creating || !newLabel}>
                    {creating && <Loader2 className="w-4 h-4 mr-1 animate-spin" />} Generate Key
                  </Button>
                  <Button variant="ghost" onClick={() => setShowCreate(false)}>Cancel</Button>
                </div>
              </CardContent>
            </Card>
          )}

          {keys.length === 0 ? (
            <EmptyState
              icon={Key}
              title="No API keys"
              description="Generate an API key to let external systems push events into the brotherhood."
              action={
                <Button size="sm" onClick={() => setShowCreate(true)}>
                  <Plus className="w-4 h-4 mr-1" /> Generate Key
                </Button>
              }
            />
          ) : (
            <div className="space-y-3">
              {keys.map((key) => (
                <Card key={key.id} className={key.revokedAt ? "opacity-50" : ""}>
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <Key className="w-4 h-4 text-primary" />
                          <span className="font-medium text-foreground">{key.label}</span>
                          {key.revokedAt && <Badge variant="destructive">Revoked</Badge>}
                          {key.expiresAt && new Date(key.expiresAt) < new Date() && !key.revokedAt && (
                            <Badge variant="destructive">Expired</Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Prefix: <code className="bg-muted px-1 rounded">{key.keyPrefix}...</code>
                          {key.lastUsedAt && <> · Last used: {new Date(key.lastUsedAt).toLocaleString()}</>}
                          {key.expiresAt && <> · Expires: {new Date(key.expiresAt).toLocaleDateString()}</>}
                        </p>
                        <p className="text-xs text-muted-foreground">Created {new Date(key.createdAt).toLocaleString()}</p>
                      </div>
                      <div className="flex gap-1 shrink-0">
                        {!key.revokedAt && (
                          <Button variant="ghost" size="icon" onClick={() => handleRevokeKey(key.id)} title="Revoke">
                            <Trash2 className="w-4 h-4 text-destructive" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "events" && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <Button variant="outline" size="sm" onClick={fetchEvents}>
              <ArrowDownToLine className="w-4 h-4 mr-1" /> Refresh
            </Button>
          </div>

          {events.length === 0 ? (
            <EmptyState
              icon={ArrowDownToLine}
              title="No events received"
              description="Events will appear here when external systems send data through the API."
            />
          ) : (
            <div className="space-y-2">
              {events.map((evt) => (
                <Card key={evt.id}>
                  <CardContent className="p-3">
                    <div className="flex items-center gap-3">
                      {statusIcon(evt.status)}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-sm text-foreground">{evt.eventType}</span>
                          <Badge variant="outline" className="text-[10px]">{evt.status}</Badge>
                          {evt.externalId && <span className="text-xs text-muted-foreground">ext: {evt.externalId}</span>}
                        </div>
                        {evt.errorMessage && <p className="text-xs text-destructive mt-0.5">{evt.errorMessage}</p>}
                        <p className="text-xs text-muted-foreground">{new Date(evt.createdAt).toLocaleString()}</p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

import { useState, useEffect, useCallback } from "react";
import { useToast } from "@/hooks/use-toast";
import { assertArray } from "@/lib/api-shape";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from "@/components/ui/tooltip";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Loader2,
  Plus,
  Trash2,
  Play,
  Pause,
  Bot,
  Pencil,
  Activity,
  ChevronUp,
  ChevronDown,
  Zap,
  CheckCircle2,
  XCircle,
  Clock,
  Hash,
  Sparkles,
} from "lucide-react";

import { getApiBaseUrl } from "@/lib/capacitor";

const TOKEN_KEY = "lns_auth_token";

interface AgentTemplate {
  id: string;
  name: string;
  description: string | null;
  capabilities: string[] | null;
  defaultSystemPrompt: string | null;
  isSystem: boolean;
  isActive: boolean;
  createdAt: string;
}

interface Agent {
  id: string;
  templateId: string;
  name: string;
  systemPrompt: string | null;
  config: Record<string, unknown> | null;
  watchedTopicIds: string[] | null;
  status: string;
  maxCardsPerDay: number;
  cardsCreatedToday: number;
  botUserId: number | null;
  createdAt: string;
}

interface ActivityEntry {
  id: number;
  agentId: string;
  action: string;
  input: string | null;
  output: string | null;
  tokensUsed: number | null;
  durationMs: number | null;
  success: boolean;
  createdAt: string;
}

interface Topic {
  id: string;
  name: string;
  slug: string;
}

const ALL_CAPABILITIES = ["content_summary", "moderation", "welcome", "faq"];

const CAPABILITY_LABELS: Record<string, string> = {
  content_summary: "Content Summary",
  moderation: "Moderation",
  welcome: "Welcome",
  faq: "FAQ",
};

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

function TooltipButton({ label, children, ...props }: {
  label: string;
  children: React.ReactNode;
} & React.ComponentPropsWithoutRef<typeof Button>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" {...props}>{children}</Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function ExpandableText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const needsTruncation = text.length > 120;

  return (
    <div>
      <p className={`text-xs text-muted-foreground whitespace-pre-wrap ${!expanded && needsTruncation ? "line-clamp-2" : ""}`}>
        {text}
      </p>
      {needsTruncation && (
        <button
          className="text-xs text-primary hover:underline mt-0.5 flex items-center gap-0.5"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <>Show less <ChevronUp className="w-3 h-3" /></>
          ) : (
            <>Show more <ChevronDown className="w-3 h-3" /></>
          )}
        </button>
      )}
    </div>
  );
}

function CapabilityBadges({ capabilities, interactive, selected, onToggle }: {
  capabilities: string[];
  interactive?: boolean;
  selected?: string[];
  onToggle?: (cap: string) => void;
}) {
  const caps = interactive ? ALL_CAPABILITIES : capabilities;
  return (
    <div className="flex flex-wrap gap-1.5">
      {caps.map((cap) => {
        const isSelected = interactive ? (selected || []).includes(cap) : true;
        return (
          <Badge
            key={cap}
            variant={isSelected ? "default" : "outline"}
            className={interactive ? "cursor-pointer select-none transition-colors" : "text-xs"}
            onClick={interactive && onToggle ? () => onToggle(cap) : undefined}
          >
            {CAPABILITY_LABELS[cap] || cap}
          </Badge>
        );
      })}
    </div>
  );
}

function TopicSelector({ topics, selected, onChange }: {
  topics: Topic[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const toggle = (id: string) => {
    onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  };

  return (
    <div>
      <label className="text-sm font-medium text-foreground mb-2 block">Watched Topics</label>
      <p className="text-xs text-muted-foreground mb-2">Select which topics this agent monitors. Leave empty for all topics.</p>
      <div className="flex flex-wrap gap-1.5">
        {topics.map((topic) => (
          <Badge
            key={topic.id}
            variant={selected.includes(topic.id) ? "default" : "outline"}
            className="cursor-pointer select-none transition-colors"
            onClick={() => toggle(topic.id)}
          >
            <Hash className="w-3 h-3 mr-0.5" />
            {topic.name}
          </Badge>
        ))}
      </div>
    </div>
  );
}

function TopicBadges({ topicIds, topics }: { topicIds: string[] | null; topics: Topic[] }) {
  if (!topicIds || topicIds.length === 0) {
    return <Badge variant="outline" className="text-xs"><Hash className="w-3 h-3 mr-0.5" />All Topics</Badge>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {topicIds.map((id) => {
        const topic = topics.find((t) => t.id === id);
        return (
          <Badge key={id} variant="secondary" className="text-xs">
            <Hash className="w-3 h-3 mr-0.5" />
            {topic?.name || id}
          </Badge>
        );
      })}
    </div>
  );
}

export default function AdminAgentsPage() {
  const { toast } = useToast();
  const [templates, setTemplates] = useState<AgentTemplate[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"agents" | "templates">("agents");

  const [showCreateAgent, setShowCreateAgent] = useState(false);
  const [showCreateTemplate, setShowCreateTemplate] = useState(false);

  const [editingTemplate, setEditingTemplate] = useState<AgentTemplate | null>(null);
  const [editingAgent, setEditingAgent] = useState<Agent | null>(null);

  const [expandedAgent, setExpandedAgent] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);

  const [processing, setProcessing] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const [tpls, ags, topicsData] = await Promise.all([
        apiFetch("/agents/templates"),
        apiFetch("/agents"),
        apiFetch("/feed/topics").catch(() => null),
      ]);
      setTemplates(tpls);
      setAgents(ags);
      if (topicsData === null) {
        toast({ description: "Could not load topics — topic assignment may be unavailable" });
        setTopics([]);
      } else {
        const topicsList = Array.isArray(topicsData) ? topicsData : assertArray<any>(topicsData?.data, "/api/feed/topics");
        setTopics(topicsList);
      }
    } catch (err: unknown) {
      toast({ variant: "destructive", description: err instanceof Error ? err.message : "Failed to load" });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const handleExpandActivity = async (agentId: string) => {
    if (expandedAgent === agentId) { setExpandedAgent(null); return; }
    setExpandedAgent(agentId);
    setActivity([]);
    setActivityLoading(true);
    try {
      const data = await apiFetch(`/agents/${agentId}/activity?limit=10`);
      setActivity(assertArray(data?.data, `/agents/${agentId}/activity`));
    } catch { setActivity([]); }
    finally { setActivityLoading(false); }
  };

  const handleToggleAgent = async (id: string, currentStatus: string) => {
    const newStatus = currentStatus === "active" ? "paused" : "active";
    try {
      await apiFetch(`/agents/${id}`, { method: "PATCH", body: JSON.stringify({ status: newStatus }) });
      toast({ description: `Agent ${newStatus}` });
      fetchData();
    } catch (err: unknown) {
      toast({ variant: "destructive", description: err instanceof Error ? err.message : "Failed" });
    }
  };

  const handleDeleteAgent = async (id: string) => {
    try {
      await apiFetch(`/agents/${id}`, { method: "DELETE" });
      toast({ description: "Agent disabled" });
      fetchData();
    } catch (err: unknown) {
      toast({ variant: "destructive", description: err instanceof Error ? err.message : "Failed" });
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    try {
      await apiFetch(`/agents/templates/${id}`, { method: "DELETE" });
      toast({ description: "Template deactivated" });
      fetchData();
    } catch (err: unknown) {
      toast({ variant: "destructive", description: err instanceof Error ? err.message : "Failed" });
    }
  };

  const handleProcessAll = async () => {
    setProcessing(true);
    try {
      const result = await apiFetch("/agents/process", { method: "POST", body: JSON.stringify({}) });
      const successCount = result.results?.filter((r: { success: boolean }) => r.success).length || 0;
      const totalCount = result.results?.length || 0;
      toast({ description: `Processing complete: ${successCount}/${totalCount} tasks succeeded` });
      fetchData();
    } catch (err: unknown) {
      toast({ variant: "destructive", description: err instanceof Error ? err.message : "Failed" });
    } finally {
      setProcessing(false);
    }
  };

  const statusVariant = (s: string) => {
    switch (s) {
      case "active": return "default" as const;
      case "paused": return "secondary" as const;
      case "error": return "destructive" as const;
      default: return "outline" as const;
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
    <TooltipProvider>
    <div className="max-w-4xl space-y-6 animate-in fade-in duration-500">
      <div className="flex items-center justify-between">
        <header>
          <h1 className="text-3xl font-serif font-bold text-foreground mb-1">AI Agents</h1>
          <p className="text-muted-foreground">Manage AI agent templates and instances</p>
        </header>
        <Button variant="outline" onClick={handleProcessAll} disabled={processing}>
          {processing ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Zap className="w-4 h-4 mr-2" />}
          Run All Agents
        </Button>
      </div>

      <div className="flex gap-2 border-b border-border">
        <button
          className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${tab === "agents" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          onClick={() => setTab("agents")}
        >
          Instances ({agents.length})
        </button>
        <button
          className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${tab === "templates" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          onClick={() => setTab("templates")}
        >
          Templates ({templates.length})
        </button>
      </div>

      {tab === "agents" && (
        <div className="space-y-4">
          <Button onClick={() => setShowCreateAgent(true)}>
            <Plus className="w-4 h-4 mr-1" /> New Agent
          </Button>

          {agents.length === 0 ? (
            <EmptyState
              icon={Bot}
              title="No agents created"
              description="Create an agent from a template to start automating tasks for the brotherhood."
              action={
                <Button size="sm" onClick={() => setShowCreateAgent(true)}>
                  <Plus className="w-4 h-4 mr-1" /> New Agent
                </Button>
              }
            />
          ) : (
            <div className="space-y-3">
              {agents.map((agent) => {
                const tpl = templates.find((t) => t.id === agent.templateId);
                return (
                  <Card key={agent.id}>
                    <CardContent className="p-5">
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 mb-1.5">
                            <Bot className="w-5 h-5 text-primary shrink-0" />
                            <span className="font-semibold text-foreground text-base">{agent.name}</span>
                            <Badge variant={statusVariant(agent.status)}>{agent.status}</Badge>
                          </div>
                          <p className="text-sm text-muted-foreground mb-2">
                            Template: {tpl?.name || agent.templateId}
                            {" · "}Cards today: {agent.cardsCreatedToday}/{agent.maxCardsPerDay}
                          </p>
                          <div className="flex flex-wrap gap-2 items-start">
                            {tpl?.capabilities && (
                              <div className="flex flex-wrap gap-1">
                                {tpl.capabilities.map((cap) => (
                                  <Badge key={cap} variant="outline" className="text-xs">
                                    <Sparkles className="w-3 h-3 mr-0.5" />
                                    {CAPABILITY_LABELS[cap] || cap}
                                  </Badge>
                                ))}
                              </div>
                            )}
                            <TopicBadges topicIds={agent.watchedTopicIds} topics={topics} />
                          </div>
                          {agent.systemPrompt && (
                            <p className="text-xs text-muted-foreground mt-2 line-clamp-1 italic">
                              Prompt: {agent.systemPrompt}
                            </p>
                          )}
                        </div>
                        <div className="flex gap-1 shrink-0">
                          <TooltipButton label="Edit" onClick={() => setEditingAgent(agent)}>
                            <Pencil className="w-4 h-4" />
                          </TooltipButton>
                          <TooltipButton label={agent.status === "active" ? "Pause" : "Resume"} onClick={() => handleToggleAgent(agent.id, agent.status)}>
                            {agent.status === "active" ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                          </TooltipButton>
                          <TooltipButton label="Activity Log" onClick={() => handleExpandActivity(agent.id)}>
                            {expandedAgent === agent.id ? <ChevronUp className="w-4 h-4" /> : <Activity className="w-4 h-4" />}
                          </TooltipButton>
                          <TooltipButton label="Disable" onClick={() => handleDeleteAgent(agent.id)}>
                            <Trash2 className="w-4 h-4 text-destructive" />
                          </TooltipButton>
                        </div>
                      </div>

                      {expandedAgent === agent.id && (
                        <div className="mt-4 border-t pt-4">
                          <h4 className="text-sm font-medium mb-3 flex items-center gap-1.5">
                            <Activity className="w-4 h-4 text-primary" />
                            Recent Activity
                          </h4>
                          {activityLoading ? (
                            <div className="flex justify-center py-4">
                              <Loader2 className="w-5 h-5 animate-spin text-primary/50" />
                            </div>
                          ) : activity.length === 0 ? (
                            <p className="text-sm text-muted-foreground text-center py-4">No activity recorded</p>
                          ) : (
                            <div className="space-y-2 max-h-72 overflow-y-auto">
                              {activity.map((a) => (
                                <div key={a.id} className="border border-border rounded-lg p-3 space-y-1.5 bg-muted/30">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    {a.success ? (
                                      <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0" />
                                    ) : (
                                      <XCircle className="w-4 h-4 text-destructive shrink-0" />
                                    )}
                                    <span className="font-medium text-sm text-foreground">{CAPABILITY_LABELS[a.action] || a.action}</span>
                                    <div className="flex items-center gap-2 ml-auto text-xs text-muted-foreground">
                                      {a.tokensUsed != null && <span>{a.tokensUsed.toLocaleString()} tokens</span>}
                                      {a.durationMs != null && (
                                        <span className="flex items-center gap-0.5">
                                          <Clock className="w-3 h-3" />
                                          {a.durationMs < 1000 ? `${a.durationMs}ms` : `${(a.durationMs / 1000).toFixed(1)}s`}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  {a.output && (
                                    <ExpandableText text={a.output} />
                                  )}
                                  <p className="text-[11px] text-muted-foreground/70">
                                    {new Date(a.createdAt).toLocaleString()}
                                  </p>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === "templates" && (
        <div className="space-y-4">
          <Button onClick={() => setShowCreateTemplate(true)}>
            <Plus className="w-4 h-4 mr-1" /> New Template
          </Button>

          {templates.length === 0 ? (
            <EmptyState
              icon={Bot}
              title="No templates defined"
              description="Templates define what your agents can do. Create one to get started."
              action={
                <Button size="sm" onClick={() => setShowCreateTemplate(true)}>
                  <Plus className="w-4 h-4 mr-1" /> New Template
                </Button>
              }
            />
          ) : (
            <div className="space-y-3">
              {templates.map((tpl) => (
                <Card key={tpl.id} className={!tpl.isActive ? "opacity-50" : ""}>
                  <CardContent className="p-5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 mb-1.5">
                          <Sparkles className="w-5 h-5 text-primary shrink-0" />
                          <span className="font-semibold text-foreground text-base">{tpl.name}</span>
                          {tpl.isSystem && <Badge variant="secondary">System</Badge>}
                          {!tpl.isActive && <Badge variant="outline">Inactive</Badge>}
                        </div>
                        {tpl.description && <p className="text-sm text-muted-foreground mb-2">{tpl.description}</p>}
                        <div className="mb-2">
                          <CapabilityBadges capabilities={tpl.capabilities || []} />
                        </div>
                        {tpl.defaultSystemPrompt && (
                          <p className="text-xs text-muted-foreground line-clamp-2 italic bg-muted/50 rounded px-2 py-1.5">
                            {tpl.defaultSystemPrompt}
                          </p>
                        )}
                      </div>
                      <div className="flex gap-1 shrink-0">
                        <TooltipButton label="Edit" onClick={() => setEditingTemplate(tpl)}>
                          <Pencil className="w-4 h-4" />
                        </TooltipButton>
                        {!tpl.isSystem && tpl.isActive && (
                          <TooltipButton label="Deactivate" onClick={() => handleDeleteTemplate(tpl.id)}>
                            <Trash2 className="w-4 h-4 text-destructive" />
                          </TooltipButton>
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

      <CreateAgentDialog
        open={showCreateAgent}
        onClose={() => setShowCreateAgent(false)}
        templates={templates}
        topics={topics}
        onCreated={() => { setShowCreateAgent(false); fetchData(); }}
      />

      <CreateTemplateDialog
        open={showCreateTemplate}
        onClose={() => setShowCreateTemplate(false)}
        onCreated={() => { setShowCreateTemplate(false); fetchData(); }}
      />

      {editingTemplate && (
        <EditTemplateDialog
          template={editingTemplate}
          onClose={() => setEditingTemplate(null)}
          onSaved={() => { setEditingTemplate(null); fetchData(); }}
        />
      )}

      {editingAgent && (
        <EditAgentDialog
          agent={editingAgent}
          topics={topics}
          onClose={() => setEditingAgent(null)}
          onSaved={() => { setEditingAgent(null); fetchData(); }}
        />
      )}
    </div>
    </TooltipProvider>
  );
}

function CreateAgentDialog({ open, onClose, templates, topics, onCreated }: {
  open: boolean;
  onClose: () => void;
  templates: AgentTemplate[];
  topics: Topic[];
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [maxCards, setMaxCards] = useState(10);
  const [watchedTopicIds, setWatchedTopicIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const reset = () => { setName(""); setTemplateId(""); setPrompt(""); setMaxCards(10); setWatchedTopicIds([]); };

  const handleCreate = async () => {
    if (!name || !templateId) return;
    setSaving(true);
    try {
      await apiFetch("/agents", {
        method: "POST",
        body: JSON.stringify({
          templateId,
          name,
          systemPrompt: prompt || undefined,
          maxCardsPerDay: maxCards,
          watchedTopicIds: watchedTopicIds.length > 0 ? watchedTopicIds : undefined,
        }),
      });
      toast({ description: "Agent created" });
      reset();
      onCreated();
    } catch (err: unknown) {
      toast({ variant: "destructive", description: err instanceof Error ? err.message : "Failed" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Create New Agent</DialogTitle>
          <DialogDescription>Create an agent instance from a template</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Name</label>
            <Input placeholder="e.g. Welcome Bot" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Template</label>
            <select
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
            >
              <option value="">Select a template...</option>
              {templates.filter((t) => t.isActive).map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Custom System Prompt</label>
            <Textarea
              placeholder="Override the template's default prompt (optional)"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={3}
            />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Max Cards Per Day</label>
            <Input
              type="number"
              min={1}
              max={100}
              value={maxCards}
              onChange={(e) => setMaxCards(Number(e.target.value) || 10)}
            />
          </div>
          {topics.length > 0 && (
            <TopicSelector topics={topics} selected={watchedTopicIds} onChange={setWatchedTopicIds} />
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => { reset(); onClose(); }}>Cancel</Button>
          <Button onClick={handleCreate} disabled={saving || !name || !templateId}>
            {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
            Create Agent
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditAgentDialog({ agent, topics, onClose, onSaved }: {
  agent: Agent;
  topics: Topic[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState(agent.name);
  const [prompt, setPrompt] = useState(agent.systemPrompt || "");
  const [maxCards, setMaxCards] = useState(agent.maxCardsPerDay);
  const [watchedTopicIds, setWatchedTopicIds] = useState<string[]>(agent.watchedTopicIds || []);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (!name) return;
    setSaving(true);
    try {
      await apiFetch(`/agents/${agent.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name,
          systemPrompt: prompt,
          maxCardsPerDay: maxCards,
          watchedTopicIds,
        }),
      });
      toast({ description: "Agent updated" });
      onSaved();
    } catch (err: unknown) {
      toast({ variant: "destructive", description: err instanceof Error ? err.message : "Failed" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit Agent</DialogTitle>
          <DialogDescription>Update agent configuration</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">System Prompt</label>
            <Textarea
              placeholder="Custom system prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={4}
            />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Max Cards Per Day</label>
            <Input
              type="number"
              min={1}
              max={100}
              value={maxCards}
              onChange={(e) => setMaxCards(Number(e.target.value) || 10)}
            />
          </div>
          {topics.length > 0 && (
            <TopicSelector topics={topics} selected={watchedTopicIds} onChange={setWatchedTopicIds} />
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving || !name}>
            {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
            Save Changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CreateTemplateDialog({ open, onClose, onCreated }: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("");
  const [saving, setSaving] = useState(false);

  const reset = () => { setName(""); setDesc(""); setCapabilities([]); setPrompt(""); };

  const toggleCap = (cap: string) => {
    setCapabilities((prev) => prev.includes(cap) ? prev.filter((c) => c !== cap) : [...prev, cap]);
  };

  const handleCreate = async () => {
    if (!name || capabilities.length === 0) return;
    setSaving(true);
    try {
      await apiFetch("/agents/templates", {
        method: "POST",
        body: JSON.stringify({
          name,
          description: desc || undefined,
          capabilities,
          defaultSystemPrompt: prompt || undefined,
        }),
      });
      toast({ description: "Template created" });
      reset();
      onCreated();
    } catch (err: unknown) {
      toast({ variant: "destructive", description: err instanceof Error ? err.message : "Failed" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Create New Template</DialogTitle>
          <DialogDescription>Define capabilities and default behavior for agents</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Name</label>
            <Input placeholder="e.g. Community Greeter" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Description</label>
            <Input placeholder="What this template does (optional)" value={desc} onChange={(e) => setDesc(e.target.value)} />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground mb-2 block">Capabilities</label>
            <CapabilityBadges
              capabilities={ALL_CAPABILITIES}
              interactive
              selected={capabilities}
              onToggle={toggleCap}
            />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Default System Prompt</label>
            <Textarea
              placeholder="Instructions for agents using this template"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={4}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => { reset(); onClose(); }}>Cancel</Button>
          <Button onClick={handleCreate} disabled={saving || !name || capabilities.length === 0}>
            {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
            Create Template
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditTemplateDialog({ template, onClose, onSaved }: {
  template: AgentTemplate;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState(template.name);
  const [desc, setDesc] = useState(template.description || "");
  const [capabilities, setCapabilities] = useState<string[]>(template.capabilities || []);
  const [prompt, setPrompt] = useState(template.defaultSystemPrompt || "");
  const [saving, setSaving] = useState(false);

  const toggleCap = (cap: string) => {
    setCapabilities((prev) => prev.includes(cap) ? prev.filter((c) => c !== cap) : [...prev, cap]);
  };

  const handleSave = async () => {
    if (!name || capabilities.length === 0) return;
    setSaving(true);
    try {
      await apiFetch(`/agents/templates/${template.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name,
          description: desc,
          capabilities,
          defaultSystemPrompt: prompt,
        }),
      });
      toast({ description: "Template updated" });
      onSaved();
    } catch (err: unknown) {
      toast({ variant: "destructive", description: err instanceof Error ? err.message : "Failed" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit Template</DialogTitle>
          <DialogDescription>Update template configuration</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Description</label>
            <Input value={desc} onChange={(e) => setDesc(e.target.value)} />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground mb-2 block">Capabilities</label>
            <CapabilityBadges
              capabilities={ALL_CAPABILITIES}
              interactive
              selected={capabilities}
              onToggle={toggleCap}
            />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground mb-1 block">Default System Prompt</label>
            <Textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={4}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving || !name || capabilities.length === 0}>
            {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
            Save Changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

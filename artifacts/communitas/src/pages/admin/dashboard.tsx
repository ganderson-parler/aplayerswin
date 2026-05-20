import { getApiBaseUrl } from "@/lib/capacitor";
import { assertArray } from "@/lib/api-shape";
import { useState, useEffect, useCallback, useRef, type ComponentType } from "react";
import { useGetAdminDashboard, useGetAdminActivity, type AdminDashboardMemberGrowthItem, type AdminDashboardContentByTypeItem } from "@workspace/api-client-react";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { 
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription
} from "@/components/ui/dialog";
import { 
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import { 
  Users, 
  FileText, 
  MessageSquare, 
  Heart,
  TrendingUp,
  TrendingDown,
  Activity,
  Sparkles,
  Megaphone,
  Loader2,
  Bell,
  Mail,
  Filter,
  X,
  MapPin,
  Tag,
  CreditCard,
  Clock,
  UserPlus,
  AlertTriangle,
  Send,
  ChevronRight,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
} from "recharts";

const CHART_COLORS = [
  "hsl(var(--chart-1))",
  "hsl(var(--chart-2))",
  "hsl(var(--chart-3))",
  "hsl(var(--chart-4))",
  "hsl(var(--chart-5))",
];

type FilterPlan = { id: number; name: string };
type FilterRole = { id: number; name: string; color: string | null };

type AudienceFilters = {
  planIds: number[];
  roleIds: number[];
  location: string;
  activityDays: number | null;
  inactiveDays: number | null;
  joinedWithinDays: number | null;
};

const emptyFilters: AudienceFilters = {
  planIds: [],
  roleIds: [],
  location: "",
  activityDays: null,
  inactiveDays: null,
  joinedWithinDays: null,
};

function hasActiveFilters(f: AudienceFilters): boolean {
  return f.planIds.length > 0 || f.roleIds.length > 0 || f.location.trim() !== "" ||
    f.activityDays !== null || f.inactiveDays !== null || f.joinedWithinDays !== null;
}

export default function AdminDashboardPage() {
  const { toast } = useToast();
  const [isBroadcastOpen, setIsBroadcastOpen] = useState(false);
  const [broadcastStep, setBroadcastStep] = useState<"compose" | "confirm">("compose");
  const [deliveryMode, setDeliveryMode] = useState<"notification" | "dm">("notification");
  const [broadcastTitle, setBroadcastTitle] = useState("");
  const [broadcastBody, setBroadcastBody] = useState("");
  const [audienceType, setAudienceType] = useState<"everyone" | "filtered">("everyone");
  const [filters, setFilters] = useState<AudienceFilters>(emptyFilters);
  const [broadcastSending, setBroadcastSending] = useState(false);
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [availablePlans, setAvailablePlans] = useState<FilterPlan[]>([]);
  const [availableRoles, setAvailableRoles] = useState<FilterRole[]>([]);

  const { data: dashboardData, isLoading: isDashLoading } = useGetAdminDashboard({
    query: { queryKey: ["/api/admin/dashboard"] }
  });
  
  const { data: activityData, isLoading: isActLoading } = useGetAdminActivity({ limit: 5 }, {
    query: { queryKey: ["/api/admin/activity"] }
  });

  const stats = dashboardData?.data;
  const activities = assertArray<any>(activityData?.data, "/api/admin/activity");
  const trends = stats?.trends;

  const [streamHealth, setStreamHealth] = useState<{
    reaperClosuresLast24h: number;
    staleClosuresLast24h: number;
    webhookSuspect: boolean;
  } | null>(null);
  useEffect(() => {
    const token = localStorage.getItem("lns_auth_token");
    fetch(`${getApiBaseUrl()}api/streaming/health`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => r.json())
      .then((j) => setStreamHealth(j.data ?? null))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isBroadcastOpen) return;
    const token = localStorage.getItem("lns_auth_token");
    fetch(`${getApiBaseUrl()}api/admin/broadcast/filters`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(r => r.json())
      .then(d => {
        setAvailablePlans(d.data?.plans || []);
        setAvailableRoles(d.data?.roles || []);
      })
      .catch(() => {});
  }, [isBroadcastOpen]);

  const fetchPreview = useCallback(async () => {
    setPreviewLoading(true);
    try {
      const token = localStorage.getItem("lns_auth_token");
      const payload = {
        deliveryMode,
        title: broadcastTitle || "Preview",
        audience: {
          type: audienceType,
          filters: audienceType === "filtered" ? {
            planIds: filters.planIds.length > 0 ? filters.planIds : undefined,
            roleIds: filters.roleIds.length > 0 ? filters.roleIds : undefined,
            location: filters.location.trim() || undefined,
            activityDays: filters.activityDays || undefined,
            inactiveDays: filters.inactiveDays || undefined,
            joinedWithinDays: filters.joinedWithinDays || undefined,
          } : undefined,
        },
      };
      const res = await fetch(`${getApiBaseUrl()}api/admin/broadcast/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      setPreviewCount(json.data?.recipientCount ?? 0);
    } catch {
      setPreviewCount(null);
    } finally {
      setPreviewLoading(false);
    }
  }, [deliveryMode, audienceType, filters]);

  useEffect(() => {
    if (!isBroadcastOpen) return;
    const timer = setTimeout(fetchPreview, 300);
    return () => clearTimeout(timer);
  }, [isBroadcastOpen, fetchPreview]);

  const resetBroadcast = () => {
    setBroadcastStep("compose");
    setDeliveryMode("notification");
    setBroadcastTitle("");
    setBroadcastBody("");
    setAudienceType("everyone");
    setFilters(emptyFilters);
    setPreviewCount(null);
  };

  const handleBroadcastOpen = (open: boolean) => {
    setIsBroadcastOpen(open);
    if (!open) resetBroadcast();
  };

  const handleSend = async () => {
    if (!broadcastTitle.trim()) return;
    setBroadcastSending(true);
    try {
      const token = localStorage.getItem("lns_auth_token");
      const payload = {
        deliveryMode,
        title: broadcastTitle,
        body: broadcastBody || undefined,
        audience: {
          type: audienceType,
          filters: audienceType === "filtered" ? {
            planIds: filters.planIds.length > 0 ? filters.planIds : undefined,
            roleIds: filters.roleIds.length > 0 ? filters.roleIds : undefined,
            location: filters.location.trim() || undefined,
            activityDays: filters.activityDays || undefined,
            inactiveDays: filters.inactiveDays || undefined,
            joinedWithinDays: filters.joinedWithinDays || undefined,
          } : undefined,
        },
      };
      const res = await fetch(`${getApiBaseUrl()}api/admin/broadcast`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ variant: "destructive", title: "Error", description: json.error || "Failed to send." });
        return;
      }
      toast({ description: json.data.message });
      handleBroadcastOpen(false);
    } catch {
      toast({ variant: "destructive", title: "Error", description: "Failed to send broadcast." });
    } finally {
      setBroadcastSending(false);
    }
  };

  const togglePlanFilter = (planId: number) => {
    setFilters(prev => ({
      ...prev,
      planIds: prev.planIds.includes(planId)
        ? prev.planIds.filter(id => id !== planId)
        : [...prev.planIds, planId],
    }));
  };

  const toggleRoleFilter = (roleId: number) => {
    setFilters(prev => ({
      ...prev,
      roleIds: prev.roleIds.includes(roleId)
        ? prev.roleIds.filter(id => id !== roleId)
        : [...prev.roleIds, roleId],
    }));
  };

  const canProceed = broadcastTitle.trim().length > 0;

  const [testPushSending, setTestPushSending] = useState(false);
  const handleSendTestPush = async () => {
    setTestPushSending(true);
    try {
      const apiBase = getApiBaseUrl();
      const authToken = localStorage.getItem("lns_auth_token");
      const res = await fetch(`${apiBase}api/notifications/test-self`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
      });
      const json = await res.json();
      if (!res.ok) {
        toast({
          variant: "destructive",
          title: "Test push failed",
          description: json?.error || "Could not send test push.",
        });
        return;
      }
      const payload = json?.data ?? json;
      toast({
        title: payload?.sent > 0 ? "Test push sent" : "Test push could not deliver",
        description: payload?.message || "Check your device.",
        variant: payload?.sent > 0 ? "default" : "destructive",
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Test push failed",
        description: err instanceof Error ? err.message : "Network error.",
      });
    } finally {
      setTestPushSending(false);
    }
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Overview</h1>
          <p className="text-muted-foreground">Monitor your community's health and activity.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            className="gap-2"
            onClick={handleSendTestPush}
            disabled={testPushSending}
            data-testid="button-send-test-push"
          >
            {testPushSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            Send Test Push
          </Button>
        <Dialog open={isBroadcastOpen} onOpenChange={handleBroadcastOpen}>
          <DialogTrigger asChild>
            <Button variant="outline" className="gap-2">
              <Megaphone className="w-4 h-4" /> Broadcast
            </Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-[540px] max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="font-serif text-xl flex items-center gap-2">
                <Megaphone className="w-5 h-5 text-primary" />
                Broadcast Center
              </DialogTitle>
              <DialogDescription>
                Send targeted notifications or direct messages to your community.
              </DialogDescription>
            </DialogHeader>

            {broadcastStep === "compose" ? (
              <div className="space-y-5 py-2">
                <div>
                  <label className="text-sm font-medium text-foreground mb-2 block">Delivery Mode</label>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setDeliveryMode("notification")}
                      className={`flex flex-col items-center gap-2 p-4 rounded-lg border-2 transition-all ${
                        deliveryMode === "notification"
                          ? "border-primary bg-primary/5"
                          : "border-border hover:border-muted-foreground/30"
                      }`}
                    >
                      <Bell className={`w-5 h-5 ${deliveryMode === "notification" ? "text-primary" : "text-muted-foreground"}`} />
                      <span className={`text-sm font-medium ${deliveryMode === "notification" ? "text-primary" : "text-muted-foreground"}`}>
                        Notification
                      </span>
                      <span className="text-xs text-muted-foreground text-center">Appears in bell icon</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeliveryMode("dm")}
                      className={`flex flex-col items-center gap-2 p-4 rounded-lg border-2 transition-all ${
                        deliveryMode === "dm"
                          ? "border-primary bg-primary/5"
                          : "border-border hover:border-muted-foreground/30"
                      }`}
                    >
                      <Mail className={`w-5 h-5 ${deliveryMode === "dm" ? "text-primary" : "text-muted-foreground"}`} />
                      <span className={`text-sm font-medium ${deliveryMode === "dm" ? "text-primary" : "text-muted-foreground"}`}>
                        Direct Message
                      </span>
                      <span className="text-xs text-muted-foreground text-center">Sent to inbox</span>
                    </button>
                  </div>
                </div>

                <div className="border-t border-border" />

                <div>
                  <label className="text-sm font-medium text-foreground mb-2 block">Audience</label>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => { setAudienceType("everyone"); setFilters(emptyFilters); }}
                      className={`flex items-center gap-2 p-3 rounded-lg border-2 transition-all ${
                        audienceType === "everyone"
                          ? "border-primary bg-primary/5"
                          : "border-border hover:border-muted-foreground/30"
                      }`}
                    >
                      <Users className={`w-4 h-4 ${audienceType === "everyone" ? "text-primary" : "text-muted-foreground"}`} />
                      <span className={`text-sm font-medium ${audienceType === "everyone" ? "text-primary" : "text-muted-foreground"}`}>
                        Everyone
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setAudienceType("filtered")}
                      className={`flex items-center gap-2 p-3 rounded-lg border-2 transition-all ${
                        audienceType === "filtered"
                          ? "border-primary bg-primary/5"
                          : "border-border hover:border-muted-foreground/30"
                      }`}
                    >
                      <Filter className={`w-4 h-4 ${audienceType === "filtered" ? "text-primary" : "text-muted-foreground"}`} />
                      <span className={`text-sm font-medium ${audienceType === "filtered" ? "text-primary" : "text-muted-foreground"}`}>
                        Targeted
                      </span>
                    </button>
                  </div>
                </div>

                {audienceType === "filtered" && (
                  <div className="space-y-4 p-4 rounded-lg border border-border bg-muted/30">
                    {availablePlans.length > 0 && (
                      <div>
                        <label className="text-xs font-medium text-muted-foreground mb-1.5 flex items-center gap-1.5 uppercase tracking-wider">
                          <CreditCard className="w-3 h-3" /> Subscription Plan
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {availablePlans.map(plan => (
                            <Badge
                              key={plan.id}
                              variant={filters.planIds.includes(plan.id) ? "default" : "outline"}
                              className={`cursor-pointer transition-all ${
                                filters.planIds.includes(plan.id)
                                  ? "bg-primary text-primary-foreground"
                                  : "hover:bg-accent"
                              }`}
                              onClick={() => togglePlanFilter(plan.id)}
                            >
                              {plan.name}
                              {filters.planIds.includes(plan.id) && <X className="w-3 h-3 ml-1" />}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    )}

                    {availableRoles.length > 0 && (
                      <div>
                        <label className="text-xs font-medium text-muted-foreground mb-1.5 flex items-center gap-1.5 uppercase tracking-wider">
                          <Tag className="w-3 h-3" /> Role
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {availableRoles.map(role => (
                            <Badge
                              key={role.id}
                              variant={filters.roleIds.includes(role.id) ? "default" : "outline"}
                              className={`cursor-pointer gap-1 transition-all ${
                                filters.roleIds.includes(role.id)
                                  ? "bg-primary text-primary-foreground"
                                  : "hover:bg-accent"
                              }`}
                              onClick={() => toggleRoleFilter(role.id)}
                            >
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: role.color || "#6b7280" }}
                              />
                              {role.name}
                              {filters.roleIds.includes(role.id) && <X className="w-3 h-3 ml-1" />}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="text-xs font-medium text-muted-foreground mb-1.5 flex items-center gap-1.5 uppercase tracking-wider">
                        <MapPin className="w-3 h-3" /> Location
                      </label>
                      <Input
                        placeholder="e.g. Texas, Austin, California..."
                        value={filters.location}
                        onChange={(e) => setFilters(prev => ({ ...prev, location: e.target.value }))}
                        className="h-8 text-sm"
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="text-xs font-medium text-muted-foreground mb-1.5 flex items-center gap-1 uppercase tracking-wider">
                          <Clock className="w-3 h-3" /> Active
                        </label>
                        <Select
                          value={filters.activityDays?.toString() || "none"}
                          onValueChange={(v) => setFilters(prev => ({ ...prev, activityDays: v === "none" ? null : parseInt(v), inactiveDays: null }))}
                        >
                          <SelectTrigger className="h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">Any</SelectItem>
                            <SelectItem value="7">7 days</SelectItem>
                            <SelectItem value="30">30 days</SelectItem>
                            <SelectItem value="90">90 days</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div>
                        <label className="text-xs font-medium text-muted-foreground mb-1.5 flex items-center gap-1 uppercase tracking-wider">
                          <AlertTriangle className="w-3 h-3" /> Inactive
                        </label>
                        <Select
                          value={filters.inactiveDays?.toString() || "none"}
                          onValueChange={(v) => setFilters(prev => ({ ...prev, inactiveDays: v === "none" ? null : parseInt(v), activityDays: null }))}
                        >
                          <SelectTrigger className="h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">Any</SelectItem>
                            <SelectItem value="7">7+ days</SelectItem>
                            <SelectItem value="30">30+ days</SelectItem>
                            <SelectItem value="90">90+ days</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div>
                        <label className="text-xs font-medium text-muted-foreground mb-1.5 flex items-center gap-1 uppercase tracking-wider">
                          <UserPlus className="w-3 h-3" /> Joined
                        </label>
                        <Select
                          value={filters.joinedWithinDays?.toString() || "none"}
                          onValueChange={(v) => setFilters(prev => ({ ...prev, joinedWithinDays: v === "none" ? null : parseInt(v) }))}
                        >
                          <SelectTrigger className="h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">Any</SelectItem>
                            <SelectItem value="7">Last 7 days</SelectItem>
                            <SelectItem value="30">Last 30 days</SelectItem>
                            <SelectItem value="90">Last 90 days</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    {hasActiveFilters(filters) && (
                      <button
                        type="button"
                        onClick={() => setFilters(emptyFilters)}
                        className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1"
                      >
                        <X className="w-3 h-3" /> Clear all filters
                      </button>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-center py-2">
                  <div className={`flex items-center gap-2 px-4 py-2 rounded-full border ${
                    previewCount === 0 ? "border-destructive/30 bg-destructive/5" : "border-primary/30 bg-primary/5"
                  }`}>
                    {previewLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                    ) : (
                      <Users className={`w-4 h-4 ${previewCount === 0 ? "text-destructive" : "text-primary"}`} />
                    )}
                    <span className={`text-sm font-medium ${previewCount === 0 ? "text-destructive" : "text-foreground"}`}>
                      {previewLoading ? "Counting..." : `${previewCount ?? 0} member${previewCount === 1 ? "" : "s"} will receive this`}
                    </span>
                  </div>
                </div>

                <div className="border-t border-border" />

                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">Title *</label>
                  <Input
                    placeholder={deliveryMode === "dm" ? "e.g. Important update for you" : "e.g. Exclusive event this Friday"}
                    value={broadcastTitle}
                    onChange={(e) => setBroadcastTitle(e.target.value)}
                    maxLength={200}
                  />
                </div>
                <div>
                  <label className="text-sm font-medium text-foreground mb-1.5 block">
                    {deliveryMode === "dm" ? "Message" : "Body"} (optional)
                  </label>
                  <Textarea
                    placeholder={deliveryMode === "dm" ? "Write your message..." : "Add more details..."}
                    value={broadcastBody}
                    onChange={(e) => setBroadcastBody(e.target.value)}
                    rows={3}
                    maxLength={2000}
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-4 py-2">
                <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">Delivery</span>
                    <span className="text-sm font-medium flex items-center gap-1.5">
                      {deliveryMode === "notification" ? <Bell className="w-3.5 h-3.5" /> : <Mail className="w-3.5 h-3.5" />}
                      {deliveryMode === "notification" ? "Notification" : "Direct Message"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">Audience</span>
                    <span className="text-sm font-medium">
                      {audienceType === "everyone" ? "Everyone" : "Targeted"}
                    </span>
                  </div>
                  {audienceType === "filtered" && hasActiveFilters(filters) && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {filters.planIds.map(id => {
                        const plan = availablePlans.find(p => p.id === id);
                        return plan ? <Badge key={`plan-${id}`} variant="secondary" className="text-xs">{plan.name}</Badge> : null;
                      })}
                      {filters.roleIds.map(id => {
                        const role = availableRoles.find(r => r.id === id);
                        return role ? <Badge key={`role-${id}`} variant="secondary" className="text-xs">{role.name}</Badge> : null;
                      })}
                      {filters.location && <Badge variant="secondary" className="text-xs"><MapPin className="w-3 h-3 mr-1" />{filters.location}</Badge>}
                      {filters.activityDays && <Badge variant="secondary" className="text-xs">Active {filters.activityDays}d</Badge>}
                      {filters.inactiveDays && <Badge variant="secondary" className="text-xs">Inactive {filters.inactiveDays}d+</Badge>}
                      {filters.joinedWithinDays && <Badge variant="secondary" className="text-xs">Joined {filters.joinedWithinDays}d</Badge>}
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">Recipients</span>
                    <span className="text-sm font-bold text-primary">{previewCount ?? 0}</span>
                  </div>
                  <div className="border-t border-border pt-3">
                    <p className="text-sm font-medium">{broadcastTitle}</p>
                    {broadcastBody && <p className="text-sm text-muted-foreground mt-1 whitespace-pre-wrap">{broadcastBody}</p>}
                  </div>
                </div>

                {deliveryMode === "dm" && (previewCount ?? 0) > 20 && (
                  <div className="flex items-start gap-2 p-3 rounded-lg border border-yellow-500/30 bg-yellow-500/5">
                    <AlertTriangle className="w-4 h-4 text-yellow-500 mt-0.5 shrink-0" />
                    <p className="text-xs text-muted-foreground">
                      Sending DMs to {previewCount} members will create individual conversations. This may take a moment.
                    </p>
                  </div>
                )}
              </div>
            )}

            <DialogFooter className="gap-2">
              {broadcastStep === "compose" ? (
                <>
                  <Button variant="ghost" onClick={() => handleBroadcastOpen(false)}>Cancel</Button>
                  <Button
                    onClick={() => setBroadcastStep("confirm")}
                    disabled={!canProceed || previewCount === 0}
                    className="gap-2"
                  >
                    Review <ChevronRight className="w-4 h-4" />
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" onClick={() => setBroadcastStep("compose")}>Back</Button>
                  <Button
                    onClick={handleSend}
                    disabled={broadcastSending}
                    className="gap-2 bg-primary hover:bg-primary/90"
                  >
                    {broadcastSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    Send to {previewCount ?? 0} member{previewCount === 1 ? "" : "s"}
                  </Button>
                </>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
        </div>
      </header>

      {streamHealth?.webhookSuspect && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/20">
          <AlertTriangle className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" />
          <div className="text-sm">
            <p className="font-medium text-foreground">
              Streams are being closed automatically
            </p>
            <p className="text-muted-foreground mt-0.5">
              In the last 24h, {streamHealth.reaperClosuresLast24h + streamHealth.staleClosuresLast24h}{" "}
              live stream{streamHealth.reaperClosuresLast24h + streamHealth.staleClosuresLast24h === 1 ? " was" : "s were"}{" "}
              ended by the platform's safety net (
              {streamHealth.reaperClosuresLast24h} reaper, {streamHealth.staleClosuresLast24h} 4h&nbsp;timeout). The 100ms <span className="font-mono">session.close.success</span> webhook may not be configured — check Admin → Streaming.
            </p>
          </div>
        </div>
      )}

      {isDashLoading ? (
        <div className="h-32 rounded-xl border border-border bg-card flex items-center justify-center">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : stats ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard 
            title="Total Members" 
            value={stats.totalMembers} 
            subtitle={`${stats.activeMembers} active this week`}
            icon={Users} 
            trend={trends?.members}
          />
          <StatCard 
            title="Content Created" 
            value={stats.totalContent} 
            subtitle={`${stats.publishedContent} published`}
            icon={FileText} 
            trend={trends?.content}
          />
          <StatCard 
            title="Total Comments" 
            value={stats.totalComments || 0} 
            icon={MessageSquare} 
            trend={trends?.comments}
          />
          <StatCard 
            title="Total Likes" 
            value={stats.totalLikes || 0} 
            icon={Heart} 
            trend={trends?.likes}
          />
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-card border border-border rounded-xl p-6 shadow-sm">
            <h2 className="text-xl font-serif font-semibold text-foreground mb-6">Growth Over Time</h2>
            <GrowthChart data={stats?.memberGrowth || []} />
          </div>
          
          <div className="bg-card border border-border rounded-xl p-6 shadow-sm">
            <h2 className="text-xl font-serif font-semibold text-foreground mb-6">Content by Type</h2>
            <ContentTypeChart data={stats?.contentByType || []} />
          </div>
        </div>

        <div className="space-y-6">
          <div className="bg-card border border-border rounded-xl p-6 flex flex-col h-full shadow-sm">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-serif font-semibold text-foreground flex items-center gap-2">
                <Activity className="w-5 h-5 text-primary" />
                Recent Activity
              </h2>
            </div>
            
            <div className="flex-1 space-y-6">
              {isActLoading ? (
                <div className="flex justify-center py-8">
                  <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                </div>
              ) : activities.length > 0 ? (
                activities.map((act) => (
                  <div key={act.id} className="relative pl-6 border-l-2 border-border last:border-transparent pb-6 last:pb-0">
                    <div className="absolute w-3 h-3 bg-card border-2 border-primary rounded-full -left-[7px] top-1" />
                    <p className="text-sm text-foreground/80 leading-snug">{act.description}</p>
                    <div className="flex items-center gap-2 mt-2 text-xs text-muted-foreground">
                      {act.userName && <span className="text-primary">{act.userName}</span>}
                      {act.userName && <span>•</span>}
                      <span>{formatDistanceToNow(new Date(act.createdAt), { addSuffix: true })}</span>
                    </div>
                  </div>
                ))
              ) : (
                <p className="text-muted-foreground text-sm text-center py-8">No recent activity.</p>
              )}
            </div>
            
            <div className="mt-6 pt-4 border-t border-border text-sm text-muted-foreground flex items-center justify-center gap-1 font-medium">
              Activity Log
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function useCountUp(target: number, durationMs = 900) {
  const [display, setDisplay] = useState(target);
  const startedRef = useRef(false);
  const fromRef = useRef(0);
  useEffect(() => {
    if (!startedRef.current) {
      startedRef.current = true;
      fromRef.current = 0;
    } else {
      fromRef.current = display;
    }
    const from = fromRef.current;
    const to = target;
    if (from === to) {
      setDisplay(to);
      return;
    }
    let raf = 0;
    const startTs = performance.now();
    const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
    const tick = (now: number) => {
      const t = Math.min(1, (now - startTs) / durationMs);
      const v = from + (to - from) * easeOut(t);
      setDisplay(Math.round(v));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, durationMs]);
  return display;
}

function StatCard({ title, value, subtitle, icon: Icon, trend }: { 
  title: string; 
  value: number; 
  subtitle?: string; 
  icon: ComponentType<{ className?: string }>; 
  trend?: number | null;
}) {
  const hasTrend = trend !== null && trend !== undefined;
  const isPositive = hasTrend && trend >= 0;
  const animated = useCountUp(value);

  return (
    <div className="bg-card border border-border rounded-xl p-6 flex flex-col relative overflow-hidden group shadow-sm transition-all hover:border-primary/30 hover:shadow-md">
      <div className="absolute -right-4 -top-4 w-28 h-28 bg-primary/5 rounded-full blur-2xl group-hover:bg-primary/15 transition-colors" />
      <div
        aria-hidden="true"
        className="absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-primary/40 to-transparent opacity-0 group-hover:opacity-100 transition-opacity"
      />
      <div className="flex justify-between items-start mb-4">
        <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-primary/15 to-primary/5 flex items-center justify-center text-primary border border-primary/20 ring-1 ring-inset ring-white/5">
          <Icon className="w-5 h-5" />
        </div>
        {hasTrend ? (
          <span className={`text-xs font-semibold px-2 py-1 rounded-full flex items-center gap-1 tabular-nums-feature ${
            isPositive 
              ? "text-emerald-500 bg-emerald-500/10 border border-emerald-500/20" 
              : "text-red-500 bg-red-500/10 border border-red-500/20"
          }`}>
            {isPositive ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
            {isPositive ? "+" : ""}{trend}%
          </span>
        ) : (
          <span className="text-xs font-semibold text-primary bg-primary/10 border border-primary/20 px-2 py-1 rounded-full flex items-center gap-1">
            <Sparkles className="w-3 h-3" /> New
          </span>
        )}
      </div>
      <div>
        <h3 className="text-4xl font-bold text-foreground mb-1 tracking-tight tabular-nums-feature">
          {animated.toLocaleString()}
        </h3>
        <p className="text-sm text-muted-foreground font-medium">{title}</p>
        {subtitle && <p className="text-xs text-muted-foreground/70 mt-2">{subtitle}</p>}
      </div>
    </div>
  );
}

function GrowthChart({ data }: { data: AdminDashboardMemberGrowthItem[] }) {
  if (!data || data.length === 0) {
    return (
      <div className="h-64 flex items-center justify-center border border-border rounded-lg border-dashed bg-muted/50">
        <p className="text-muted-foreground text-sm">No growth data available yet.</p>
      </div>
    );
  }

  const chartData = data.map((d) => ({
    date: d.date.slice(5),
    members: d.count,
  }));

  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={chartData} margin={{ top: 8, right: 20, left: 0, bottom: 5 }}>
          <defs>
            <linearGradient id="growthGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.45} />
              <stop offset="55%" stopColor="hsl(var(--primary))" stopOpacity={0.18} />
              <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} />
            </linearGradient>
          </defs>
          <XAxis
            dataKey="date"
            stroke="hsl(var(--muted-foreground))"
            tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            stroke="hsl(var(--muted-foreground))"
            tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            allowDecimals={false}
            width={32}
          />
          <Tooltip
            cursor={{ stroke: "hsl(var(--primary) / 0.4)", strokeWidth: 1, strokeDasharray: "3 3" }}
            contentStyle={{
              backgroundColor: "hsl(var(--popover) / 0.92)",
              backdropFilter: "blur(12px)",
              WebkitBackdropFilter: "blur(12px)",
              border: "1px solid hsl(var(--border) / 0.6)",
              borderRadius: "10px",
              color: "hsl(var(--popover-foreground))",
              fontSize: "13px",
              boxShadow: "0 8px 24px hsl(var(--background) / 0.4)",
            }}
            labelStyle={{ color: "hsl(var(--muted-foreground))" }}
          />
          <Area
            type="monotone"
            dataKey="members"
            stroke="hsl(var(--primary))"
            strokeWidth={2.25}
            fill="url(#growthGradient)"
            activeDot={{ fill: "hsl(var(--primary))", r: 5, strokeWidth: 2, stroke: "hsl(var(--card))" }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function ContentTypeChart({ data }: { data: AdminDashboardContentByTypeItem[] }) {
  if (!data || data.length === 0) {
    return (
      <div className="h-64 flex items-center justify-center border border-border rounded-lg border-dashed bg-muted/50">
        <p className="text-muted-foreground text-sm">No content data available yet.</p>
      </div>
    );
  }

  const chartData = data.map((d) => ({
    name: d.type.charAt(0).toUpperCase() + d.type.slice(1),
    value: d.count,
  }));
  const total = chartData.reduce((sum, d) => sum + d.value, 0);

  return (
    <div className="h-64 relative">
      <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none pr-0 md:pr-24">
        <span className="text-3xl font-bold text-foreground tracking-tight tabular-nums-feature leading-none">
          {total.toLocaleString()}
        </span>
        <span className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground/80 mt-1.5">
          {total === 1 ? "Item" : "Items"}
        </span>
      </div>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={chartData}
            cx="50%"
            cy="50%"
            innerRadius={68}
            outerRadius={88}
            paddingAngle={3}
            dataKey="value"
            stroke="hsl(var(--card))"
            strokeWidth={2}
            cornerRadius={4}
          >
            {chartData.map((_entry, index) => (
              <Cell key={`cell-${index}`} fill={CHART_COLORS[index % CHART_COLORS.length]} />
            ))}
          </Pie>
          <Tooltip
            contentStyle={{
              backgroundColor: "hsl(var(--popover) / 0.92)",
              backdropFilter: "blur(12px)",
              WebkitBackdropFilter: "blur(12px)",
              border: "1px solid hsl(var(--border) / 0.6)",
              borderRadius: "10px",
              color: "hsl(var(--popover-foreground))",
              fontSize: "13px",
              boxShadow: "0 8px 24px hsl(var(--background) / 0.4)",
            }}
          />
          <Legend
            layout="vertical"
            verticalAlign="middle"
            align="right"
            wrapperStyle={{ color: "hsl(var(--muted-foreground))", fontSize: "12px", paddingLeft: "12px" }}
            iconType="circle"
            iconSize={8}
          />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}

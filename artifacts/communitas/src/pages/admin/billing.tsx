import { getApiBaseUrl } from "@/lib/capacitor";
import { useState, useEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import { billingApi } from "@/lib/billing-api";
import { assertArray } from "@/lib/api-shape";
import { useListRoles, useListTopics, useGetIapHealth } from "@workspace/api-client-react";
import type { Role, Topic } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  CreditCard, Plus, Loader2, MoreVertical, Edit, EyeOff, Eye,
  DollarSign, Star, RefreshCw, ArrowLeft, ExternalLink, X, Tag, Hash, BookOpen, Lock, Smartphone,
} from "lucide-react";
import { format } from "date-fns";
import { EmptyState } from "@/components/ui/empty-state";

type Plan = {
  id: number; name: string; description: string | null;
  priceMonthly: number; priceAnnual: number;
  features: string[] | null; limits: Record<string, unknown> | null;
  stripeProductId: string | null; stripePriceIdMonthly: string | null; stripePriceIdAnnual: string | null;
  appleProductIdMonthly: string | null; appleProductIdAnnual: string | null;
  googleProductIdMonthly: string | null; googleProductIdAnnual: string | null;
  sortOrder: number; isActive: boolean; isFeatured: boolean;
  assignedRoleIds: number[] | null;
  gatedTopicIds: string[] | null;
  gatedCourseIds: string[] | null;
  createdAt: string;
};

type Course = {
  id: string; name: string;
};

type ViewMode = "list" | "detail";

export default function AdminBillingPage() {
  const { toast } = useToast();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<ViewMode>("list");
  const [selectedPlan, setSelectedPlan] = useState<Plan | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<Plan | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [priceMonthly, setPriceMonthly] = useState("");
  const [priceAnnual, setPriceAnnual] = useState("");
  const [features, setFeatures] = useState("");
  const [sortOrder, setSortOrder] = useState("0");
  const [isFeatured, setIsFeatured] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [selectedRoleIds, setSelectedRoleIds] = useState<number[]>([]);
  const [selectedTopicIds, setSelectedTopicIds] = useState<string[]>([]);
  const [selectedCourseIds, setSelectedCourseIds] = useState<string[]>([]);
  const [appleMonthlyId, setAppleMonthlyId] = useState("");
  const [appleAnnualId, setAppleAnnualId] = useState("");
  const [googleMonthlyId, setGoogleMonthlyId] = useState("");
  const [googleAnnualId, setGoogleAnnualId] = useState("");
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState<number | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);

  const { data: rolesData } = useListRoles({
    query: { queryKey: ["/api/roles"] }
  });
  const allRoles: Role[] = assertArray<Role>(rolesData?.data, "/api/roles");

  const { data: topicsData } = useListTopics(undefined, {
    query: { queryKey: ["/api/feed/topics"] }
  });
  const allTopics: Topic[] = assertArray<Topic>(topicsData?.data, "/api/feed/topics").filter((t: Topic) => t.type !== "course");

  useEffect(() => {
    const token = localStorage.getItem("lns_auth_token");
    fetch(`${getApiBaseUrl()}api/lms/courses`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(r => r.json())
      .then(d => setCourses(assertArray<{ id: string; name: string }>(d.data, "/lms/courses").map((c) => ({ id: c.id, name: c.name }))))
      .catch(() => {});
  }, []);

  const loadPlans = async () => {
    setLoading(true);
    try {
      const data = await billingApi.adminListPlans();
      setPlans(data);
    } catch {
      toast({ variant: "destructive", description: "Failed to load plans" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadPlans(); }, []);

  const openCreate = () => {
    setEditingPlan(null);
    setName("");
    setDescription("");
    setPriceMonthly("");
    setPriceAnnual("");
    setFeatures("");
    setSortOrder("0");
    setIsFeatured(false);
    setIsActive(true);
    setSelectedRoleIds([]);
    setSelectedTopicIds([]);
    setSelectedCourseIds([]);
    setAppleMonthlyId("");
    setAppleAnnualId("");
    setGoogleMonthlyId("");
    setGoogleAnnualId("");
    setDialogOpen(true);
  };

  const openEdit = (plan: Plan) => {
    setEditingPlan(plan);
    setName(plan.name);
    setDescription(plan.description || "");
    setPriceMonthly(String(plan.priceMonthly));
    setPriceAnnual(String(plan.priceAnnual));
    setFeatures((plan.features || []).join("\n"));
    setSortOrder(String(plan.sortOrder));
    setIsFeatured(plan.isFeatured);
    setIsActive(plan.isActive);
    setSelectedRoleIds(plan.assignedRoleIds || []);
    setSelectedTopicIds(plan.gatedTopicIds || []);
    setSelectedCourseIds(plan.gatedCourseIds || []);
    setAppleMonthlyId(plan.appleProductIdMonthly || "");
    setAppleAnnualId(plan.appleProductIdAnnual || "");
    setGoogleMonthlyId(plan.googleProductIdMonthly || "");
    setGoogleAnnualId(plan.googleProductIdAnnual || "");
    setDialogOpen(true);
  };

  const savePlan = async () => {
    if (!name.trim()) return;
    setSaving(true);
    try {
      const data = {
        name: name.trim(),
        description: description.trim() || undefined,
        priceMonthly: parseInt(priceMonthly) || 0,
        priceAnnual: parseInt(priceAnnual) || 0,
        features: features.split("\n").map(f => f.trim()).filter(Boolean),
        sortOrder: parseInt(sortOrder) || 0,
        isFeatured,
        isActive,
        assignedRoleIds: selectedRoleIds.length > 0 ? selectedRoleIds : [],
        gatedTopicIds: selectedTopicIds.length > 0 ? selectedTopicIds : [],
        gatedCourseIds: selectedCourseIds.length > 0 ? selectedCourseIds : [],
        appleProductIdMonthly: appleMonthlyId.trim() || null,
        appleProductIdAnnual: appleAnnualId.trim() || null,
        googleProductIdMonthly: googleMonthlyId.trim() || null,
        googleProductIdAnnual: googleAnnualId.trim() || null,
      };
      if (editingPlan) {
        await billingApi.adminUpdatePlan(editingPlan.id, data);
        toast({ description: "Plan updated" });
      } else {
        await billingApi.adminCreatePlan(data);
        toast({ description: "Plan created" });
      }
      setDialogOpen(false);
      loadPlans();
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setSaving(false);
    }
  };

  const togglePlanVisibility = async (plan: Plan) => {
    try {
      await billingApi.adminUpdatePlan(plan.id, { isActive: !plan.isActive });
      toast({
        description: plan.isActive
          ? "Plan hidden from new buyers"
          : "Plan is now visible to new buyers",
      });
      loadPlans();
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    }
  };

  const syncStripe = async (id: number) => {
    setSyncing(id);
    try {
      await billingApi.adminSyncStripe(id);
      toast({ description: "Plan synced to Stripe" });
      loadPlans();
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setSyncing(null);
    }
  };

  const formatPrice = (cents: number) => {
    return `$${(cents / 100).toFixed(2)}`;
  };

  const openDetail = (plan: Plan) => {
    setSelectedPlan(plan);
    setView("detail");
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {view === "detail" && (
        <Button variant="ghost" size="sm" className="gap-1 -ml-2" onClick={() => { setView("list"); setSelectedPlan(null); }}>
          <ArrowLeft className="w-4 h-4" /> Back
        </Button>
      )}

      {view === "list" && (
        <>
          <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
            <div>
              <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Billing Plans</h1>
              <p className="text-muted-foreground">Manage subscription plans, pricing, and Stripe integration.</p>
            </div>
            <Button onClick={openCreate} className="gap-2">
              <Plus className="w-4 h-4" /> New Plan
            </Button>
          </header>

          <IapHealthTile />


          {plans.length === 0 ? (
            <EmptyState
              icon={CreditCard}
              title="No plans yet"
              description="Create your first subscription plan to start charging members."
              action={
                <Button onClick={openCreate} className="gap-2">
                  <Plus className="w-4 h-4" /> Create Plan
                </Button>
              }
            />
          ) : (
            <div className="grid gap-4">
              {plans.map((plan) => (
                <div
                  key={plan.id}
                  className={`bg-card border rounded-xl p-5 hover:border-primary/30 transition-colors cursor-pointer group ${
                    !plan.isActive ? "opacity-60 border-border" : plan.isFeatured ? "border-primary/50 ring-1 ring-primary/20" : "border-border"
                  }`}
                  onClick={() => openDetail(plan)}
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <h3 className="text-lg font-semibold text-foreground group-hover:text-primary transition-colors truncate">
                          {plan.name}
                        </h3>
                        {plan.isFeatured && (
                          <Badge className="gap-1 text-xs bg-primary/10 text-primary border-primary/20">
                            <Star className="w-3 h-3" /> Featured
                          </Badge>
                        )}
                        {!plan.isActive && <Badge variant="secondary">Hidden</Badge>}
                        {plan.stripeProductId && (
                          <Badge variant="outline" className="text-xs gap-1">
                            <ExternalLink className="w-3 h-3" /> Stripe
                          </Badge>
                        )}
                      </div>
                      {plan.description && (
                        <p className="text-sm text-muted-foreground line-clamp-1 mb-2">{plan.description}</p>
                      )}
                      <div className="flex items-center gap-4 text-sm">
                        <span className="flex items-center gap-1 font-medium text-foreground">
                          <DollarSign className="w-3.5 h-3.5" /> {formatPrice(plan.priceMonthly)}/mo
                        </span>
                        <span className="text-muted-foreground">
                          {formatPrice(plan.priceAnnual)}/yr
                        </span>
                        {plan.features && (
                          <span className="text-xs text-muted-foreground">
                            {plan.features.length} features
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <div
                        className="flex items-center gap-2 rounded-md border border-border bg-background/50 px-2.5 py-1.5"
                        title={plan.isActive ? "Visible on checkout. Click to hide." : "Hidden from checkout. Click to show."}
                      >
                        {plan.isActive ? (
                          <Eye className="w-3.5 h-3.5 text-muted-foreground" />
                        ) : (
                          <EyeOff className="w-3.5 h-3.5 text-muted-foreground" />
                        )}
                        <Label htmlFor={`plan-visible-${plan.id}`} className="text-xs cursor-pointer select-none">
                          {plan.isActive ? "Visible" : "Hidden"}
                        </Label>
                        <Switch
                          id={`plan-visible-${plan.id}`}
                          checked={plan.isActive}
                          onCheckedChange={() => togglePlanVisibility(plan)}
                          aria-label={plan.isActive ? "Hide plan from new buyers" : "Show plan to new buyers"}
                        />
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1 text-xs"
                        disabled={syncing === plan.id}
                        onClick={() => syncStripe(plan.id)}
                      >
                        {syncing === plan.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3 h-3" />
                        )}
                        Sync Stripe
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-8 w-8">
                            <MoreVertical className="w-4 h-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => openEdit(plan)}>
                            <Edit className="w-4 h-4 mr-2" /> Edit
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onClick={() => togglePlanVisibility(plan)}>
                            {plan.isActive ? (
                              <><EyeOff className="w-4 h-4 mr-2" /> Hide plan</>
                            ) : (
                              <><Eye className="w-4 h-4 mr-2" /> Show plan</>
                            )}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {view === "detail" && selectedPlan && (
        <div className="space-y-6">
          <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <h1 className="text-2xl font-serif font-bold text-foreground">{selectedPlan.name}</h1>
                {selectedPlan.isFeatured && (
                  <Badge className="gap-1 text-xs bg-primary/10 text-primary border-primary/20">
                    <Star className="w-3 h-3" /> Featured
                  </Badge>
                )}
              </div>
              {selectedPlan.description && <p className="text-muted-foreground">{selectedPlan.description}</p>}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => syncStripe(selectedPlan.id)} disabled={syncing === selectedPlan.id}>
                {syncing === selectedPlan.id ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <RefreshCw className="w-4 h-4 mr-1" />}
                Sync Stripe
              </Button>
              <Button variant="outline" size="sm" onClick={() => openEdit(selectedPlan)}>
                <Edit className="w-4 h-4 mr-1" /> Edit
              </Button>
            </div>
          </header>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="bg-card border border-border rounded-xl p-5">
              <p className="text-sm text-muted-foreground mb-1">Monthly Price</p>
              <p className="text-2xl font-bold text-foreground">{formatPrice(selectedPlan.priceMonthly)}</p>
            </div>
            <div className="bg-card border border-border rounded-xl p-5">
              <p className="text-sm text-muted-foreground mb-1">Annual Price</p>
              <p className="text-2xl font-bold text-foreground">{formatPrice(selectedPlan.priceAnnual)}</p>
            </div>
            <div className="bg-card border border-border rounded-xl p-5">
              <p className="text-sm text-muted-foreground mb-1">Sort Order</p>
              <p className="text-2xl font-bold text-foreground">{selectedPlan.sortOrder}</p>
            </div>
          </div>

          {selectedPlan.features && selectedPlan.features.length > 0 && (
            <div className="bg-card border border-border rounded-xl p-5">
              <h3 className="font-semibold text-foreground mb-3">Features</h3>
              <ul className="space-y-1.5">
                {selectedPlan.features.map((f, i) => (
                  <li key={`${f}-${i}`} className="flex items-center gap-2 text-sm text-muted-foreground">
                    <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />
                    {f}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="bg-card border border-border rounded-xl p-5">
            <h3 className="font-semibold text-foreground mb-3">Integration IDs</h3>
            <div className="grid gap-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Stripe Product</span>
                <span className="font-mono text-xs">{selectedPlan.stripeProductId || "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Stripe Monthly Price</span>
                <span className="font-mono text-xs">{selectedPlan.stripePriceIdMonthly || "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Stripe Annual Price</span>
                <span className="font-mono text-xs">{selectedPlan.stripePriceIdAnnual || "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Apple Monthly</span>
                <span className="font-mono text-xs">{selectedPlan.appleProductIdMonthly || "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Apple Annual</span>
                <span className="font-mono text-xs">{selectedPlan.appleProductIdAnnual || "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Google Monthly</span>
                <span className="font-mono text-xs">{selectedPlan.googleProductIdMonthly || "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Google Annual</span>
                <span className="font-mono text-xs">{selectedPlan.googleProductIdAnnual || "—"}</span>
              </div>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            Created {format(new Date(selectedPlan.createdAt), "MMM d, yyyy 'at' h:mm a")}
          </p>
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingPlan ? "Edit Plan" : "New Plan"}</DialogTitle>
            <DialogDescription>
              {editingPlan ? "Update the subscription plan details." : "Create a new subscription plan. Prices are in cents (e.g. 2900 = $29.00)."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Name</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Brotherhood Pro" />
            </div>
            <div>
              <Label>Description</Label>
              <Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Full access to all courses..." rows={2} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Monthly Price (cents)</Label>
                <Input type="number" value={priceMonthly} onChange={(e) => setPriceMonthly(e.target.value)} placeholder="2900" />
              </div>
              <div>
                <Label>Annual Price (cents)</Label>
                <Input type="number" value={priceAnnual} onChange={(e) => setPriceAnnual(e.target.value)} placeholder="24900" />
              </div>
            </div>
            <div>
              <Label>Features (one per line)</Label>
              <Textarea value={features} onChange={(e) => setFeatures(e.target.value)} placeholder={"All courses\nPremium content\nPriority support"} rows={4} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Sort Order</Label>
                <Input type="number" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} placeholder="0" />
              </div>
              <div className="flex items-center gap-2 pt-5">
                <Switch checked={isFeatured} onCheckedChange={setIsFeatured} />
                <Label>Featured Plan</Label>
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <Label htmlFor="plan-visible-toggle" className="text-sm font-medium">
                    Visible to new buyers
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    When off, this plan is hidden from the checkout page. Existing subscribers
                    on this plan are unaffected — only new purchases are blocked.
                  </p>
                </div>
                <Switch
                  id="plan-visible-toggle"
                  checked={isActive}
                  onCheckedChange={setIsActive}
                />
              </div>
            </div>
            <div>
              <Label className="flex items-center gap-1.5 mb-2">
                <Smartphone className="w-3.5 h-3.5" />
                In-App Purchase IDs
              </Label>
              <p className="text-xs text-muted-foreground mb-3">
                Map this plan to App Store and Google Play product IDs for native mobile purchases.
              </p>
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs text-muted-foreground">Apple Monthly</Label>
                    <Input
                      value={appleMonthlyId}
                      onChange={(e) => setAppleMonthlyId(e.target.value)}
                      placeholder="com.lionsnotsheep.monthly"
                      className="font-mono text-xs"
                    />
                  </div>
                  <div>
                    <Label className="text-xs text-muted-foreground">Apple Annual</Label>
                    <Input
                      value={appleAnnualId}
                      onChange={(e) => setAppleAnnualId(e.target.value)}
                      placeholder="com.lionsnotsheep.annual"
                      className="font-mono text-xs"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs text-muted-foreground">Google Monthly</Label>
                    <Input
                      value={googleMonthlyId}
                      onChange={(e) => setGoogleMonthlyId(e.target.value)}
                      placeholder="brotherhood_monthly"
                      className="font-mono text-xs"
                    />
                  </div>
                  <div>
                    <Label className="text-xs text-muted-foreground">Google Annual</Label>
                    <Input
                      value={googleAnnualId}
                      onChange={(e) => setGoogleAnnualId(e.target.value)}
                      placeholder="brotherhood_annual"
                      className="font-mono text-xs"
                    />
                  </div>
                </div>
              </div>
            </div>
            {allRoles.length > 0 && (
              <div>
                <Label className="flex items-center gap-1.5 mb-2">
                  <Tag className="w-3.5 h-3.5" />
                  Assign Roles on Purchase
                </Label>
                <p className="text-xs text-muted-foreground mb-2">
                  These roles will be automatically assigned when a member purchases this plan.
                </p>
                {selectedRoleIds.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {selectedRoleIds.map(id => {
                      const role = allRoles.find(r => r.id === id);
                      if (!role) return null;
                      return (
                        <Badge
                          key={id}
                          variant="secondary"
                          className="gap-1 pr-1 cursor-pointer hover:bg-destructive/20"
                          onClick={() => setSelectedRoleIds(prev => prev.filter(rid => rid !== id))}
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: role.color || "#6b7280" }}
                          />
                          {role.name}
                          <X className="w-3 h-3 ml-0.5" />
                        </Badge>
                      );
                    })}
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {allRoles
                    .filter(r => !selectedRoleIds.includes(r.id))
                    .map(role => (
                      <Badge
                        key={role.id}
                        variant="outline"
                        className="gap-1 cursor-pointer hover:bg-accent"
                        onClick={() => setSelectedRoleIds(prev => [...prev, role.id])}
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: role.color || "#6b7280" }}
                        />
                        {role.name}
                      </Badge>
                    ))}
                </div>
              </div>
            )}
            {allTopics.length > 0 && (
              <div>
                <Label className="flex items-center gap-1.5 mb-2">
                  <Hash className="w-3.5 h-3.5" />
                  Gated Topics
                </Label>
                <p className="text-xs text-muted-foreground mb-2">
                  Only subscribers of this plan can view content in these topics.
                </p>
                {selectedTopicIds.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {selectedTopicIds.map(id => {
                      const topic = allTopics.find(t => t.id === id);
                      if (!topic) return null;
                      return (
                        <Badge
                          key={id}
                          variant="secondary"
                          className="gap-1 pr-1 cursor-pointer hover:bg-destructive/20"
                          onClick={() => setSelectedTopicIds(prev => prev.filter(tid => tid !== id))}
                        >
                          <Lock className="w-3 h-3" />
                          {topic.name}
                          <X className="w-3 h-3 ml-0.5" />
                        </Badge>
                      );
                    })}
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {allTopics
                    .filter(t => !selectedTopicIds.includes(t.id))
                    .map(topic => (
                      <Badge
                        key={topic.id}
                        variant="outline"
                        className="gap-1 cursor-pointer hover:bg-accent"
                        onClick={() => setSelectedTopicIds(prev => [...prev, topic.id])}
                      >
                        <Hash className="w-3 h-3" />
                        {topic.name}
                      </Badge>
                    ))}
                </div>
              </div>
            )}
            {courses.length > 0 && (
              <div>
                <Label className="flex items-center gap-1.5 mb-2">
                  <BookOpen className="w-3.5 h-3.5" />
                  Gated Courses
                </Label>
                <p className="text-xs text-muted-foreground mb-2">
                  Only subscribers of this plan can enroll in these courses.
                </p>
                {selectedCourseIds.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {selectedCourseIds.map(id => {
                      const course = courses.find(c => c.id === id);
                      if (!course) return null;
                      return (
                        <Badge
                          key={id}
                          variant="secondary"
                          className="gap-1 pr-1 cursor-pointer hover:bg-destructive/20"
                          onClick={() => setSelectedCourseIds(prev => prev.filter(cid => cid !== id))}
                        >
                          <Lock className="w-3 h-3" />
                          {course.name}
                          <X className="w-3 h-3 ml-0.5" />
                        </Badge>
                      );
                    })}
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {courses
                    .filter(c => !selectedCourseIds.includes(c.id))
                    .map(course => (
                      <Badge
                        key={course.id}
                        variant="outline"
                        className="gap-1 cursor-pointer hover:bg-accent"
                        onClick={() => setSelectedCourseIds(prev => [...prev, course.id])}
                      >
                        <BookOpen className="w-3 h-3" />
                        {course.name}
                      </Badge>
                    ))}
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button onClick={savePlan} disabled={saving || !name.trim()}>
              {saving && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              {editingPlan ? "Update" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function IapHealthTile() {
  const [open, setOpen] = useState(false);
  const { data: response, isLoading } = useGetIapHealth({
    query: { queryKey: ["/api/admin/iap/health"] },
  });

  const data = response?.data;
  if (isLoading || !data) return null;

  const apple = data.apple ?? { configured: false, lastEventAt: null, lastNotificationType: null, lastError: null };
  const google = data.google ?? { configured: false, lastEventAt: null, lastNotificationType: null, lastError: null };
  const recent = data.recent ?? [];

  const totalsByPlatform: Record<string, { total: number; errors: number }> = {};
  for (const t of data.totalsLast30Days ?? []) totalsByPlatform[t.platform] = { total: t.total, errors: t.errors };

  const renderPlatform = (label: string, p: typeof apple | typeof google, key: "apple" | "google") => {
    const totals = totalsByPlatform[key] || { total: 0, errors: 0 };
    const healthy = p.configured && (!p.lastError || (p.lastEventAt && Date.now() - new Date(p.lastEventAt).getTime() < 1000 * 60 * 60 * 24 * 7));
    return (
      <div className="flex items-center justify-between gap-3 text-sm">
        <div className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${p.configured ? (healthy ? "bg-green-500" : "bg-amber-500") : "bg-muted-foreground"}`} />
          <span className="font-medium">{label}</span>
          <span className="text-muted-foreground">
            {p.configured ? (p.lastEventAt ? `last ${format(new Date(p.lastEventAt), "MMM d, HH:mm")}` : "no events yet") : "not configured"}
          </span>
        </div>
        <span className="text-xs text-muted-foreground">
          {totals.total} events / {totals.errors} errors (30d)
        </span>
      </div>
    );
  };

  return (
    <div className="bg-card border border-border rounded-xl p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Smartphone className="w-4 h-4 text-muted-foreground" />
          <h3 className="text-sm font-semibold">In-app purchase webhooks</h3>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>Recent events</Button>
      </div>
      <div className="space-y-2">
        {renderPlatform("Apple App Store", apple, "apple")}
        {renderPlatform("Google Play", google, "google")}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Recent IAP webhook events</DialogTitle>
            <DialogDescription>Last 20 notifications received from Apple and Google.</DialogDescription>
          </DialogHeader>
          {recent.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4">No events recorded yet.</p>
          ) : (
            <div className="divide-y divide-border">
              {recent.map((e) => (
                <div key={e.id} className="py-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">
                      <Badge variant="outline" className="mr-2 uppercase">{e.platform}</Badge>
                      {e.notificationType || "—"}
                    </span>
                    <span className="text-xs text-muted-foreground">{format(new Date(e.receivedAt), "MMM d, HH:mm:ss")}</span>
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    user #{e.userId ?? "—"} · status {e.appliedStatus ?? "—"}
                    {e.errorMessage && <span className="text-destructive ml-2">· {e.errorMessage}</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}


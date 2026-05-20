import { useState, useEffect } from "react";
import { 
  useListRoles,
  useCreateRole,
  useUpdateRole,
  useDeleteRole
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { 
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow 
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { 
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription
} from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Shield, Plus, MoreVertical, Loader2, Trash2, Edit, X, ShoppingCart } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator
} from "@/components/ui/dropdown-menu";
import { getApiBaseUrl } from "@/lib/capacitor";
import { assertArray } from "@/lib/api-shape";


const KNOWN_CAPABILITIES = [
  "go_live",
  "create_events",
  "moderate",
  "manage_courses",
  "pin_posts",
  "invite_members",
  "manage_topics",
  "upload_media",
];

const roleSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  type: z.enum(["capability", "product", "label", "admin"]),
  capabilities: z.array(z.string()).default([]),
  color: z.string().optional(),
  isDefault: z.boolean().default(false),
  autoAssignOnPurchase: z.boolean().default(false),
  purchaseProductIds: z.array(z.string()).default([]),
});

const editRoleSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  capabilities: z.array(z.string()).default([]),
  color: z.string().optional(),
  isDefault: z.boolean().default(false),
  autoAssignOnPurchase: z.boolean().default(false),
  purchaseProductIds: z.array(z.string()).default([]),
});

type StripePlan = {
  id: number;
  name: string;
  stripeProductId: string | null;
  priceMonthly: number;
};

function CapabilitiesSection({
  capabilities,
  onAdd,
  onRemove,
  newCapability,
  setNewCapability,
}: {
  capabilities: string[];
  onAdd: (cap: string) => void;
  onRemove: (cap: string) => void;
  newCapability: string;
  setNewCapability: (val: string) => void;
}) {
  return (
    <div>
      <label className="text-sm font-medium text-foreground mb-2 block">Capabilities</label>
      <div className="flex flex-wrap gap-2 mb-3 min-h-[32px]">
        {capabilities.length === 0 && (
          <span className="text-sm text-muted-foreground italic">No capabilities assigned</span>
        )}
        {capabilities.map((cap) => (
          <Badge key={cap} variant="secondary" className="gap-1 pr-1">
            {cap}
            <button type="button" onClick={() => onRemove(cap)} className="ml-1 hover:text-destructive">
              <X className="w-3 h-3" />
            </button>
          </Badge>
        ))}
      </div>

      <div className="flex gap-2 mb-2">
        <Input
          placeholder="Add custom capability..."
          value={newCapability}
          onChange={(e) => setNewCapability(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onAdd(newCapability); }}}
          className="flex-1"
        />
        <Button type="button" variant="outline" size="sm" onClick={() => onAdd(newCapability)} disabled={!newCapability.trim()}>
          Add
        </Button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {KNOWN_CAPABILITIES.filter((c) => !capabilities.includes(c)).map((cap) => (
          <Badge
            key={cap}
            variant="outline"
            className="cursor-pointer hover:bg-primary/10 transition-colors text-xs"
            onClick={() => onAdd(cap)}
          >
            + {cap}
          </Badge>
        ))}
      </div>
    </div>
  );
}

function PurchaseAssignmentSection({
  autoAssignOnPurchase,
  onAutoAssignChange,
  purchaseProductIds,
  onToggleProduct,
  plans,
  plansLoading,
  showPlans,
}: {
  autoAssignOnPurchase: boolean;
  onAutoAssignChange: (val: boolean) => void;
  purchaseProductIds: string[];
  onToggleProduct: (productId: string) => void;
  plans: StripePlan[];
  plansLoading: boolean;
  showPlans?: boolean;
}) {
  const plansWithStripe = plans.filter((p) => p.stripeProductId);
  const shouldShowPlans = showPlans || autoAssignOnPurchase;

  return (
    <div className="space-y-3">
      <div className="flex flex-row items-center justify-between rounded-lg border border-border bg-muted/50 p-4">
        <div className="space-y-0.5">
          <label className="text-sm font-medium text-foreground flex items-center gap-2">
            <ShoppingCart className="w-4 h-4" />
            Auto-assign on Purchase
          </label>
          <div className="text-muted-foreground text-xs">
            Automatically assign this role when a member purchases a linked plan.
          </div>
        </div>
        <Switch
          checked={autoAssignOnPurchase}
          onCheckedChange={onAutoAssignChange}
          className="data-[state=checked]:bg-primary"
        />
      </div>

      {shouldShowPlans && (
        <div className="rounded-lg border border-border p-4 space-y-2">
          <label className="text-sm font-medium text-foreground block">Linked Stripe Plans</label>
          {plansLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-3 h-3 animate-spin" /> Loading plans...
            </div>
          ) : plansWithStripe.length === 0 ? (
            <p className="text-sm text-muted-foreground italic">
              No plans have been synced to Stripe yet. Sync a plan first in the Billing section.
            </p>
          ) : (
            <div className="space-y-2">
              {plansWithStripe.map((plan) => (
                <label key={plan.id} className="flex items-center gap-3 cursor-pointer p-2 rounded-md hover:bg-muted/50 transition-colors">
                  <input
                    type="checkbox"
                    checked={purchaseProductIds.includes(plan.stripeProductId!)}
                    onChange={() => onToggleProduct(plan.stripeProductId!)}
                    className="rounded border-border"
                  />
                  <div>
                    <span className="text-sm font-medium">{plan.name}</span>
                    <span className="text-xs text-muted-foreground ml-2">
                      ${(plan.priceMonthly / 100).toFixed(2)}/mo
                    </span>
                  </div>
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function AdminRolesPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<any>(null);
  const [newCapability, setNewCapability] = useState("");
  const [createNewCapability, setCreateNewCapability] = useState("");
  const [plans, setPlans] = useState<StripePlan[]>([]);
  const [plansLoading, setPlansLoading] = useState(false);

  const { data: rolesData, isLoading } = useListRoles({
    query: { queryKey: ["/api/roles"] }
  });
  
  const createRoleMutation = useCreateRole();
  const updateRoleMutation = useUpdateRole();
  const deleteRoleMutation = useDeleteRole();

  useEffect(() => {
    const fetchPlans = async () => {
      setPlansLoading(true);
      try {
        const token = localStorage.getItem("lns_auth_token");
        const resp = await fetch(`${getApiBaseUrl()}api/admin/plans`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (resp.ok) {
          const json = await resp.json();
          setPlans(assertArray(json.data, "/admin/plans"));
        }
      } catch {
      } finally {
        setPlansLoading(false);
      }
    };
    fetchPlans();
  }, []);

  const form = useForm<z.infer<typeof roleSchema>>({
    resolver: zodResolver(roleSchema),
    defaultValues: {
      name: "",
      type: "capability",
      capabilities: [],
      color: "#f97316",
      isDefault: false,
      autoAssignOnPurchase: false,
      purchaseProductIds: [],
    }
  });

  const editForm = useForm<z.infer<typeof editRoleSchema>>({
    resolver: zodResolver(editRoleSchema),
    defaultValues: {
      name: "",
      capabilities: [],
      color: "#f97316",
      isDefault: false,
      autoAssignOnPurchase: false,
      purchaseProductIds: [],
    }
  });

  const onSubmit = (values: z.infer<typeof roleSchema>) => {
    createRoleMutation.mutate(
      { data: values },
      {
        onSuccess: () => {
          toast({ description: "Role created successfully." });
          setIsCreateOpen(false);
          form.reset();
          setCreateNewCapability("");
          queryClient.invalidateQueries({ queryKey: ["/api/roles"] });
        },
        onError: (err: any) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Failed to create role." });
        }
      }
    );
  };

  const handleEdit = (role: any) => {
    setEditingRole(role);
    editForm.reset({
      name: role.name,
      capabilities: role.capabilities || [],
      color: role.color || "#9ca3af",
      isDefault: role.isDefault || false,
      autoAssignOnPurchase: role.autoAssignOnPurchase || false,
      purchaseProductIds: role.purchaseProductIds || [],
    });
  };

  const onEditSubmit = (values: z.infer<typeof editRoleSchema>) => {
    if (!editingRole) return;
    updateRoleMutation.mutate(
      { id: editingRole.id, data: values },
      {
        onSuccess: () => {
          toast({ description: "Role updated successfully." });
          setEditingRole(null);
          queryClient.invalidateQueries({ queryKey: ["/api/roles"] });
        },
        onError: (err: any) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Failed to update role." });
        }
      }
    );
  };

  const addCapability = (cap: string, formTarget: "create" | "edit") => {
    const trimmed = cap.trim().toLowerCase().replace(/\s+/g, "_");
    if (!trimmed) return;
    if (formTarget === "create") {
      const current = form.getValues("capabilities") || [];
      if (!current.includes(trimmed)) {
        form.setValue("capabilities", [...current, trimmed], { shouldDirty: true });
      }
      setCreateNewCapability("");
    } else {
      const current = editForm.getValues("capabilities") || [];
      if (!current.includes(trimmed)) {
        editForm.setValue("capabilities", [...current, trimmed], { shouldDirty: true });
      }
      setNewCapability("");
    }
  };

  const removeCapability = (cap: string, formTarget: "create" | "edit") => {
    if (formTarget === "create") {
      const current = form.getValues("capabilities") || [];
      form.setValue("capabilities", current.filter((c) => c !== cap), { shouldDirty: true });
    } else {
      const current = editForm.getValues("capabilities") || [];
      editForm.setValue("capabilities", current.filter((c) => c !== cap), { shouldDirty: true });
    }
  };

  const toggleProductId = (productId: string, formTarget: "create" | "edit") => {
    if (formTarget === "create") {
      const current = form.getValues("purchaseProductIds") || [];
      form.setValue(
        "purchaseProductIds",
        current.includes(productId)
          ? current.filter((id) => id !== productId)
          : [...current, productId],
        { shouldDirty: true }
      );
    } else {
      const current = editForm.getValues("purchaseProductIds") || [];
      editForm.setValue(
        "purchaseProductIds",
        current.includes(productId)
          ? current.filter((id) => id !== productId)
          : [...current, productId],
        { shouldDirty: true }
      );
    }
  };

  const handleDelete = (id: number) => {
    if (!confirm("Are you sure you want to delete this role? This cannot be undone.")) return;
    
    deleteRoleMutation.mutate(
      { id },
      {
        onSuccess: () => {
          toast({ description: "Role deleted successfully." });
          queryClient.invalidateQueries({ queryKey: ["/api/roles"] });
        },
        onError: (err: any) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Failed to delete role." });
        }
      }
    );
  };

  const roles = assertArray<any>(rolesData?.data, "/api/roles");
  const createCapabilities = form.watch("capabilities") || [];
  const editCapabilities = editForm.watch("capabilities") || [];
  const createAutoAssign = form.watch("autoAssignOnPurchase");
  const createProductIds = form.watch("purchaseProductIds") || [];
  const createRoleType = form.watch("type");
  const editAutoAssign = editForm.watch("autoAssignOnPurchase");
  const editProductIds = editForm.watch("purchaseProductIds") || [];
  const showCreatePurchaseSection = createRoleType === "product" || createAutoAssign;
  const showEditPurchaseSection = editingRole?.type === "product" || editAutoAssign;

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Roles & Permissions</h1>
          <p className="text-muted-foreground">Manage member badges, capabilities, and access levels.</p>
        </div>

        <Dialog open={isCreateOpen} onOpenChange={(open) => { setIsCreateOpen(open); if (!open) { form.reset(); setCreateNewCapability(""); } }}>
          <DialogTrigger asChild>
            <Button className="gap-2">
              <Plus className="w-4 h-4" /> Create Role
            </Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-[500px] max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="font-serif text-xl">Create New Role</DialogTitle>
              <DialogDescription>
                Define a new badge or capability tier for your members.
              </DialogDescription>
            </DialogHeader>
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4 py-4">
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Role Name</FormLabel>
                      <FormControl>
                        <Input placeholder="e.g. Founding Member" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                
                <FormField
                  control={form.control}
                  name="type"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Role Type</FormLabel>
                      <Select onValueChange={field.onChange} defaultValue={field.value}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Select a type" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="capability">Capability (Grants access)</SelectItem>
                          <SelectItem value="product">Product (Purchased)</SelectItem>
                          <SelectItem value="label">Label (Visual badge only)</SelectItem>
                          <SelectItem value="admin">Admin (System level)</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="color"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Badge Color (Hex)</FormLabel>
                      <div className="flex gap-3">
                        <FormControl>
                          <Input type="color" {...field} className="w-12 h-10 p-1 cursor-pointer" />
                        </FormControl>
                        <Input type="text" {...field} className="flex-1 font-mono uppercase" />
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="isDefault"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-center justify-between rounded-lg border border-border bg-muted/50 p-4">
                      <div className="space-y-0.5">
                        <FormLabel className="text-base">Default Role</FormLabel>
                        <div className="text-muted-foreground text-sm">
                          Assign to all new members automatically.
                        </div>
                      </div>
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                          className="data-[state=checked]:bg-primary"
                        />
                      </FormControl>
                    </FormItem>
                  )}
                />

                <CapabilitiesSection
                  capabilities={createCapabilities}
                  onAdd={(cap) => addCapability(cap, "create")}
                  onRemove={(cap) => removeCapability(cap, "create")}
                  newCapability={createNewCapability}
                  setNewCapability={setCreateNewCapability}
                />

                <PurchaseAssignmentSection
                  autoAssignOnPurchase={createAutoAssign}
                  onAutoAssignChange={(val) => form.setValue("autoAssignOnPurchase", val, { shouldDirty: true })}
                  purchaseProductIds={createProductIds}
                  onToggleProduct={(id) => toggleProductId(id, "create")}
                  plans={plans}
                  plansLoading={plansLoading}
                  showPlans={showCreatePurchaseSection}
                />

                <DialogFooter className="pt-4">
                  <Button type="button" variant="ghost" onClick={() => setIsCreateOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={createRoleMutation.isPending}>
                    {createRoleMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                    Create Role
                  </Button>
                </DialogFooter>
              </form>
            </Form>
          </DialogContent>
        </Dialog>
      </header>

      <Dialog open={!!editingRole} onOpenChange={(open) => { if (!open) setEditingRole(null); }}>
        <DialogContent className="sm:max-w-[500px] max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl">Edit Role</DialogTitle>
            <DialogDescription>
              Update role settings and manage capabilities.
            </DialogDescription>
          </DialogHeader>
          <Form {...editForm}>
            <form onSubmit={editForm.handleSubmit(onEditSubmit)} className="space-y-4 py-4">
              <FormField
                control={editForm.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Role Name</FormLabel>
                    <FormControl>
                      <Input {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={editForm.control}
                name="color"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Badge Color</FormLabel>
                    <div className="flex gap-3">
                      <FormControl>
                        <Input type="color" {...field} className="w-12 h-10 p-1 cursor-pointer" />
                      </FormControl>
                      <Input type="text" {...field} className="flex-1 font-mono uppercase" />
                    </div>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={editForm.control}
                name="isDefault"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border border-border bg-muted/50 p-4">
                    <div className="space-y-0.5">
                      <FormLabel className="text-base">Default Role</FormLabel>
                      <div className="text-muted-foreground text-sm">
                        Auto-assign to new members.
                      </div>
                    </div>
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} />
                    </FormControl>
                  </FormItem>
                )}
              />

              <CapabilitiesSection
                capabilities={editCapabilities}
                onAdd={(cap) => addCapability(cap, "edit")}
                onRemove={(cap) => removeCapability(cap, "edit")}
                newCapability={newCapability}
                setNewCapability={setNewCapability}
              />

              <PurchaseAssignmentSection
                autoAssignOnPurchase={editAutoAssign}
                onAutoAssignChange={(val) => editForm.setValue("autoAssignOnPurchase", val, { shouldDirty: true })}
                purchaseProductIds={editProductIds}
                onToggleProduct={(id) => toggleProductId(id, "edit")}
                plans={plans}
                plansLoading={plansLoading}
                showPlans={showEditPurchaseSection}
              />

              <DialogFooter className="pt-4">
                <Button type="button" variant="ghost" onClick={() => setEditingRole(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={updateRoleMutation.isPending}>
                  {updateRoleMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                  Save Changes
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      <div className="bg-card border border-border rounded-xl overflow-hidden shadow-sm">
        <Table>
          <TableHeader className="bg-muted/50">
            <TableRow className="hover:bg-transparent">
              <TableHead className="font-medium">Role Name</TableHead>
              <TableHead className="font-medium">Type</TableHead>
              <TableHead className="font-medium">Capabilities</TableHead>
              <TableHead className="font-medium text-right">Members</TableHead>
              <TableHead className="font-medium w-[100px] text-center">Default</TableHead>
              <TableHead className="w-[50px]"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={6} className="h-32 text-center">
                  <Loader2 className="w-6 h-6 animate-spin text-primary mx-auto" />
                </TableCell>
              </TableRow>
            ) : roles.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={6} className="h-32 text-center text-muted-foreground">
                  No roles defined.
                </TableCell>
              </TableRow>
            ) : (
              roles.map((role) => (
                <TableRow key={role.id} className="hover:bg-muted/50 transition-colors">
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <div className="w-3 h-3 rounded-full" style={{ backgroundColor: role.color || '#9ca3af' }} />
                      <span className="font-medium text-foreground">{role.name}</span>
                      {role.autoAssignOnPurchase && (
                        <ShoppingCart className="w-3.5 h-3.5 text-muted-foreground" />
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="font-normal capitalize">
                      {role.type}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1 max-w-[200px]">
                      {(role.capabilities && role.capabilities.length > 0) ? (
                        role.capabilities.slice(0, 3).map((cap: string) => (
                          <Badge key={cap} variant="secondary" className="text-xs font-normal">
                            {cap}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-sm text-muted-foreground">-</span>
                      )}
                      {role.capabilities && role.capabilities.length > 3 && (
                        <Badge variant="secondary" className="text-xs font-normal">
                          +{role.capabilities.length - 3}
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-right text-foreground">
                    {role.memberCount || 0}
                  </TableCell>
                  <TableCell className="text-center">
                    {role.isDefault ? (
                      <Badge className="bg-primary/20 text-primary border-primary/30 font-normal">Yes</Badge>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-8 w-8">
                          <MoreVertical className="w-4 h-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40">
                        <DropdownMenuItem onClick={() => handleEdit(role)} className="cursor-pointer">
                          <Edit className="w-4 h-4 mr-2" /> Edit
                        </DropdownMenuItem>
                        {role.type !== 'admin' && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={() => handleDelete(role.id)} className="text-destructive focus:text-destructive cursor-pointer">
                              <Trash2 className="w-4 h-4 mr-2" /> Delete
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

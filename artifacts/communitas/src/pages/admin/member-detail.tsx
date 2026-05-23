import { useRoute, useLocation } from "wouter";
import { assertArray } from "@/lib/api-shape";
import {
  useGetAdminMemberDetail,
  useUpdateAdminMember,
  useUpdateComplimentaryAccess,
  useAdminVerifyMemberEmail,
  useAdminUpdateMemberEmail,
  useAdminCancelMemberSubscription,
  useAdminResumeMemberSubscription,
  useListRoles,
  useAssignRole,
  useUnassignRole,
} from "@workspace/api-client-react";
import type {
  AdminMemberDetail,
  AdminMemberDetailRolesItem,
  AdminMemberDetailSubscription,
  AdminMemberDetailCourseEnrollmentsItem,
  AdminMemberDetailReferral,
  Role,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ArrowLeft, Shield, ShieldOff, UserX, UserCheck, Loader2,
  CreditCard, Copy, Check, BookOpen, Users, MessageSquare,
  FileText, Calendar, Clock, ExternalLink, ShieldCheck, Tag,
  Plus, X, Gift, MailCheck, XCircle, RotateCw, Pencil,
} from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { format, formatDistanceToNow } from "date-fns";
import { useState } from "react";

const DETAIL_QUERY_KEY_PREFIX = "/api/admin/members/detail";

function invalidateAllMemberQueries(queryClient: ReturnType<typeof useQueryClient>, memberId: number) {
  queryClient.invalidateQueries({ queryKey: [DETAIL_QUERY_KEY_PREFIX, memberId] });
  queryClient.invalidateQueries({ queryKey: ["/api/admin/members"] });
}

export default function AdminMemberDetailPage() {
  const [, params] = useRoute("/admin/members/:id");
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const memberId = params?.id ? parseInt(params.id, 10) : 0;

  const { data, isLoading } = useGetAdminMemberDetail(memberId, {
    query: { queryKey: [DETAIL_QUERY_KEY_PREFIX, memberId], enabled: !!memberId },
  });

  const { data: rolesData } = useListRoles({
    query: { queryKey: ["/api/roles"] },
  });

  const updateMutation = useUpdateAdminMember();
  const complimentaryMutation = useUpdateComplimentaryAccess();
  const verifyEmailMutation = useAdminVerifyMemberEmail();
  const cancelSubMutation = useAdminCancelMemberSubscription();
  const resumeSubMutation = useAdminResumeMemberSubscription();
  const assignRoleMutation = useAssignRole();
  const unassignRoleMutation = useUnassignRole();
  const updateEmailMutation = useAdminUpdateMemberEmail();
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [roleToAssign, setRoleToAssign] = useState<string>("");
  const [confirmCancelSubOpen, setConfirmCancelSubOpen] = useState(false);
  const [editingEmail, setEditingEmail] = useState(false);
  const [emailInput, setEmailInput] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);

  const member: AdminMemberDetail | undefined = data?.data;
  const allRoles: Role[] = assertArray<Role>(rolesData?.data, "/admin/roles");

  const handleCopy = (text: string, field: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const handleStatusChange = (isActive: boolean) => {
    updateMutation.mutate(
      { id: memberId, data: { isActive } },
      {
        onSuccess: () => {
          toast({ description: `User ${isActive ? "activated" : "suspended"}.` });
          invalidateAllMemberQueries(queryClient, memberId);
        },
        onError: () => {
          toast({ variant: "destructive", description: "Failed to update user." });
        },
      }
    );
  };

  const handleRoleChange = (role: "admin" | "member") => {
    updateMutation.mutate(
      { id: memberId, data: { role } },
      {
        onSuccess: () => {
          toast({ description: `Role updated to ${role}.` });
          invalidateAllMemberQueries(queryClient, memberId);
        },
        onError: () => {
          toast({ variant: "destructive", description: "Failed to update role." });
        },
      }
    );
  };

  const handleUpdateEmail = () => {
    const trimmed = emailInput.trim().toLowerCase();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setEmailError("Enter a valid email address");
      return;
    }
    setEmailError(null);
    updateEmailMutation.mutate(
      { id: memberId, data: { email: trimmed } },
      {
        onSuccess: () => {
          toast({ description: "Email updated. Address is now unverified — use Verify Email if needed." });
          setEditingEmail(false);
          invalidateAllMemberQueries(queryClient, memberId);
        },
        onError: (e: any) => {
          setEmailError(e?.message || "Failed to update email.");
        },
      }
    );
  };

  const handleVerifyEmail = () => {
    verifyEmailMutation.mutate(
      { id: memberId },
      {
        onSuccess: () => {
          toast({ description: "Email marked as verified." });
          invalidateAllMemberQueries(queryClient, memberId);
        },
        onError: () => {
          toast({ variant: "destructive", description: "Failed to verify email." });
        },
      }
    );
  };

  const handleAdminCancelSubscription = () => {
    cancelSubMutation.mutate(
      { id: memberId },
      {
        onSuccess: () => {
          toast({ description: "Subscription scheduled to cancel at period end." });
          setConfirmCancelSubOpen(false);
          invalidateAllMemberQueries(queryClient, memberId);
        },
        onError: (e: any) => {
          toast({ variant: "destructive", description: e?.message || "Failed to cancel subscription." });
        },
      }
    );
  };

  const handleAdminResumeSubscription = () => {
    resumeSubMutation.mutate(
      { id: memberId },
      {
        onSuccess: () => {
          toast({ description: "Subscription resumed." });
          invalidateAllMemberQueries(queryClient, memberId);
        },
        onError: (e: any) => {
          toast({ variant: "destructive", description: e?.message || "Failed to resume subscription." });
        },
      }
    );
  };

  const handleComplimentaryToggle = () => {
    const newValue = !member?.complimentaryAccess;
    complimentaryMutation.mutate(
      { id: memberId, data: { complimentaryAccess: newValue } },
      {
        onSuccess: () => {
          toast({ description: newValue ? "Complimentary access granted." : "Complimentary access revoked." });
          invalidateAllMemberQueries(queryClient, memberId);
        },
        onError: () => {
          toast({ variant: "destructive", description: "Failed to update complimentary access." });
        },
      }
    );
  };

  const handleAssignRole = () => {
    const roleId = parseInt(roleToAssign, 10);
    if (isNaN(roleId)) return;
    assignRoleMutation.mutate(
      { data: { userId: memberId, roleId } },
      {
        onSuccess: () => {
          toast({ description: "Role assigned." });
          setRoleToAssign("");
          invalidateAllMemberQueries(queryClient, memberId);
        },
        onError: () => {
          toast({ variant: "destructive", description: "Failed to assign role." });
        },
      }
    );
  };

  const handleRemoveRole = (roleId: number) => {
    unassignRoleMutation.mutate(
      { data: { userId: memberId, roleId } },
      {
        onSuccess: () => {
          toast({ description: "Role removed." });
          invalidateAllMemberQueries(queryClient, memberId);
        },
        onError: () => {
          toast({ variant: "destructive", description: "Failed to remove role." });
        },
      }
    );
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!member) {
    return (
      <div className="space-y-6">
        <Button variant="ghost" onClick={() => setLocation("/admin/members")} className="gap-2">
          <ArrowLeft className="w-4 h-4" /> Back to Members
        </Button>
        <div className="text-center py-16 text-muted-foreground">Member not found.</div>
      </div>
    );
  }

  const displayName = member.firstName
    ? `${member.firstName} ${member.lastName || ""}`.trim()
    : member.username || member.email;

  const sub: AdminMemberDetailSubscription | undefined = member.subscription;
  const referral: AdminMemberDetailReferral | undefined = member.referral;
  const enrollmentsList: AdminMemberDetailCourseEnrollmentsItem[] = member.courseEnrollments || [];
  const memberRoleIds = new Set((member.roles || []).map((r: AdminMemberDetailRolesItem) => r.id));
  const availableRoles = allRoles.filter((r) => r.isActive && !memberRoleIds.has(r.id));

  return (
    <div className="space-y-6 max-w-5xl">
      <Button variant="ghost" onClick={() => setLocation("/admin/members")} className="gap-2 -ml-2">
        <ArrowLeft className="w-4 h-4" /> Back to Members
      </Button>

      <div className="bg-card border border-border rounded-xl p-6 shadow-sm">
        <div className="flex flex-col sm:flex-row gap-6">
          <Avatar className="w-20 h-20 border-2 border-border shrink-0">
            <AvatarImage src={member.profile?.avatarUrl} />
            <AvatarFallback className="bg-muted text-foreground text-2xl font-bold">
              {member.firstName?.[0] || member.email[0].toUpperCase()}
            </AvatarFallback>
          </Avatar>

          <div className="flex-1 min-w-0">
            <div className="flex flex-col sm:flex-row sm:items-start gap-3 justify-between">
              <div>
                <h1 className="text-2xl font-serif font-bold text-foreground">{displayName}</h1>
                {editingEmail ? (
                  <div className="mt-1 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="email"
                        className="h-7 rounded border border-border bg-background px-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary w-56"
                        value={emailInput}
                        onChange={(e) => { setEmailInput(e.target.value); setEmailError(null); }}
                        onKeyDown={(e) => { if (e.key === "Enter") handleUpdateEmail(); if (e.key === "Escape") setEditingEmail(false); }}
                        autoFocus
                        disabled={updateEmailMutation.isPending}
                      />
                      <Button size="icon" variant="ghost" className="h-7 w-7 text-green-600 hover:text-green-700" onClick={handleUpdateEmail} disabled={updateEmailMutation.isPending}>
                        {updateEmailMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      </Button>
                      <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground" onClick={() => { setEditingEmail(false); setEmailError(null); }} disabled={updateEmailMutation.isPending}>
                        <X className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                    {emailError && <p className="text-xs text-destructive">{emailError}</p>}
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <p className="text-muted-foreground text-sm">{member.email}</p>
                    <button
                      onClick={() => { setEmailInput(member.email); setEmailError(null); setEditingEmail(true); }}
                      className="text-muted-foreground hover:text-foreground transition-colors"
                      title="Edit email"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                  </div>
                )}
                {member.username && (
                  <p className="text-muted-foreground text-xs mt-0.5">@{member.username}</p>
                )}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Badge variant="outline" className={`font-normal ${
                  member.role === "admin"
                    ? "border-primary/50 text-primary bg-primary/10"
                    : ""
                }`}>
                  {member.role === "admin" ? <ShieldCheck className="w-3 h-3 mr-1" /> : null}
                  {member.role}
                </Badge>
                <Badge variant="outline" className={`font-normal ${
                  member.isActive
                    ? "border-green-500/50 text-green-600 bg-green-500/10"
                    : "border-red-500/50 text-red-600 bg-red-500/10"
                }`}>
                  {member.isActive ? "Active" : "Suspended"}
                </Badge>
                {member.twoFactorEnabled && (
                  <Badge variant="outline" className="font-normal border-blue-500/50 text-blue-600 bg-blue-500/10">
                    2FA
                  </Badge>
                )}
                <Badge variant="outline" className={`font-normal ${
                  member.emailVerified
                    ? "border-green-500/50 text-green-600 bg-green-500/10"
                    : "border-orange-500/50 text-orange-600 bg-orange-500/10"
                }`}>
                  {member.emailVerified ? "Email Verified" : "Email Unverified"}
                </Badge>
                {member.complimentaryAccess && (
                  <Badge variant="outline" className="font-normal border-purple-500/50 text-purple-600 bg-purple-500/10">
                    <Gift className="w-3 h-3 mr-1" /> Complimentary
                  </Badge>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 mt-3 text-sm text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5" />
                Joined {format(new Date(member.createdAt), "MMM d, yyyy")}
              </span>
              {member.lastActiveAt && (
                <span className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5" />
                  Last active {formatDistanceToNow(new Date(member.lastActiveAt), { addSuffix: true })}
                </span>
              )}
            </div>

            <Separator className="my-4" />

            <div className="flex flex-wrap gap-2">
              {member.role === "admin" ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleRoleChange("member")}
                  disabled={updateMutation.isPending}
                  className="gap-1.5"
                >
                  <ShieldOff className="w-3.5 h-3.5" /> Demote to Member
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleRoleChange("admin")}
                  disabled={updateMutation.isPending}
                  className="gap-1.5 text-primary hover:text-primary"
                >
                  <Shield className="w-3.5 h-3.5" /> Promote to Admin
                </Button>
              )}
              {member.complimentaryAccess ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleComplimentaryToggle}
                  disabled={complimentaryMutation.isPending}
                  className="gap-1.5 text-orange-600 hover:text-orange-600"
                >
                  <Gift className="w-3.5 h-3.5" /> Revoke Complimentary
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleComplimentaryToggle}
                  disabled={complimentaryMutation.isPending}
                  className="gap-1.5 text-purple-600 hover:text-purple-600"
                >
                  <Gift className="w-3.5 h-3.5" /> Grant Complimentary
                </Button>
              )}
              {!member.emailVerified && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleVerifyEmail}
                  disabled={verifyEmailMutation.isPending}
                  className="gap-1.5 text-green-600 hover:text-green-600"
                >
                  {verifyEmailMutation.isPending ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <MailCheck className="w-3.5 h-3.5" />
                  )}
                  Verify Email
                </Button>
              )}
              {member.isActive ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleStatusChange(false)}
                  disabled={updateMutation.isPending}
                  className="gap-1.5 text-destructive hover:text-destructive"
                >
                  <UserX className="w-3.5 h-3.5" /> Suspend
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleStatusChange(true)}
                  disabled={updateMutation.isPending}
                  className="gap-1.5 text-green-600 hover:text-green-600"
                >
                  <UserCheck className="w-3.5 h-3.5" /> Restore Access
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-medium flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-muted-foreground" />
              Subscription & Billing
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {sub ? (
              <>
                <div className="flex justify-between items-center">
                  <span className="text-sm text-muted-foreground">Plan</span>
                  <span className="text-sm font-medium">{sub.plan?.name || "Unknown"}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-sm text-muted-foreground">Status</span>
                  <Badge variant="outline" className={`font-normal text-xs ${
                    sub.status === "active"
                      ? "border-green-500/50 text-green-600 bg-green-500/10"
                      : sub.status === "cancelled"
                      ? "border-orange-500/50 text-orange-600 bg-orange-500/10"
                      : "border-red-500/50 text-red-600 bg-red-500/10"
                  }`}>
                    {sub.status}
                  </Badge>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-sm text-muted-foreground">Source</span>
                  <span className="text-sm">{sub.source}</span>
                </div>
                {sub.billingInterval && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-muted-foreground">Interval</span>
                    <span className="text-sm capitalize">{sub.billingInterval}</span>
                  </div>
                )}
                {sub.currentPeriodEnd && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-muted-foreground">Renews</span>
                    <span className="text-sm">{format(new Date(sub.currentPeriodEnd), "MMM d, yyyy")}</span>
                  </div>
                )}
                {sub.cancelledAt && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-muted-foreground">Cancelled</span>
                    <span className="text-sm text-orange-600">{format(new Date(sub.cancelledAt), "MMM d, yyyy")}</span>
                  </div>
                )}
                {sub.source === "stripe" && sub.stripeSubscriptionId && (() => {
                  const periodEndDate = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null;
                  const periodInFuture = !!periodEndDate && periodEndDate.getTime() > Date.now();
                  const isEntitled = sub.status === "active" || sub.status === "trialing";
                  const pendingCancel = !!sub.cancelledAt && isEntitled && periodInFuture;
                  const canCancel = !sub.cancelledAt && ["active", "trialing", "past_due"].includes(sub.status ?? "");
                  if (!pendingCancel && !canCancel) return null;
                  return (
                    <div className="pt-2 flex flex-wrap gap-2">
                      {pendingCancel ? (
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-2"
                          onClick={handleAdminResumeSubscription}
                          disabled={resumeSubMutation.isPending}
                          data-testid="button-admin-resume-subscription"
                        >
                          {resumeSubMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCw className="w-4 h-4" />}
                          Resume subscription
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-2 text-orange-600 hover:text-orange-700"
                          onClick={() => setConfirmCancelSubOpen(true)}
                          disabled={cancelSubMutation.isPending}
                          data-testid="button-admin-cancel-subscription"
                        >
                          {cancelSubMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />}
                          Cancel subscription
                        </Button>
                      )}
                    </div>
                  );
                })()}
                {sub.stripeCustomerId && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-muted-foreground">Stripe ID</span>
                    <div className="flex items-center gap-1.5">
                      <code className="text-xs bg-muted px-1.5 py-0.5 rounded font-mono">{sub.stripeCustomerId}</code>
                      <button
                        onClick={() => handleCopy(sub.stripeCustomerId!, "stripe")}
                        className="text-muted-foreground hover:text-foreground transition-colors"
                      >
                        {copiedField === "stripe" ? (
                          <Check className="w-3.5 h-3.5 text-green-500" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <a
                        href={`https://dashboard.stripe.com/customers/${sub.stripeCustomerId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <p className="text-sm text-muted-foreground py-2">No subscription</p>
            )}
          </CardContent>
        </Card>

        <AlertDialog open={confirmCancelSubOpen} onOpenChange={setConfirmCancelSubOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Cancel this member's subscription?</AlertDialogTitle>
              <AlertDialogDescription>
                {sub?.currentPeriodEnd
                  ? `They will keep full access until ${format(new Date(sub.currentPeriodEnd), "MMM d, yyyy")}, then their subscription will end automatically. You can resume it any time before then.`
                  : "They will keep access until their current billing period ends, then their subscription will end automatically. You can resume it any time before then."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={cancelSubMutation.isPending}>Keep subscription</AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => { e.preventDefault(); handleAdminCancelSubscription(); }}
                disabled={cancelSubMutation.isPending}
                className="bg-orange-600 hover:bg-orange-700"
                data-testid="button-admin-confirm-cancel-subscription"
              >
                {cancelSubMutation.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
                Cancel at period end
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <Card className="shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-medium flex items-center gap-2">
              <Tag className="w-4 h-4 text-muted-foreground" />
              Roles & Badges
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {member.roles && member.roles.length > 0 ? (
              <div className="space-y-2">
                {member.roles.map((role: AdminMemberDetailRolesItem) => (
                  <div key={role.id} className="flex items-center justify-between py-1.5">
                    <div className="flex items-center gap-2">
                      <div
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: role.color || "#6b7280" }}
                      />
                      <span className="text-sm font-medium">{role.name}</span>
                      <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                        {role.type}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground capitalize">{role.assignedBy}</span>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 text-muted-foreground hover:text-destructive"
                        onClick={() => role.id && handleRemoveRole(role.id)}
                        disabled={unassignRoleMutation.isPending}
                      >
                        <X className="w-3 h-3" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground py-2">No custom roles assigned</p>
            )}

            {availableRoles.length > 0 && (
              <div className="flex items-center gap-2 pt-1">
                <Select value={roleToAssign} onValueChange={setRoleToAssign}>
                  <SelectTrigger className="h-8 text-sm flex-1">
                    <SelectValue placeholder="Assign a role..." />
                  </SelectTrigger>
                  <SelectContent>
                    {availableRoles.map((r: Role) => (
                      <SelectItem key={r.id} value={String(r.id)}>
                        <div className="flex items-center gap-2">
                          <div
                            className="w-2 h-2 rounded-full"
                            style={{ backgroundColor: r.color || "#6b7280" }}
                          />
                          {r.name}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1"
                  onClick={handleAssignRole}
                  disabled={!roleToAssign || assignRoleMutation.isPending}
                >
                  <Plus className="w-3.5 h-3.5" /> Assign
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-medium flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-muted-foreground" />
              Activity Summary
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-4">
              <div className="bg-muted/50 rounded-lg p-4 text-center">
                <div className="text-2xl font-bold text-foreground">{member.postCount || 0}</div>
                <div className="text-xs text-muted-foreground mt-1 flex items-center justify-center gap-1">
                  <FileText className="w-3 h-3" /> Posts
                </div>
              </div>
              <div className="bg-muted/50 rounded-lg p-4 text-center">
                <div className="text-2xl font-bold text-foreground">{member.commentCount || 0}</div>
                <div className="text-xs text-muted-foreground mt-1 flex items-center justify-center gap-1">
                  <MessageSquare className="w-3 h-3" /> Comments
                </div>
              </div>
            </div>
            {member.lastActiveAt && (
              <div className="mt-3 text-xs text-muted-foreground text-center">
                Last active {formatDistanceToNow(new Date(member.lastActiveAt), { addSuffix: true })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-medium flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-muted-foreground" />
              Course Progress
            </CardTitle>
          </CardHeader>
          <CardContent>
            {enrollmentsList.length > 0 ? (
              <div className="space-y-3">
                {enrollmentsList.map((e: AdminMemberDetailCourseEnrollmentsItem) => (
                  <div key={e.id}>
                    <div className="flex justify-between items-center mb-1">
                      <span className="text-sm font-medium truncate mr-2">{e.courseName}</span>
                      <span className="text-xs text-muted-foreground shrink-0">
                        {Math.round(Math.min(e.progress || 0, 100))}%
                      </span>
                    </div>
                    <Progress value={Math.min(e.progress || 0, 100)} className="h-1.5" />
                    <div className="flex justify-between mt-1">
                      <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                        {e.status}
                      </Badge>
                      {e.completedAt && (
                        <span className="text-[10px] text-muted-foreground">
                          Completed {format(new Date(e.completedAt), "MMM d, yyyy")}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground py-2">No course enrollments</p>
            )}
          </CardContent>
        </Card>

        {referral && (
          <Card className="shadow-sm lg:col-span-2">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium flex items-center gap-2">
                <Users className="w-4 h-4 text-muted-foreground" />
                Referral Stats
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div className="bg-muted/50 rounded-lg p-4 text-center">
                  <div className="flex items-center justify-center gap-1.5 mb-1">
                    <code className="text-sm font-mono font-bold text-foreground">{referral.code}</code>
                    <button
                      onClick={() => referral.code && handleCopy(referral.code, "referral")}
                      className="text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {copiedField === "referral" ? (
                        <Check className="w-3 h-3 text-green-500" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                  <div className="text-xs text-muted-foreground">Code</div>
                </div>
                <div className="bg-muted/50 rounded-lg p-4 text-center">
                  <div className="text-2xl font-bold text-foreground">{referral.clicks}</div>
                  <div className="text-xs text-muted-foreground mt-1">Clicks</div>
                </div>
                <div className="bg-muted/50 rounded-lg p-4 text-center">
                  <div className="text-2xl font-bold text-foreground">{referral.conversions}</div>
                  <div className="text-xs text-muted-foreground mt-1">Conversions</div>
                </div>
                <div className="bg-muted/50 rounded-lg p-4 text-center">
                  <div className="text-2xl font-bold text-foreground">
                    {Math.round((referral.totalDiscount || 0) * 100)}%
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">Total Discount</div>
                </div>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

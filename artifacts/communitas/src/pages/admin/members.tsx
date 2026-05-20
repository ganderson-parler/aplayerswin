import { getApiBaseUrl } from "@/lib/capacitor";
import { assertArray } from "@/lib/api-shape";
import { useState, useCallback, useEffect } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { useGetAdminMembers, useGetPendingMembersCount } from "@workspace/api-client-react";
import type { AdminMember } from "@workspace/api-client-react";
import { useToast } from "@/hooks/use-toast";
import { 
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow 
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Search, Loader2, UserPlus, UserCog, Copy, Check, ChevronDown, Gift, Trash2, Sparkles } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { format, differenceInDays } from "date-fns";

type MemberTab = "active" | "pending" | "inactive";

const PAGE_SIZE = 20;

export default function AdminMembersPage() {
  const [, setLocation] = useLocation();
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [isInviteOpen, setIsInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteFirstName, setInviteFirstName] = useState("");
  const [inviteLastName, setInviteLastName] = useState("");
  const [inviteResult, setInviteResult] = useState<{ inviteLink: string } | null>(null);
  const [inviteSending, setInviteSending] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createEmail, setCreateEmail] = useState("");
  const [createFirstName, setCreateFirstName] = useState("");
  const [createLastName, setCreateLastName] = useState("");
  const [createComp, setCreateComp] = useState(true);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createResult, setCreateResult] = useState<{ email: string; temporaryPassword: string } | null>(null);
  const [pwCopied, setPwCopied] = useState(false);

  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<MemberTab>("active");
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [accumulatedMembers, setAccumulatedMembers] = useState<AdminMember[]>([]);
  const [persistentHasMore, setPersistentHasMore] = useState(false);
  const [persistentNextCursor, setPersistentNextCursor] = useState<string | null>(null);
  const [sweepRunning, setSweepRunning] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(prev => {
        if (prev !== search) {
          setAccumulatedMembers([]);
          setCursor(undefined);
          setPersistentHasMore(false);
          setPersistentNextCursor(null);
        }
        return search;
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Reset paging whenever the tab changes.
  useEffect(() => {
    setAccumulatedMembers([]);
    setCursor(undefined);
    setPersistentHasMore(false);
    setPersistentNextCursor(null);
  }, [tab]);

  const { data, isLoading, isFetching } = useGetAdminMembers(
    { 
      search: debouncedSearch || undefined, 
      cursor, 
      limit: PAGE_SIZE,
      status: tab,
    },
    {
      query: { 
        queryKey: ["/api/admin/members", debouncedSearch, cursor, tab],
      }
    }
  );

  const { data: pendingCountData } = useGetPendingMembersCount({
    query: { queryKey: ["/api/admin/members/pending-count"], refetchInterval: 60_000 },
  });
  const pendingCount = pendingCountData?.data?.count ?? 0;
  const sweepEligibleCount = pendingCountData?.data?.sweepEligibleCount ?? 0;

  const result = data;
  const currentPageData = assertArray<AdminMember>(result?.data, "/admin/members");

  useEffect(() => {
    if (isLoading || isFetching) return;
    setPersistentHasMore(result?.hasMore ?? false);
    setPersistentNextCursor(result?.nextCursor ?? null);
    if (currentPageData.length > 0) {
      if (cursor) {
        setAccumulatedMembers(prev => {
          const existingIds = new Set(prev.map(m => m.id));
          const newMembers = currentPageData.filter(m => !existingIds.has(m.id));
          return [...prev, ...newMembers];
        });
      } else {
        setAccumulatedMembers(currentPageData);
      }
    } else if (!cursor) {
      setAccumulatedMembers([]);
    }
  }, [currentPageData, isLoading, isFetching, cursor, result?.hasMore, result?.nextCursor]);

  const members: AdminMember[] = accumulatedMembers.length > 0
    ? accumulatedMembers
    : (!cursor ? currentPageData : []);

  const isLoadingMore = cursor !== undefined && isFetching;

  const handleLoadMore = useCallback(() => {
    if (persistentNextCursor && !isFetching) {
      setCursor(persistentNextCursor);
    }
  }, [persistentNextCursor, isFetching]);

  const refreshAfterPendingMutation = async () => {
    setAccumulatedMembers([]);
    setCursor(undefined);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["/api/admin/members"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/admin/members/pending-count"] }),
    ]);
  };

  const handleRunSweep = async () => {
    setSweepRunning(true);
    try {
      const token = localStorage.getItem("lns_auth_token");
      const res = await fetch(`${getApiBaseUrl()}api/admin/members/pending/sweep`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ variant: "destructive", title: "Sweep failed", description: json.error || "Could not run sweep" });
        return;
      }
      toast({ description: `Sweep removed ${json.data?.processed ?? 0} pending account(s).` });
      await refreshAfterPendingMutation();
    } catch {
      toast({ variant: "destructive", title: "Sweep failed", description: "Network error." });
    } finally {
      setSweepRunning(false);
    }
  };

  const handleDeletePending = async (id: number) => {
    if (!window.confirm("Delete this pending account now? This cannot be undone.")) return;
    setDeletingId(id);
    try {
      const token = localStorage.getItem("lns_auth_token");
      const res = await fetch(`${getApiBaseUrl()}api/admin/members/${id}/pending`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ variant: "destructive", title: "Delete failed", description: json.error || "Could not delete account" });
        return;
      }
      toast({ description: "Pending account removed." });
      await refreshAfterPendingMutation();
    } catch {
      toast({ variant: "destructive", title: "Delete failed", description: "Network error." });
    } finally {
      setDeletingId(null);
    }
  };

  const handleInvite = async () => {
    if (!inviteEmail) return;
    setInviteSending(true);
    try {
      const token = localStorage.getItem("lns_auth_token");
      const res = await fetch(`${getApiBaseUrl()}api/users/invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ email: inviteEmail, firstName: inviteFirstName || undefined, lastName: inviteLastName || undefined }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ variant: "destructive", title: "Error", description: json.error || "Failed to send invite." });
        return;
      }
      setInviteResult(json.data);
      toast({ description: "Invite link generated successfully." });
    } catch {
      toast({ variant: "destructive", title: "Error", description: "Failed to send invite." });
    } finally {
      setInviteSending(false);
    }
  };

  const handleCopyLink = () => {
    if (!inviteResult?.inviteLink) return;
    navigator.clipboard.writeText(inviteResult.inviteLink);
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2000);
  };

  const handleCreateMember = async () => {
    if (!createEmail) return;
    setCreateSubmitting(true);
    try {
      const token = localStorage.getItem("lns_auth_token");
      const res = await fetch(`${getApiBaseUrl()}api/admin/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          email: createEmail,
          firstName: createFirstName || undefined,
          lastName: createLastName || undefined,
          complimentaryAccess: createComp,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ variant: "destructive", title: "Error", description: json.error || "Failed to create member." });
        return;
      }
      setCreateResult({ email: json.data.email, temporaryPassword: json.data.temporaryPassword });
      setAccumulatedMembers([]);
      setCursor(undefined);
      await queryClient.invalidateQueries({ queryKey: ["/api/admin/members"] });
      toast({ description: "Member account created." });
    } catch {
      toast({ variant: "destructive", title: "Error", description: "Failed to create member." });
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleCopyPassword = () => {
    if (!createResult?.temporaryPassword) return;
    navigator.clipboard.writeText(createResult.temporaryPassword);
    setPwCopied(true);
    setTimeout(() => setPwCopied(false), 2000);
  };

  const resetCreateDialog = () => {
    setCreateEmail("");
    setCreateFirstName("");
    setCreateLastName("");
    setCreateComp(true);
    setCreateResult(null);
    setPwCopied(false);
  };

  const resetInviteDialog = () => {
    setInviteEmail("");
    setInviteFirstName("");
    setInviteLastName("");
    setInviteResult(null);
    setLinkCopied(false);
  };

  const isInitialLoad = isLoading && !cursor;

  return (
    <div className="space-y-6">
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 mb-8">
        <div>
          <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Members</h1>
          <p className="text-muted-foreground">Manage community access and roles.</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input 
              placeholder="Search email or name..." 
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Dialog open={isCreateOpen} onOpenChange={(open) => { setIsCreateOpen(open); if (!open) resetCreateDialog(); }}>
            <DialogTrigger asChild>
              <Button variant="outline" className="gap-2 shrink-0" data-testid="button-create-member">
                <UserCog className="w-4 h-4" /> Create Member
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-[460px]">
              <DialogHeader>
                <DialogTitle className="font-serif text-xl">Create Member Account</DialogTitle>
                <DialogDescription>
                  Create a member directly without going through the invite or payment flow. A temporary password will be generated for you to share.
                </DialogDescription>
              </DialogHeader>
              {createResult ? (
                <div className="space-y-4 py-4">
                  <div className="bg-green-50 text-green-700 border border-green-200 rounded-lg p-4 text-sm">
                    Account created for <strong>{createResult.email}</strong>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-foreground mb-1.5 block">Temporary Password</label>
                    <div className="flex gap-2">
                      <Input readOnly value={createResult.temporaryPassword} className="text-sm font-mono" data-testid="input-temp-password" />
                      <Button variant="outline" size="icon" onClick={handleCopyPassword} className="shrink-0" data-testid="button-copy-password">
                        {pwCopied ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground mt-2">
                      This is the only time this password will be shown. Share it securely. The member can change it from their account settings after signing in.
                    </p>
                  </div>
                  <DialogFooter>
                    <Button onClick={() => { setIsCreateOpen(false); resetCreateDialog(); }}>Done</Button>
                  </DialogFooter>
                </div>
              ) : (
                <div className="space-y-4 py-4">
                  <div>
                    <label className="text-sm font-medium text-foreground mb-1.5 block">Email *</label>
                    <Input
                      type="email"
                      placeholder="name@example.com"
                      value={createEmail}
                      onChange={(e) => setCreateEmail(e.target.value)}
                      data-testid="input-create-email"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-sm font-medium text-foreground mb-1.5 block">First Name</label>
                      <Input placeholder="John" value={createFirstName} onChange={(e) => setCreateFirstName(e.target.value)} data-testid="input-create-first-name" />
                    </div>
                    <div>
                      <label className="text-sm font-medium text-foreground mb-1.5 block">Last Name</label>
                      <Input placeholder="Doe" value={createLastName} onChange={(e) => setCreateLastName(e.target.value)} data-testid="input-create-last-name" />
                    </div>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-border p-3">
                    <div>
                      <div className="text-sm font-medium text-foreground">Complimentary access</div>
                      <div className="text-xs text-muted-foreground">Free member — bypasses payment</div>
                    </div>
                    <Switch checked={createComp} onCheckedChange={setCreateComp} data-testid="switch-complimentary" />
                  </div>
                  <DialogFooter className="pt-2">
                    <Button type="button" variant="ghost" onClick={() => setIsCreateOpen(false)}>Cancel</Button>
                    <Button onClick={handleCreateMember} disabled={createSubmitting || !createEmail} data-testid="button-submit-create">
                      {createSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                      Create Account
                    </Button>
                  </DialogFooter>
                </div>
              )}
            </DialogContent>
          </Dialog>
          <Dialog open={isInviteOpen} onOpenChange={(open) => { setIsInviteOpen(open); if (!open) resetInviteDialog(); }}>
            <DialogTrigger asChild>
              <Button className="gap-2 shrink-0">
                <UserPlus className="w-4 h-4" /> Invite
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-[425px]">
              <DialogHeader>
                <DialogTitle className="font-serif text-xl">Invite New Member</DialogTitle>
                <DialogDescription>
                  Generate an invite link to share with a new member.
                </DialogDescription>
              </DialogHeader>
              {inviteResult ? (
                <div className="space-y-4 py-4">
                  <div className="bg-green-50 text-green-700 border border-green-200 rounded-lg p-4 text-sm">
                    Invite created for <strong>{inviteEmail}</strong>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-foreground mb-1.5 block">Invite Link</label>
                    <div className="flex gap-2">
                      <Input readOnly value={inviteResult.inviteLink} className="text-sm font-mono" />
                      <Button variant="outline" size="icon" onClick={handleCopyLink} className="shrink-0">
                        {linkCopied ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground mt-2">Share this link with the invitee. Email delivery will be available once SendGrid is configured.</p>
                  </div>
                  <DialogFooter>
                    <Button onClick={() => { setIsInviteOpen(false); resetInviteDialog(); }}>Done</Button>
                  </DialogFooter>
                </div>
              ) : (
                <div className="space-y-4 py-4">
                  <div>
                    <label className="text-sm font-medium text-foreground mb-1.5 block">Email *</label>
                    <Input
                      type="email"
                      placeholder="name@example.com"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-sm font-medium text-foreground mb-1.5 block">First Name</label>
                      <Input
                        placeholder="John"
                        value={inviteFirstName}
                        onChange={(e) => setInviteFirstName(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="text-sm font-medium text-foreground mb-1.5 block">Last Name</label>
                      <Input
                        placeholder="Doe"
                        value={inviteLastName}
                        onChange={(e) => setInviteLastName(e.target.value)}
                      />
                    </div>
                  </div>
                  <DialogFooter className="pt-4">
                    <Button type="button" variant="ghost" onClick={() => setIsInviteOpen(false)}>
                      Cancel
                    </Button>
                    <Button onClick={handleInvite} disabled={inviteSending || !inviteEmail}>
                      {inviteSending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                      Generate Invite
                    </Button>
                  </DialogFooter>
                </div>
              )}
            </DialogContent>
          </Dialog>
        </div>
      </header>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex gap-1 bg-muted p-1 rounded-lg w-fit">
          {(["active", "pending", "inactive"] as MemberTab[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              data-testid={`tab-members-${t}`}
              className={`relative px-3 py-1.5 rounded-md text-sm font-medium transition-all ${
                tab === t ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"
              }`}
            >
              {t === "active" ? "Active" : t === "pending" ? "Pending Payment" : "Inactive"}
              {t === "pending" && pendingCount > 0 && (
                <span className="ml-2 inline-flex items-center justify-center text-[10px] font-semibold rounded-full bg-amber-500/20 text-amber-700 px-1.5 py-0.5">
                  {pendingCount}
                </span>
              )}
            </button>
          ))}
        </div>
        {tab === "pending" && (
          <Button
            variant="outline"
            onClick={handleRunSweep}
            disabled={sweepRunning || sweepEligibleCount === 0}
            className="gap-2"
            data-testid="button-run-sweep"
            title={sweepEligibleCount === 0 ? "No accounts older than 7 days" : `${sweepEligibleCount} eligible for sweep`}
          >
            {sweepRunning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            Run sweep now ({sweepEligibleCount})
          </Button>
        )}
      </div>

      <div className="bg-card border border-border rounded-xl overflow-hidden shadow-sm">
        <Table>
          <TableHeader className="bg-muted/50">
            <TableRow className="hover:bg-transparent">
              <TableHead className="font-medium">User</TableHead>
              <TableHead className="font-medium">Role</TableHead>
              <TableHead className="font-medium">Status</TableHead>
              <TableHead className="font-medium hidden md:table-cell">{tab === "pending" ? "Waiting" : "Joined"}</TableHead>
              <TableHead className="font-medium hidden lg:table-cell text-right">{tab === "pending" ? "Actions" : "Activity"}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isInitialLoad ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={5} className="h-32 text-center">
                  <Loader2 className="w-6 h-6 animate-spin text-primary mx-auto" />
                </TableCell>
              </TableRow>
            ) : members.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={5} className="h-32 text-center text-muted-foreground">
                  {tab === "pending" ? "No accounts waiting on first payment." : "No members found."}
                </TableCell>
              </TableRow>
            ) : (
              members.map((member) => {
                const ageDays = differenceInDays(new Date(), new Date(member.createdAt));
                const rowClick = tab === "pending" ? undefined : () => setLocation(`/admin/members/${member.id}`);
                return (
                <TableRow
                  key={member.id}
                  className={`hover:bg-muted/50 transition-colors group ${tab === "pending" ? "" : "cursor-pointer"}`}
                  onClick={rowClick}
                >
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <Avatar className="w-9 h-9 border border-border">
                        <AvatarImage src={member.profile?.avatarUrl} />
                        <AvatarFallback className="bg-muted text-foreground text-xs">
                          {member.firstName?.[0] || member.email[0].toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <div>
                        <div className="font-medium text-foreground group-hover:text-primary transition-colors">
                          {member.firstName ? `${member.firstName} ${member.lastName || ''}` : member.username || 'Unknown'}
                        </div>
                        <div className="text-xs text-muted-foreground">{member.email}</div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5">
                      <Badge variant="outline" className={`font-normal ${
                        member.role === 'admin' 
                          ? 'border-primary/50 text-primary bg-primary/10' 
                          : ''
                      }`}>
                        {member.role}
                      </Badge>
                      {member.complimentaryAccess && (
                        <Badge variant="outline" className="font-normal border-purple-500/50 text-purple-600 bg-purple-500/10 text-[10px] px-1.5 py-0">
                          <Gift className="w-3 h-3 mr-0.5" /> Comp
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {tab === "pending" || member.signupStatus === "pending_payment" ? (
                      <Badge variant="outline" className="font-normal border-amber-500/50 text-amber-700 bg-amber-500/10">
                        Pending payment
                      </Badge>
                    ) : (
                      <Badge variant="outline" className={`font-normal ${
                        member.isActive
                          ? 'border-green-500/50 text-green-600 bg-green-500/10'
                          : 'border-red-500/50 text-red-600 bg-red-500/10'
                      }`}>
                        {member.isActive ? 'Active' : 'Suspended'}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="hidden md:table-cell text-muted-foreground text-sm">
                    {tab === "pending"
                      ? `${ageDays} day${ageDays === 1 ? "" : "s"}`
                      : format(new Date(member.createdAt), "MMM d, yyyy")}
                  </TableCell>
                  <TableCell className="hidden lg:table-cell text-right text-sm">
                    {tab === "pending" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={(e) => { e.stopPropagation(); handleDeletePending(member.id); }}
                        disabled={deletingId === member.id}
                        data-testid={`button-delete-pending-${member.id}`}
                      >
                        {deletingId === member.id ? (
                          <Loader2 className="w-4 h-4 animate-spin mr-1" />
                        ) : (
                          <Trash2 className="w-4 h-4 mr-1" />
                        )}
                        Delete now
                      </Button>
                    ) : (
                      <>
                        <div className="text-foreground">{member.postCount || 0} posts</div>
                        <div className="text-muted-foreground text-xs">{member.commentCount || 0} comments</div>
                      </>
                    )}
                  </TableCell>
                </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {!isInitialLoad && (
        <div className="flex items-center justify-between pt-2">
          <p className="text-sm text-muted-foreground">
            Showing {members.length} member{members.length !== 1 ? 's' : ''}
            {persistentHasMore ? '+' : ''}
          </p>
          {persistentHasMore && (
            <Button 
              variant="outline" 
              onClick={handleLoadMore} 
              disabled={isLoadingMore}
              className="gap-2"
            >
              {isLoadingMore ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
              Load More
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

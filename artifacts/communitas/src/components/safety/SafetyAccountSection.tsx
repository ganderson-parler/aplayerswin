import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, ShieldOff, EyeOff, FileText, LifeBuoy, Trash2, ExternalLink } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { safetyApi, type BlockedUser, type HiddenItem } from "@/lib/safety-api";
import { Link } from "wouter";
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

const SUPPORT_EMAIL_DISPLAY = "Support@LionsNotSheepden.com";
const SUPPORT_EMAIL_HREF = "support@lionsnotsheepden.com";

export function SafetyAccountSection() {
  const { toast } = useToast();
  const [blocks, setBlocks] = useState<BlockedUser[]>([]);
  const [hides, setHides] = useState<HiddenItem[]>([]);
  const [loadingLists, setLoadingLists] = useState(true);
  const [showDelete, setShowDelete] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [scheduledDeletionAt, setScheduledDeletionAt] = useState<string | null>(null);
  const [canceling, setCanceling] = useState(false);

  const loadLists = async () => {
    setLoadingLists(true);
    try {
      // Blocks/hides are gated server-side during a pending deletion (auth
      // middleware refuses any non-allowlisted route), so we don't await
      // them strictly. The deletion-status check, however, is *always*
      // permitted during the grace window and is the only way the user
      // can discover that their account is scheduled for deletion when
      // they sign back in. We must check it on mount so the cancel
      // affordance is visible without requiring the user to re-initiate
      // deletion.
      const status = await safetyApi.getAccountDeletionStatus().catch(() => null);
      if (status?.deletionRequestedAt && !status.deletedAt) {
        setScheduledDeletionAt(status.hardDeleteAfter || status.deletionRequestedAt);
      }
      const [b, h] = await Promise.all([
        safetyApi.listBlocks().catch(() => [] as BlockedUser[]),
        safetyApi.listHides().catch(() => [] as HiddenItem[]),
      ]);
      setBlocks(b);
      setHides(h);
    } finally {
      setLoadingLists(false);
    }
  };

  useEffect(() => { loadLists(); }, []);

  const handleUnblock = async (u: BlockedUser) => {
    try {
      await safetyApi.unblockUser(u.id);
      setBlocks((prev) => prev.filter((b) => b.id !== u.id));
      toast({ description: "Unblocked." });
    } catch (err: unknown) {
      toast({ variant: "destructive", title: "Could not unblock", description: err instanceof Error ? err.message : "" });
    }
  };

  const handleUnhide = async (h: HiddenItem) => {
    try {
      await safetyApi.unhide(h.targetType, h.targetId);
      setHides((prev) => prev.filter((x) => !(x.targetType === h.targetType && x.targetId === h.targetId)));
      toast({ description: "Unhidden." });
    } catch (err: unknown) {
      toast({ variant: "destructive", title: "Could not unhide", description: err instanceof Error ? err.message : "" });
    }
  };

  const handleDeleteAccount = async () => {
    if (!deletePassword) return;
    setDeleting(true);
    try {
      const res = await safetyApi.requestAccountDeletion(deletePassword);
      setScheduledDeletionAt(res.hardDeleteAfter);
      setShowDelete(false);
      setDeletePassword("");
      toast({
        title: "Account deletion scheduled",
        description: `Your account will be deleted on ${new Date(res.hardDeleteAfter).toLocaleDateString()}. Sign in any time before then to cancel.`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not delete account.";
      toast({ variant: "destructive", title: "Deletion failed", description: msg });
    } finally {
      setDeleting(false);
    }
  };

  const cancelDeletion = async () => {
    setCanceling(true);
    try {
      await safetyApi.cancelAccountDeletion();
      setScheduledDeletionAt(null);
      toast({ description: "Account deletion canceled." });
    } catch (err: unknown) {
      toast({ variant: "destructive", title: "Could not cancel", description: err instanceof Error ? err.message : "" });
    } finally {
      setCanceling(false);
    }
  };

  const displayName = (u: BlockedUser) =>
    u.firstName ? `${u.firstName} ${u.lastName ?? ""}`.trim() : u.username || `Member #${u.id}`;

  return (
    <>
      {/* Blocked members */}
      <section className="bg-card rounded-xl border border-border p-6 md:p-8" data-testid="section-blocked-members">
        <div className="flex items-center gap-3 mb-4">
          <div className="p-2 bg-primary/10 rounded-lg text-primary"><ShieldOff className="w-5 h-5" /></div>
          <div>
            <h2 className="text-lg font-medium">Blocked Members</h2>
            <p className="text-sm text-muted-foreground">Members you've blocked can't see your posts, comment, or message you.</p>
          </div>
        </div>
        {loadingLists ? (
          <div className="flex justify-center py-4"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>
        ) : blocks.length === 0 ? (
          <p className="text-sm text-muted-foreground">You haven't blocked anyone.</p>
        ) : (
          <ul className="divide-y divide-border">
            {blocks.map((b) => (
              <li key={b.id} className="flex items-center justify-between py-3" data-testid={`row-blocked-user-${b.id}`}>
                <div>
                  <div className="font-medium text-sm">{displayName(b)}</div>
                  <div className="text-xs text-muted-foreground">Blocked {new Date(b.blockedAt).toLocaleDateString()}</div>
                </div>
                <Button variant="outline" size="sm" onClick={() => handleUnblock(b)} data-testid={`button-unblock-${b.id}`}>Unblock</Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Hidden content */}
      <section className="bg-card rounded-xl border border-border p-6 md:p-8" data-testid="section-hidden-content">
        <div className="flex items-center gap-3 mb-4">
          <div className="p-2 bg-primary/10 rounded-lg text-primary"><EyeOff className="w-5 h-5" /></div>
          <div>
            <h2 className="text-lg font-medium">Hidden Content</h2>
            <p className="text-sm text-muted-foreground">Posts, comments and messages you've hidden from your feeds.</p>
          </div>
        </div>
        {loadingLists ? (
          <div className="flex justify-center py-4"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>
        ) : hides.length === 0 ? (
          <p className="text-sm text-muted-foreground">No hidden content.</p>
        ) : (
          <ul className="divide-y divide-border max-h-72 overflow-y-auto">
            {hides.map((h) => (
              <li key={`${h.targetType}-${h.targetId}`} className="flex items-center justify-between py-3" data-testid={`row-hidden-${h.targetType}-${h.targetId}`}>
                <div>
                  <div className="text-sm capitalize">{h.targetType}</div>
                  <div className="text-xs text-muted-foreground">Hidden {new Date(h.createdAt).toLocaleDateString()}</div>
                </div>
                <Button variant="outline" size="sm" onClick={() => handleUnhide(h)} data-testid={`button-unhide-${h.targetType}-${h.targetId}`}>Unhide</Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Code of Conduct link */}
      <section className="bg-card rounded-xl border border-border p-6 md:p-8">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-primary/10 rounded-lg text-primary"><FileText className="w-5 h-5" /></div>
            <div>
              <h2 className="text-lg font-medium">Community Code of Conduct</h2>
              <p className="text-sm text-muted-foreground">The standards every member agrees to follow.</p>
            </div>
          </div>
          <Link href="/legal/code-of-conduct"><Button variant="outline" data-testid="link-code-of-conduct">Read</Button></Link>
        </div>
      </section>

      {/* Help & Support */}
      <section className="bg-card rounded-xl border border-border p-6 md:p-8" data-testid="section-help-support">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-primary/10 rounded-lg text-primary"><LifeBuoy className="w-5 h-5" /></div>
            <div>
              <h2 className="text-lg font-medium">Help &amp; Support</h2>
              <p className="text-sm text-muted-foreground">
                Email us at{" "}
                <a className="text-primary underline" href={`mailto:${SUPPORT_EMAIL_HREF}`} data-testid="link-support-email">{SUPPORT_EMAIL_DISPLAY}</a>{" "}
                for any account, billing, or moderation questions. We aim to respond within 24 hours.
              </p>
            </div>
          </div>
          <a href={`mailto:${SUPPORT_EMAIL_HREF}`}>
            <Button variant="outline">
              Email Support <ExternalLink className="w-4 h-4 ml-2" />
            </Button>
          </a>
        </div>
      </section>

      {/* Delete Account */}
      <section className="bg-card rounded-xl border border-destructive/40 p-6 md:p-8" data-testid="section-delete-account">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-destructive/10 rounded-lg text-destructive"><Trash2 className="w-5 h-5" /></div>
            <div>
              <h2 className="text-lg font-medium">Delete Account</h2>
              <p className="text-sm text-muted-foreground max-w-xl">
                Permanently delete your account and personal data. We hold the deletion for 7 days so
                you can change your mind by signing back in. After 7 days, your profile, posts, and
                messages are removed.
              </p>
            </div>
          </div>
          {scheduledDeletionAt ? (
            <div className="flex flex-col items-end gap-2">
              <span className="text-xs text-destructive">
                Scheduled for {new Date(scheduledDeletionAt).toLocaleString()}
              </span>
              <Button variant="outline" onClick={cancelDeletion} disabled={canceling} data-testid="button-cancel-deletion">
                {canceling ? "Canceling…" : "Cancel deletion"}
              </Button>
            </div>
          ) : (
            <Button variant="destructive" onClick={() => setShowDelete(true)} data-testid="button-open-delete">Delete my account</Button>
          )}
        </div>
      </section>

      <AlertDialog open={showDelete} onOpenChange={(open) => { setShowDelete(open); if (!open) setDeletePassword(""); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete your account?</AlertDialogTitle>
            <AlertDialogDescription>
              Enter your password to confirm. Your account will be deactivated immediately and
              permanently deleted in 7 days. To cancel, sign back in within the grace period.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-2">
            <Label htmlFor="delete-password" className="text-sm">Password</Label>
            <Input
              id="delete-password"
              type="password"
              autoComplete="current-password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              className="mt-1"
              data-testid="input-delete-password"
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteAccount}
              disabled={!deletePassword || deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-delete"
            >
              {deleting ? "Deleting…" : "Delete account"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

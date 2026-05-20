import { useState } from "react";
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
import { useToast } from "@/hooks/use-toast";
import { safetyApi } from "@/lib/safety-api";
import { useQueryClient } from "@tanstack/react-query";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: number;
  userName: string;
  onBlocked?: () => void;
}

export function BlockUserDialog({ open, onOpenChange, userId, userName, onBlocked }: Props) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await safetyApi.blockUser(userId);
      toast({ description: `${userName} is blocked. They can no longer see or contact you.` });
      onBlocked?.();
      // Refresh content lists so blocked content disappears immediately
      queryClient.invalidateQueries({ queryKey: ["/api/feed"] });
      queryClient.invalidateQueries({ queryKey: ["/api/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/messaging/conversations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/safety/blocks"] });
      onOpenChange(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not block user.";
      toast({ variant: "destructive", title: "Block failed", description: msg });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Block {userName}?</AlertDialogTitle>
          <AlertDialogDescription>
            They won't be able to see your posts, comment on them, or message you. You won't see their content either. You can unblock them later from Settings → Safety.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="button-cancel-block">Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={handleConfirm} disabled={submitting} data-testid="button-confirm-block">
            {submitting ? "Blocking…" : "Block"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

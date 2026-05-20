import { useState } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Flag, EyeOff, UserX } from "lucide-react";
import { ReportDialog } from "./ReportDialog";
import { BlockUserDialog } from "./BlockUserDialog";
import { safetyApi, type ReportPayload } from "@/lib/safety-api";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";

interface Props {
  targetType: ReportPayload["targetType"];
  targetId: string;
  targetLabel?: string;
  authorId?: number | null;
  authorName?: string | null;
  /** When true, omits the "Block author" option (e.g., on user profiles which surface block separately). */
  hideBlockOption?: boolean;
  /** Optional invalidation key for refreshing the parent list after hiding/blocking. */
  invalidateKey?: unknown[];
  /** Called after the author is blocked. */
  onBlocked?: () => void;
}

/**
 * Shared menu items for non-author UGC actions (Report, Hide, Block).
 * Render these inside a DropdownMenuContent next to author actions.
 */
export function ContentSafetyMenu({ targetType, targetId, targetLabel, authorId, authorName, hideBlockOption, invalidateKey, onBlocked }: Props) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showReport, setShowReport] = useState(false);
  const [showBlock, setShowBlock] = useState(false);

  const canHide = targetType === "card" || targetType === "comment" || targetType === "message";
  const canBlock = !hideBlockOption && typeof authorId === "number" && authorId > 0;

  const handleHide = async () => {
    try {
      await safetyApi.hide(targetType as "card" | "comment" | "message", targetId);
      toast({ description: "Hidden from your feed. Manage in Settings → Safety." });
      if (invalidateKey) queryClient.invalidateQueries({ queryKey: invalidateKey });
      queryClient.invalidateQueries({ queryKey: ["/api/feed"] });
      queryClient.invalidateQueries({ queryKey: ["/api/safety/hides"] });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not hide.";
      toast({ variant: "destructive", title: "Could not hide", description: msg });
    }
  };

  return (
    <>
      <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setShowReport(true); }} data-testid={`menu-report-${targetType}`}>
        <Flag className="mr-2 h-4 w-4" />
        Report
      </DropdownMenuItem>
      {canHide && (
        <DropdownMenuItem onSelect={(e) => { e.preventDefault(); handleHide(); }} data-testid={`menu-hide-${targetType}`}>
          <EyeOff className="mr-2 h-4 w-4" />
          Hide from me
        </DropdownMenuItem>
      )}
      {canBlock && (
        <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setShowBlock(true); }} className="text-destructive focus:text-destructive" data-testid={`menu-block-author-${targetType}`}>
          <UserX className="mr-2 h-4 w-4" />
          Block {authorName || "author"}
        </DropdownMenuItem>
      )}

      <ReportDialog
        open={showReport}
        onOpenChange={setShowReport}
        targetType={targetType}
        targetId={targetId}
        targetLabel={targetLabel}
      />
      {canBlock && authorId && (
        <BlockUserDialog
          open={showBlock}
          onOpenChange={setShowBlock}
          userId={authorId}
          userName={authorName || "this user"}
          onBlocked={() => {
            if (invalidateKey) queryClient.invalidateQueries({ queryKey: invalidateKey });
            onBlocked?.();
          }}
        />
      )}
    </>
  );
}

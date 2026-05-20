import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { MoreHorizontal, Reply, Copy, Pencil, Trash2, Pin, PinOff, Forward } from "lucide-react";
import { ContentSafetyMenu } from "@/components/safety/ContentSafetyMenu";

interface MessageActionMenuProps {
  isMe: boolean;
  isPinned: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onReply: () => void;
  onCopy: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onPinToggle: () => void;
  onForward: () => void;
  messageId?: string;
  conversationId?: string;
  authorId?: number | null;
  authorName?: string | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function MessageActionMenu({
  isMe,
  isPinned,
  canEdit,
  canDelete,
  onReply,
  onCopy,
  onEdit,
  onDelete,
  onPinToggle,
  onForward,
  messageId,
  conversationId,
  authorId,
  authorName,
  open,
  onOpenChange,
}: MessageActionMenuProps) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          className="p-1 rounded-md hover:bg-muted/80 transition-colors"
          aria-label="Message actions"
          data-testid="message-action-trigger"
        >
          <MoreHorizontal className="w-3.5 h-3.5 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={isMe ? "end" : "start"} className="w-44">
        <DropdownMenuItem onClick={onReply}>
          <Reply className="w-4 h-4 mr-2" /> Reply
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onCopy}>
          <Copy className="w-4 h-4 mr-2" /> Copy
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onForward}>
          <Forward className="w-4 h-4 mr-2" /> Forward
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onPinToggle}>
          {isPinned ? <PinOff className="w-4 h-4 mr-2" /> : <Pin className="w-4 h-4 mr-2" />}
          {isPinned ? "Unpin" : "Pin"}
        </DropdownMenuItem>
        {canEdit && (
          <DropdownMenuItem onClick={onEdit}>
            <Pencil className="w-4 h-4 mr-2" /> Edit
          </DropdownMenuItem>
        )}
        {canDelete && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onDelete} className="text-destructive focus:text-destructive">
              <Trash2 className="w-4 h-4 mr-2" /> Delete
            </DropdownMenuItem>
          </>
        )}
        {!isMe && messageId && (
          <>
            <DropdownMenuSeparator />
            <ContentSafetyMenu
              targetType="message"
              targetId={messageId}
              targetLabel="this message"
              authorId={authorId ?? null}
              authorName={authorName ?? "this user"}
              invalidateKey={conversationId ? ["/api/messaging/conversations", conversationId, "messages"] : undefined}
            />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

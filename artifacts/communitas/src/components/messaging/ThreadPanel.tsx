import { Button } from "@/components/ui/button";
import { X } from "lucide-react";
import { type MessageData } from "./types";
import { MessageBubble } from "./MessageBubble";

interface ThreadPanelProps {
  parent: MessageData;
  replies: MessageData[];
  userId: number;
  onClose: () => void;
  onReact: (messageId: string, emoji: string) => void;
}

export function ThreadPanel({ parent, replies, userId, onClose, onReact }: ThreadPanelProps) {
  const parentSenderName = parent.senderFirstName
    ? `${parent.senderFirstName} ${parent.senderLastName || ""}`.trim()
    : parent.senderUsername;

  return (
    <div className="border-t border-border/50 bg-muted/20 max-h-[280px] flex flex-col">
      <div className="flex items-center justify-between px-4 py-2 border-b border-border/30">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-foreground/80">Thread</span>
          <span className="text-xs text-muted-foreground/70 truncate">
            {parentSenderName}: {parent.content?.substring(0, 40)}
            {(parent.content?.length || 0) > 40 ? "..." : ""}
          </span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 rounded-full"
          onClick={onClose}
        >
          <X className="w-3.5 h-3.5" />
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-2 space-y-0.5">
        {replies.length === 0 ? (
          <p className="text-xs text-muted-foreground/60 text-center py-4">No replies yet</p>
        ) : (
          replies.map((msg, i) => {
            const isMe = msg.senderId === userId;
            const prevMsg = i > 0 ? replies[i - 1] : null;
            const isGrouped = prevMsg?.senderId === msg.senderId;
            return (
              <MessageBubble
                key={msg.id}
                msg={msg}
                isMe={isMe}
                showAvatar={!isGrouped}
                showName={!isGrouped && !isMe}
                isGrouped={isGrouped}
                userId={userId}
                onReact={onReact}
              />
            );
          })
        )}
      </div>
    </div>
  );
}

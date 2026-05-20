import { useState } from "react";
import { Send } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { ShareToChatDialog } from "./ShareToChatDialog";
import type { ShareRef } from "./types";

interface ShareToChatButtonProps {
  shareRef: ShareRef;
  className?: string;
  label?: string;
  variant?: "icon" | "text";
}

export function ShareToChatButton({ shareRef, className, label = "Share to chat", variant = "icon" }: ShareToChatButtonProps) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setOpen(true);
        }}
        className={
          className ||
          (variant === "icon"
            ? "p-1.5 rounded-md hover:bg-muted/60 text-muted-foreground hover:text-foreground transition-colors"
            : "inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded-md hover:bg-muted/60 text-muted-foreground hover:text-foreground transition-colors")
        }
        aria-label={label}
        title={label}
        data-testid="share-to-chat-button"
      >
        <Send className="w-3.5 h-3.5" />
        {variant === "text" && <span>{label}</span>}
      </button>
      <ShareToChatDialog
        open={open}
        onOpenChange={setOpen}
        shareRef={shareRef}
        userId={user?.id}
        title="Share to chat"
      />
    </>
  );
}

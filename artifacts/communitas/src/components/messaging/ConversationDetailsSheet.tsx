import { useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { BellOff, Bell, LogOut, Pencil, Pin, PinOff, Check, X } from "lucide-react";
import { type Conversation, getConvDisplayName, getInitials, getDisplayName } from "./types";

interface ConversationDetailsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversation: Conversation;
  userId: number;
  onMuteToggle: () => void;
  onPinToggle: () => void;
  onLeave: () => void;
  onRename: (name: string) => Promise<void> | void;
}

export function ConversationDetailsSheet({
  open,
  onOpenChange,
  conversation,
  userId,
  onMuteToggle,
  onPinToggle,
  onLeave,
  onRename,
}: ConversationDetailsSheetProps) {
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(conversation.name || "");
  const [submitting, setSubmitting] = useState(false);

  const myParticipant = conversation.participants.find((p) => p.userId === userId);
  const isOwner = myParticipant?.role === "owner";
  const displayName = getConvDisplayName(conversation, userId);

  const handleRename = async () => {
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === conversation.name) {
      setRenaming(false);
      return;
    }
    try {
      setSubmitting(true);
      await onRename(trimmed);
      setRenaming(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="h-[90vh] sm:h-auto sm:max-h-screen sm:!max-w-md sm:w-full sm:!inset-y-0 sm:!right-0 sm:!left-auto sm:!bottom-0 sm:!top-0 sm:!border-l sm:!border-t-0 sm:rounded-t-none rounded-t-xl flex flex-col data-[state=open]:sm:slide-in-from-right data-[state=closed]:sm:slide-out-to-right"
      >
        <SheetHeader>
          <SheetTitle className="text-left">
            {conversation.type === "group" ? "Group details" : "Conversation"}
          </SheetTitle>
        </SheetHeader>

        <div className="flex flex-col items-center text-center pt-2 pb-4 border-b border-border/40">
          <Avatar className="w-16 h-16 mb-3">
            <AvatarFallback className="bg-primary/10 text-primary text-lg font-medium">
              {getInitials(displayName)}
            </AvatarFallback>
          </Avatar>
          {renaming && conversation.type === "group" && isOwner ? (
            <div className="flex items-center gap-1 w-full max-w-xs">
              <Input
                autoFocus
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleRename();
                  if (e.key === "Escape") setRenaming(false);
                }}
                className="h-9"
              />
              <Button size="icon" variant="ghost" onClick={handleRename} disabled={submitting} aria-label="Save">
                <Check className="w-4 h-4" />
              </Button>
              <Button size="icon" variant="ghost" onClick={() => setRenaming(false)} aria-label="Cancel">
                <X className="w-4 h-4" />
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <h3 className="text-lg font-semibold">{displayName}</h3>
              {conversation.type === "group" && isOwner && (
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7"
                  onClick={() => {
                    setRenameValue(conversation.name || "");
                    setRenaming(true);
                  }}
                  aria-label="Rename group"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </Button>
              )}
            </div>
          )}
          <p className="text-xs text-muted-foreground mt-1">
            {conversation.type === "group"
              ? `${conversation.participants.length} members`
              : "Direct message"}
          </p>
        </div>

        <div className="py-3 border-b border-border/40 space-y-1">
          <ActionRow
            icon={conversation.isMuted ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
            label="Notifications"
            description={conversation.isMuted ? "Muted — you won't get notified" : "On — you'll get notified for new messages"}
            trailing={
              <Switch
                checked={!conversation.isMuted}
                onCheckedChange={onMuteToggle}
                aria-label="Toggle notifications"
              />
            }
          />
          <ActionRow
            icon={conversation.isPinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
            label={conversation.isPinned ? "Unpin conversation" : "Pin to top"}
            onClick={onPinToggle}
          />
          {conversation.type === "group" && (
            <ActionRow
              icon={<LogOut className="w-4 h-4 text-destructive" />}
              label="Leave conversation"
              destructive
              onClick={() => {
                if (confirm("Leave this conversation? You won't get any new messages.")) {
                  onLeave();
                }
              }}
            />
          )}
          {conversation.type === "dm" && (
            <ActionRow
              icon={<LogOut className="w-4 h-4 text-destructive" />}
              label="Hide conversation"
              destructive
              onClick={() => {
                if (confirm("Hide this conversation from your list?")) {
                  onLeave();
                }
              }}
            />
          )}
        </div>

        <div className="py-3 flex-1 overflow-y-auto">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground/70 px-1 mb-2">
            {conversation.type === "group" ? "Members" : "Participants"}
          </p>
          <ul className="space-y-1">
            {conversation.participants.map((p) => (
              <li key={p.userId} className="flex items-center gap-3 px-1 py-1.5">
                <div className="relative shrink-0">
                  <Avatar className="w-9 h-9">
                    {p.avatarUrl && <AvatarImage src={p.avatarUrl} />}
                    <AvatarFallback className="bg-muted text-muted-foreground text-[11px] font-medium">
                      {getInitials(getDisplayName(p))}
                    </AvatarFallback>
                  </Avatar>
                  {p.online && (
                    <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-background" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">
                    {getDisplayName(p)}
                    {p.userId === userId && <span className="text-xs text-muted-foreground"> (you)</span>}
                  </p>
                  <p className="text-[11px] text-muted-foreground capitalize">
                    {p.role === "owner" ? "Owner" : p.role === "admin" ? "Admin" : (p.online ? "Online" : "Member")}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function ActionRow({
  icon,
  label,
  description,
  trailing,
  onClick,
  destructive,
}: {
  icon: React.ReactNode;
  label: string;
  description?: string;
  trailing?: React.ReactNode;
  onClick?: () => void;
  destructive?: boolean;
}) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      onClick={onClick}
      className={`w-full flex items-center gap-3 px-1 py-2.5 rounded-md ${onClick ? "hover:bg-muted/40 text-left" : ""} ${destructive ? "text-destructive" : ""}`}
    >
      <span className={`shrink-0 w-7 h-7 rounded-md flex items-center justify-center ${destructive ? "bg-destructive/10" : "bg-muted/60"}`}>
        {icon}
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium">{label}</p>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </div>
      {trailing}
    </Comp>
  );
}

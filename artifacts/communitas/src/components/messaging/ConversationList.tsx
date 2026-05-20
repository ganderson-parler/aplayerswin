import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Archive, ArchiveRestore, BellOff, Bell, ChevronDown, ChevronRight, LogOut, MessageSquare, Pin, PinOff, Plus, Search } from "lucide-react";
import { type Conversation, getConvDisplayName } from "./types";
import { ConversationItem } from "./ConversationItem";
import { EmptyState } from "@/components/ui/empty-state";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

interface ConversationListProps {
  conversations: Conversation[];
  selectedConvId: string | null;
  userId?: number;
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onConversationAction?: (
    convId: string,
    action: "mute" | "unmute" | "pin" | "unpin" | "archive" | "unarchive" | "delete" | "read" | "unread",
  ) => void;
}

export function ConversationList({
  conversations,
  selectedConvId,
  userId,
  onSelectConversation,
  onNewConversation,
  onConversationAction,
}: ConversationListProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const handleSwipe = (convId: string, conv: Conversation, action: "mute" | "archive" | "delete" | "read") => {
    if (!onConversationAction) return;
    if (action === "mute") {
      onConversationAction(convId, conv.isMuted ? "unmute" : "mute");
    } else if (action === "archive") {
      onConversationAction(convId, conv.isArchived ? "unarchive" : "archive");
    } else if (action === "delete") {
      onConversationAction(convId, "delete");
    } else if (action === "read") {
      onConversationAction(convId, conv.unreadCount > 0 ? "read" : "unread");
    }
  };

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return conversations.filter((c) => {
      if (!q) return true;
      const name = getConvDisplayName(c, userId).toLowerCase();
      return name.includes(q);
    });
  }, [conversations, searchQuery, userId]);

  const { pinned, active, archived } = useMemo(() => {
    const pinned: Conversation[] = [];
    const active: Conversation[] = [];
    const archived: Conversation[] = [];
    for (const c of filtered) {
      if (c.isArchived) archived.push(c);
      else if (c.isPinned) pinned.push(c);
      else active.push(c);
    }
    return { pinned, active, archived };
  }, [filtered]);

  const renderItem = (conv: Conversation) => (
    <ContextMenu key={conv.id}>
      <ContextMenuTrigger asChild>
        <div>
          <ConversationItem
            conv={conv}
            isActive={conv.id === selectedConvId}
            userId={userId}
            onClick={() => onSelectConversation(conv.id)}
            onSwipeAction={(a) => handleSwipe(conv.id, conv, a)}
          />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem onClick={() => onConversationAction?.(conv.id, conv.isPinned ? "unpin" : "pin")}>
          {conv.isPinned ? (
            <><PinOff className="w-4 h-4 mr-2" />Unpin</>
          ) : (
            <><Pin className="w-4 h-4 mr-2" />Pin to top</>
          )}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onConversationAction?.(conv.id, conv.isMuted ? "unmute" : "mute")}>
          {conv.isMuted ? (
            <><Bell className="w-4 h-4 mr-2" />Unmute</>
          ) : (
            <><BellOff className="w-4 h-4 mr-2" />Mute</>
          )}
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() => onConversationAction?.(conv.id, conv.unreadCount > 0 ? "read" : "unread")}
        >
          <MessageSquare className="w-4 h-4 mr-2" />
          {conv.unreadCount > 0 ? "Mark as read" : "Mark as unread"}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => onConversationAction?.(conv.id, conv.isArchived ? "unarchive" : "archive")}>
          {conv.isArchived ? (
            <><ArchiveRestore className="w-4 h-4 mr-2" />Unarchive</>
          ) : (
            <><Archive className="w-4 h-4 mr-2" />Archive</>
          )}
        </ContextMenuItem>
        <ContextMenuItem
          className="text-destructive focus:text-destructive"
          onClick={() => onConversationAction?.(conv.id, "delete")}
        >
          <LogOut className="w-4 h-4 mr-2" />
          {conv.type === "group" ? "Leave conversation" : "Hide conversation"}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );

  const totalRowCount = pinned.length + active.length + (showArchived ? archived.length : 0);

  return (
    <div
      className={`${
        selectedConvId ? "hidden md:flex" : "flex"
      } flex-col w-full md:w-80 lg:w-96 shrink-0 bg-[hsl(var(--card)/0.6)] border-r border-border/50`}
    >
      <div className="p-4 border-b border-border/50 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold tracking-tight">Messages</h2>
          <Button
            size="icon"
            variant="ghost"
            onClick={onNewConversation}
            className="h-8 w-8 rounded-full hover:bg-primary/10 hover:text-primary"
            aria-label="New conversation"
          >
            <Plus className="w-4 h-4" />
          </Button>
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground/60" />
          <Input
            placeholder="Search conversations..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9 h-9 bg-muted/50 border-0 focus-visible:ring-1 focus-visible:ring-primary/30 rounded-lg"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {totalRowCount === 0 && archived.length === 0 ? (
          <div className="flex items-center justify-center h-full">
            <EmptyState
              variant="bare"
              icon={MessageSquare}
              title={searchQuery ? "No matches" : "No conversations yet"}
              description={
                searchQuery
                  ? "Try a different name or start a new conversation."
                  : "Start a new conversation to begin messaging your brothers."
              }
            />
          </div>
        ) : (
          <>
            {pinned.length > 0 && (
              <SectionHeader icon={<Pin className="w-3 h-3" />} label="Pinned" />
            )}
            {pinned.map(renderItem)}
            {active.length > 0 && pinned.length > 0 && (
              <SectionHeader label="All" />
            )}
            {active.map(renderItem)}
            {archived.length > 0 && (
              <button
                onClick={() => setShowArchived((v) => !v)}
                className="w-full flex items-center gap-2 px-4 py-2 text-[11px] uppercase tracking-wide text-muted-foreground/70 hover:text-foreground hover:bg-white/[0.03] border-t border-border/30 mt-2"
              >
                {showArchived ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                Archived
                <span className="text-muted-foreground/50 normal-case tracking-normal">({archived.length})</span>
              </button>
            )}
            {showArchived && archived.map(renderItem)}
          </>
        )}
      </div>
    </div>
  );
}

function SectionHeader({ icon, label }: { icon?: React.ReactNode; label: string }) {
  return (
    <div className="flex items-center gap-1.5 px-4 pt-3 pb-1 text-[11px] uppercase tracking-wide text-muted-foreground/70">
      {icon}
      <span>{label}</span>
    </div>
  );
}

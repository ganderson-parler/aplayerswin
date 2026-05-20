import { useRef, useEffect, useState, useMemo, useCallback } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ArrowLeft, ArrowDown, BellOff, MessageSquare, Users, Loader2 } from "lucide-react";
import {
  type Conversation,
  type MessageData,
  getConvDisplayName,
  getInitials,
  formatDateDivider,
  formatTypingNames,
  isSameDay,
  isWithinMinutes,
  getDmPartner,
} from "./types";
import { MessageBubble } from "./MessageBubble";
import { MessageComposer, type ComposerSendPayload } from "./MessageComposer";
import { ThreadPanel } from "./ThreadPanel";
import { DateDivider } from "./DateDivider";
import { ConversationDetailsSheet } from "./ConversationDetailsSheet";
import { PinnedRail } from "./PinnedRail";
import { safetyApi } from "@/lib/safety-api";
import { ShieldOff } from "lucide-react";

interface ChatViewProps {
  conversation: Conversation | null;
  messages: MessageData[];
  messagesLoading: boolean;
  userId: number;
  threadParent: MessageData | null;
  threadMessages: MessageData[];
  typingUsers: number[];
  pinnedRefreshKey: number;
  onBack: () => void;
  onSendMessage: (payload: ComposerSendPayload) => Promise<void>;
  onTyping: () => void;
  onReact: (messageId: string, emoji: string) => void;
  onOpenThread: (msg: MessageData) => void;
  onCloseThread: () => void;
  onEditMessage: (msg: MessageData, newContent: string) => Promise<void>;
  onDeleteMessage: (msg: MessageData) => Promise<void>;
  onPinToggleMessage: (msg: MessageData) => Promise<void>;
  onForwardMessage: (msg: MessageData) => void;
  onMuteToggle?: () => void;
  onPinToggle?: () => void;
  onLeave?: () => void;
  onRename?: (name: string) => Promise<void>;
}

export function ChatView({
  conversation,
  messages,
  messagesLoading,
  userId,
  threadParent,
  threadMessages,
  typingUsers,
  pinnedRefreshKey,
  onBack,
  onSendMessage,
  onTyping,
  onReact,
  onOpenThread,
  onCloseThread,
  onEditMessage,
  onDeleteMessage,
  onPinToggleMessage,
  onForwardMessage,
  onMuteToggle,
  onPinToggle,
  onLeave,
  onRename,
}: ChatViewProps) {
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const composerWrapperRef = useRef<HTMLDivElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [replyTo, setReplyTo] = useState<MessageData | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  // Snapshot the lastReadAt for this conversation when it's first opened
  const [unreadAnchor, setUnreadAnchor] = useState<{ convId: string; iso: string | null } | null>(null);
  useEffect(() => {
    if (!conversation) {
      setUnreadAnchor(null);
      return;
    }
    setUnreadAnchor((prev) => {
      if (prev?.convId === conversation.id) return prev;
      const me = conversation.participants.find((p) => p.userId === userId);
      return { convId: conversation.id, iso: me?.lastReadAt || null };
    });
    setReplyTo(null);
  }, [conversation?.id, userId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    const html = document.documentElement;
    const scrollToEnd = () =>
      requestAnimationFrame(() =>
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }),
      );
    const classObs = new MutationObserver(() => {
      if (html.classList.contains("kb-open")) scrollToEnd();
    });
    classObs.observe(html, { attributes: true, attributeFilter: ["class"] });
    let sizeObs: ResizeObserver | null = null;
    if (composerWrapperRef.current && typeof ResizeObserver !== "undefined") {
      sizeObs = new ResizeObserver(() => {
        if (html.classList.contains("kb-open")) scrollToEnd();
      });
      sizeObs.observe(composerWrapperRef.current);
    }
    return () => {
      classObs.disconnect();
      sizeObs?.disconnect();
    };
  }, []);

  const firstUnreadIndex = useMemo(() => {
    if (!conversation || !unreadAnchor || unreadAnchor.convId !== conversation.id) return -1;
    const anchor = unreadAnchor.iso ? new Date(unreadAnchor.iso).getTime() : 0;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m.senderId === userId) continue;
      const t = new Date(m.createdAt).getTime();
      if (!unreadAnchor.iso || t > anchor) return i;
    }
    return -1;
  }, [messages, unreadAnchor, conversation, userId]);

  const unreadCountFromAnchor = useMemo(() => {
    if (firstUnreadIndex < 0) return 0;
    return messages.slice(firstUnreadIndex).filter((m) => m.senderId !== userId).length;
  }, [messages, firstUnreadIndex, userId]);

  const scrollToBottom = () =>
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });

  const jumpToMessage = useCallback((messageId: string) => {
    const root = messagesScrollRef.current;
    if (!root) return;
    const el = root.querySelector(`[data-message-id="${messageId}"]`) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setHighlightId(messageId);
      setTimeout(() => setHighlightId((cur) => (cur === messageId ? null : cur)), 1800);
    }
  }, []);

  // Hooks must run on every render and in the same order, so derive the
  // values needed by the dmBlocked effect *before* the early return for
  // "no conversation selected" below.
  const participants = Array.isArray(conversation?.participants) ? conversation.participants : [];
  const otherParticipant = conversation?.type === "dm"
    ? participants.find((p) => p?.userId !== userId)
    : null;

  const [dmBlocked, setDmBlocked] = useState<{ direction: "i_blocked" | "they_blocked" | null }>({ direction: null });
  useEffect(() => {
    if (!conversation || conversation.type !== "dm" || !otherParticipant) {
      setDmBlocked({ direction: null });
      return;
    }
    let cancelled = false;
    safetyApi.getBlockStatus(otherParticipant.userId)
      .then((res) => {
        if (cancelled) return;
        if (res.iBlocked) setDmBlocked({ direction: "i_blocked" });
        else if (res.theyBlocked) setDmBlocked({ direction: "they_blocked" });
        else setDmBlocked({ direction: null });
      })
      .catch(() => setDmBlocked({ direction: null }));
    return () => { cancelled = true; };
  }, [conversation?.id, otherParticipant?.userId]);

  if (!conversation) {
    return (
      <div className="hidden md:flex flex-1 flex-col items-center justify-center text-muted-foreground p-8 bg-background/50">
        <div className="w-16 h-16 rounded-full bg-muted/30 flex items-center justify-center mb-4">
          <MessageSquare className="w-7 h-7 opacity-30" />
        </div>
        <p className="text-sm font-medium">Select a conversation</p>
        <p className="text-xs mt-1 text-muted-foreground/60">Choose from your existing conversations or start a new one</p>
      </div>
    );
  }

  const displayName = getConvDisplayName(conversation, userId);
  const dmPartner = getDmPartner(conversation, userId);
  const headerAvatarUrl = dmPartner?.avatarUrl || null;
  const isOnline = !!dmPartner?.online;
  const isGroupOwner = participants.find((p) => p.userId === userId)?.role === "owner";

  const otherLastReadAt = otherParticipant?.lastReadAt
    ? new Date(otherParticipant.lastReadAt).getTime()
    : null;

  const getReadStatus = (msg: MessageData): "delivered" | "read" | null => {
    if (msg.senderId !== userId) return null;
    if (conversation.type !== "dm") return null;
    if (!otherLastReadAt) return "delivered";
    const msgTime = new Date(msg.createdAt).getTime();
    return msgTime <= otherLastReadAt ? "read" : "delivered";
  };

  const typingLabel = formatTypingNames(typingUsers, participants);

  const headerSubtitle = conversation.type === "group"
    ? `${participants.length} member${participants.length === 1 ? "" : "s"}`
    : isOnline
      ? "Online now"
      : "Direct message";

  return (
    <div
      className={`${conversation ? "flex" : "hidden md:flex"} flex-col flex-1 min-w-0 min-h-0 bg-background/80 relative`}
    >
      <div className="p-3 px-4 border-b border-border/50 flex items-center gap-3 bg-card/30 backdrop-blur-sm">
        <Button
          variant="ghost"
          size="icon"
          className="md:hidden shrink-0 h-8 w-8 rounded-full"
          onClick={onBack}
          aria-label="Back"
        >
          <ArrowLeft className="w-4 h-4" />
        </Button>
        <button
          onClick={() => setDetailsOpen(true)}
          className="flex items-center gap-3 flex-1 min-w-0 text-left rounded-md hover:bg-muted/40 -ml-1 px-1 py-1"
          aria-label="Conversation details"
        >
          <div className="relative shrink-0">
            <Avatar className="w-9 h-9 ring-2 ring-primary/20">
              {headerAvatarUrl && <AvatarImage src={headerAvatarUrl} alt={displayName} />}
              <AvatarFallback className="bg-primary/10 text-primary text-xs font-medium">
                {conversation.type === "group" ? (
                  <Users className="w-3.5 h-3.5" />
                ) : (
                  getInitials(displayName)
                )}
              </AvatarFallback>
            </Avatar>
            {conversation.type === "dm" && isOnline && (
              <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-background" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <p className="text-sm font-semibold truncate">{displayName}</p>
              {conversation.isMuted && <BellOff className="w-3 h-3 shrink-0 text-muted-foreground/70" />}
            </div>
            <p className="text-[11px] text-muted-foreground/70">{headerSubtitle}</p>
          </div>
        </button>
      </div>

      {dmBlocked.direction && (
        <div className="flex items-start gap-2 px-4 py-2 border-b border-destructive/30 bg-destructive/5 text-xs text-destructive" data-testid="banner-dm-blocked">
          <ShieldOff className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>
            {dmBlocked.direction === "i_blocked"
              ? "You've blocked this member. Unblock from their profile or Settings → Safety to resume messaging."
              : "You can't reply to this conversation."}
          </span>
        </div>
      )}

      <PinnedRail
        conversationId={conversation.id}
        refreshKey={pinnedRefreshKey}
        onJumpTo={jumpToMessage}
      />

      <div
        ref={messagesScrollRef}
        className="flex-1 overflow-y-auto px-4 py-2 md:!pb-2"
        style={{
          // The composer is `position: fixed` on mobile with
          // `bottom: max(safe-area, --kb-inset)`. Reserve scroll space that
          // tracks the same offset (NOT the sum) so the last bubble lands
          // flush above the composer in both keyboard-open and -closed
          // states. On desktop (`md:`) the composer is back in flow, so
          // this padding is overridden via `md:!pb-2` above.
          paddingBottom:
            "calc(var(--chat-composer-h, 4rem) + max(env(safe-area-inset-bottom), var(--kb-inset, 0px)))",
        }}
      >
        {messagesLoading ? (
          <div className="flex items-center justify-center h-full">
            <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground text-sm">
            <div className="w-12 h-12 rounded-full bg-muted/30 flex items-center justify-center mb-3">
              <MessageSquare className="w-5 h-5 opacity-40" />
            </div>
            <p className="font-medium">No messages yet</p>
            <p className="text-xs text-muted-foreground/60 mt-1">Say hello!</p>
          </div>
        ) : (
          // Anchor messages to the bottom of the visible area when the
          // conversation is short, so a one-line DM sits just above the
          // composer instead of leaving a huge empty gap.
          <div className="min-h-full flex flex-col justify-end">
          {messages.map((msg, i) => {
            const isMe = msg.senderId === userId;
            const prevMsg = i > 0 ? messages[i - 1] : null;
            const showDateDivider = !prevMsg || !isSameDay(prevMsg.createdAt, msg.createdAt);
            const isGrouped =
              prevMsg &&
              prevMsg.senderId === msg.senderId &&
              isSameDay(prevMsg.createdAt, msg.createdAt) &&
              isWithinMinutes(prevMsg.createdAt, msg.createdAt, 2);
            const showAvatar = !isGrouped;
            const showName = !isGrouped && !isMe;
            const readStatus = getReadStatus(msg);
            const showUnreadDivider = i === firstUnreadIndex;

            return (
              <div key={msg.id}>
                {showDateDivider && <DateDivider label={formatDateDivider(msg.createdAt)} />}
                {showUnreadDivider && (
                  <div className="flex items-center gap-2 my-2 px-1" data-testid="unread-divider">
                    <div className="flex-1 h-px bg-primary/40" />
                    <span className="text-[11px] font-semibold text-primary uppercase tracking-wide">
                      {unreadCountFromAnchor} new message{unreadCountFromAnchor === 1 ? "" : "s"}
                    </span>
                    <div className="flex-1 h-px bg-primary/40" />
                  </div>
                )}
                <MessageBubble
                  msg={msg}
                  isMe={isMe}
                  isGroupOwner={isGroupOwner}
                  showAvatar={!!showAvatar}
                  showName={!!showName}
                  isGrouped={!!isGrouped}
                  userId={userId}
                  participants={participants}
                  onReact={onReact}
                  onOpenThread={onOpenThread}
                  onReply={(m) => setReplyTo(m)}
                  onEdit={onEditMessage}
                  onDelete={onDeleteMessage}
                  onPinToggle={onPinToggleMessage}
                  onForward={onForwardMessage}
                  onJumpTo={jumpToMessage}
                  readStatus={readStatus}
                  highlightId={highlightId}
                />
              </div>
            );
          })}
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {firstUnreadIndex >= 0 && unreadCountFromAnchor > 1 && (
        <div className="absolute bottom-24 right-4 z-10">
          <Button
            size="sm"
            variant="secondary"
            onClick={scrollToBottom}
            className="shadow-md gap-1.5"
          >
            <ArrowDown className="w-3.5 h-3.5" />
            Jump to latest
          </Button>
        </div>
      )}

      {typingLabel && (
        <div className="px-4 py-1.5 border-t border-border/20">
          <div className="flex items-center gap-2 text-xs text-muted-foreground/70">
            <div className="flex gap-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/40 animate-bounce" style={{ animationDelay: "0ms" }} />
              <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/40 animate-bounce" style={{ animationDelay: "150ms" }} />
              <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/40 animate-bounce" style={{ animationDelay: "300ms" }} />
            </div>
            <span className="italic">{typingLabel}</span>
          </div>
        </div>
      )}

      {threadParent && (
        <ThreadPanel
          parent={threadParent}
          replies={threadMessages}
          userId={userId}
          onClose={onCloseThread}
          onReact={onReact}
        />
      )}

      <div ref={composerWrapperRef}>
        <MessageComposer
          onSend={onSendMessage}
          onTyping={onTyping}
          placeholder={
            dmBlocked.direction
              ? (dmBlocked.direction === "i_blocked"
                  ? "You blocked this person. Unblock to send messages."
                  : "Messaging unavailable.")
              : (threadParent ? "Reply in thread..." : "Type a message...")
          }
          participants={participants}
          selfUserId={userId}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          disabled={!!dmBlocked.direction}
        />
      </div>

      {onMuteToggle && onPinToggle && onLeave && onRename && (
        <ConversationDetailsSheet
          open={detailsOpen}
          onOpenChange={setDetailsOpen}
          conversation={conversation}
          userId={userId}
          onMuteToggle={onMuteToggle}
          onPinToggle={onPinToggle}
          onLeave={() => {
            setDetailsOpen(false);
            onLeave();
          }}
          onRename={onRename}
        />
      )}
    </div>
  );
}

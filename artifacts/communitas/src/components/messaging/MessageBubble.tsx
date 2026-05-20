import { useState, useRef, useCallback, useEffect } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Reply, Pin, Pencil, Check, X } from "lucide-react";
import { type MessageData, type Participant, getInitials, formatTime } from "./types";
import { ReactionBar } from "./ReactionBar";
import { MediaMessage } from "./MediaMessage";
import { LinkPreview, extractUrls } from "./LinkPreview";
import { MessageActionMenu } from "./MessageActionMenu";

interface MessageBubbleProps {
  msg: MessageData;
  isMe: boolean;
  isGroupOwner?: boolean;
  showAvatar: boolean;
  showName: boolean;
  isGrouped: boolean;
  userId: number;
  participants?: Participant[];
  onReact: (messageId: string, emoji: string) => void;
  onOpenThread?: (msg: MessageData) => void;
  onReply?: (msg: MessageData) => void;
  onEdit?: (msg: MessageData, newContent: string) => Promise<void>;
  onDelete?: (msg: MessageData) => Promise<void>;
  onPinToggle?: (msg: MessageData) => Promise<void>;
  onForward?: (msg: MessageData) => void;
  onJumpTo?: (messageId: string) => void;
  readStatus?: "delivered" | "read" | null;
  highlightId?: string | null;
}

const LONG_PRESS_MS = 500;
const EDIT_WINDOW_MS = 15 * 60 * 1000;

export function MessageBubble({
  msg,
  isMe,
  isGroupOwner,
  showAvatar,
  showName,
  isGrouped,
  userId,
  participants,
  onReact,
  onOpenThread,
  onReply,
  onEdit,
  onDelete,
  onPinToggle,
  onForward,
  onJumpTo,
  readStatus,
  highlightId,
}: MessageBubbleProps) {
  const [showReactions, setShowReactions] = useState(false);
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(msg.content || "");
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setEditValue(msg.content || "");
  }, [msg.content]);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchStartRef.current = null;
  }, []);

  useEffect(() => {
    return () => cancelLongPress();
  }, [cancelLongPress]);

  const canShowActionMenuRef = useRef(false);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    const touch = e.touches[0];
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
    longPressTimerRef.current = setTimeout(() => {
      setShowReactions(true);
      if (canShowActionMenuRef.current) setActionMenuOpen(true);
      longPressTimerRef.current = null;
    }, LONG_PRESS_MS);
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (!touchStartRef.current) return;
    const touch = e.touches[0];
    const dx = Math.abs(touch.clientX - touchStartRef.current.x);
    const dy = Math.abs(touch.clientY - touchStartRef.current.y);
    if (dx > 10 || dy > 10) cancelLongPress();
  }, [cancelLongPress]);

  const handleTouchEnd = useCallback(() => cancelLongPress(), [cancelLongPress]);

  const handleReact = useCallback((emoji: string) => {
    onReact(msg.id, emoji);
    setShowReactions(false);
  }, [onReact, msg.id]);

  const senderName = msg.senderFirstName
    ? `${msg.senderFirstName} ${msg.senderLastName || ""}`.trim()
    : msg.senderUsername;

  const isDeleted = !!msg.deletedAt;
  const isPinned = !!msg.isPinnedInConversation;
  const ageMs = Date.now() - new Date(msg.createdAt).getTime();
  const canEdit = isMe && !isDeleted && msg.type === "text" && ageMs < EDIT_WINDOW_MS;
  const canDelete = !isDeleted && (isMe || !!isGroupOwner);
  const isHighlighted = highlightId && highlightId === msg.id;

  const hasMedia = !!msg.mediaUrl && (msg.type === "image" || msg.type === "video" || msg.type === "voice" || msg.type === "file");
  const isShare = msg.type === "share" && !!msg.shareRef;
  const urls = msg.content ? extractUrls(msg.content) : [];
  const hasReactions = !isDeleted && Object.keys(msg.reactions || {}).length > 0;
  const canShowActionMenu = !isDeleted && !editing && !!onReply && !!onPinToggle && !!onForward && !!onDelete;
  canShowActionMenuRef.current = canShowActionMenu;

  // Render content with @mention highlights
  const renderTextContent = (text: string) => {
    if (!participants || !participants.length) return text;
    const parts: (string | React.ReactNode)[] = [];
    const regex = /@([a-zA-Z0-9_]+)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text))) {
      if (m.index > last) parts.push(text.slice(last, m.index));
      const handle = m[1];
      const isYou = participants.some((p) => p.userId === userId && p.username?.toLowerCase() === handle.toLowerCase());
      const matched = participants.some((p) => p.username?.toLowerCase() === handle.toLowerCase());
      parts.push(
        <span
          key={`${m.index}-${handle}`}
          className={`font-semibold ${matched ? (isYou ? "text-amber-500" : "text-primary") : ""}`}
        >
          @{handle}
        </span>,
      );
      last = m.index + m[0].length;
    }
    if (last < text.length) parts.push(text.slice(last));
    return parts;
  };

  const submitEdit = async () => {
    const v = editValue.trim();
    if (!v || !onEdit || v === msg.content) {
      setEditing(false);
      return;
    }
    try {
      await onEdit(msg, v);
      setEditing(false);
    } catch {
      /* keep editing open */
    }
  };

  return (
    <div
      data-message-id={msg.id}
      className={`group flex gap-2 ${isMe ? "flex-row-reverse" : ""} ${isGrouped ? "mt-0.5" : "mt-3"} ${isHighlighted ? "bg-primary/5 -mx-2 px-2 rounded-md transition-colors" : ""}`}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") setShowReactions(true); }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") setShowReactions(false); }}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      <div className={`w-8 shrink-0 ${showAvatar ? "" : "invisible"}`}>
        {showAvatar && (
          <Avatar className="w-8 h-8">
            <AvatarImage src={msg.senderAvatarUrl || undefined} />
            <AvatarFallback className="bg-primary/10 text-primary text-[10px] font-medium">
              {getInitials(senderName)}
            </AvatarFallback>
          </Avatar>
        )}
      </div>
      <div className={`max-w-[75%] relative ${isMe ? "items-end" : "items-start"}`}>
        {showName && !isMe && (
          <p className="text-[11px] text-muted-foreground/70 mb-1 ml-1 font-medium">{senderName}</p>
        )}
        {isPinned && !isDeleted && (
          <div className={`flex items-center gap-1 text-[10px] text-primary/70 mb-0.5 ${isMe ? "justify-end mr-1" : "ml-1"}`}>
            <Pin className="w-2.5 h-2.5" /> Pinned
          </div>
        )}

        <div className="relative">
          {!isDeleted && !editing && (
            <ReactionBar onReact={handleReact} visible={showReactions} isMe={isMe} />
          )}

          <div
            // For media (voice / image / video / shares) we apply the
            // `no-ios-drag` utility so iOS WKWebView's "Lift to Drag"
            // gesture cannot float the bubble — or its inner play
            // button — out as a draggable preview. Plain text bubbles
            // intentionally skip this so users can long-press to
            // select / copy message text natively.
            className={`rounded-2xl px-3.5 py-2 text-sm leading-relaxed inline-block ${
              isMe
                ? "bg-primary text-primary-foreground rounded-br-md"
                : "bg-muted/80 rounded-bl-md"
            } ${(hasMedia || isShare) && !isDeleted ? "p-1.5 no-ios-drag" : ""}`}
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
          >
            {isDeleted ? (
              <span className="italic text-current/60">This message was deleted</span>
            ) : editing ? (
              <div className="flex flex-col gap-2 min-w-[220px]">
                <textarea
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      submitEdit();
                    } else if (e.key === "Escape") {
                      setEditing(false);
                    }
                  }}
                  rows={2}
                  autoFocus
                  className="bg-background/30 text-current rounded-md p-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-current/40 resize-none"
                />
                <div className="flex gap-1 justify-end">
                  <button onClick={() => setEditing(false)} className="p-1 rounded hover:bg-current/10" aria-label="Cancel edit">
                    <X className="w-3.5 h-3.5" />
                  </button>
                  <button onClick={submitEdit} className="p-1 rounded hover:bg-current/10" aria-label="Save edit">
                    <Check className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ) : (
              <>
                {msg.quotedMessage && (
                  <button
                    type="button"
                    onClick={() => onJumpTo && onJumpTo(msg.quotedMessage!.id)}
                    className="block w-full text-left mb-1.5 px-2 py-1 rounded-md bg-current/10 border-l-2 border-current/40 hover:bg-current/20 transition-colors"
                  >
                    <p className="text-[10px] font-semibold opacity-80">{msg.quotedMessage.senderName}</p>
                    <p className="text-xs opacity-80 truncate">
                      {msg.quotedMessage.deleted ? "Original message was deleted" : (msg.quotedMessage.content || (msg.quotedMessage.type === "voice" ? "Voice message" : msg.quotedMessage.type === "image" ? "Photo" : msg.quotedMessage.type === "video" ? "Video" : "Attachment"))}
                    </p>
                  </button>
                )}

                {(hasMedia && msg.mediaUrl) || isShare ? (
                  <MediaMessage type={msg.type} mediaUrl={msg.mediaUrl || ""} content={msg.content} shareRef={msg.shareRef || undefined} senderName={senderName} />
                ) : (
                  msg.content && <span>{renderTextContent(msg.content)}</span>
                )}
              </>
            )}
          </div>

          {!hasMedia && !isShare && !isDeleted && urls.length > 0 && <LinkPreview url={urls[0]} />}
        </div>

        {hasReactions && (
          <div className={`flex flex-wrap gap-1 mt-1 ${isMe ? "justify-end mr-1" : "ml-1"}`}>
            {Object.entries(msg.reactions).map(([emoji, userIds]) => (
              <button
                key={emoji}
                onClick={() => onReact(msg.id, emoji)}
                className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-xs border transition-all duration-150 ${
                  (userIds as number[]).includes(userId)
                    ? "bg-primary/10 border-primary/30 text-primary"
                    : "bg-muted/50 border-border/50 hover:bg-muted"
                }`}
              >
                <span>{emoji}</span>
                <span className="text-[10px] font-medium">{(userIds as number[]).length}</span>
              </button>
            ))}
          </div>
        )}

        <div className={`flex items-center gap-1.5 mt-0.5 ${isMe ? "justify-end mr-1" : "ml-1"} opacity-0 group-hover:opacity-100 transition-opacity`}>
          {!isDeleted && !msg.parentMessageId && onOpenThread && (
            <button
              onClick={() => onOpenThread(msg)}
              className="p-1 rounded-md hover:bg-muted/80 flex items-center gap-1 transition-colors"
              aria-label="Reply in thread"
            >
              <Reply className="w-3.5 h-3.5 text-muted-foreground" />
              {msg.replyCount > 0 && (
                <span className="text-[11px] text-primary font-medium">{msg.replyCount}</span>
              )}
            </button>
          )}
          {canShowActionMenu && onReply && onPinToggle && onForward && onDelete && (
            <MessageActionMenu
              isMe={isMe}
              isPinned={isPinned}
              canEdit={canEdit}
              canDelete={canDelete}
              onReply={() => onReply(msg)}
              onCopy={() => navigator.clipboard?.writeText(msg.content || "").catch(() => {})}
              onEdit={() => setEditing(true)}
              onDelete={() => onDelete(msg)}
              onPinToggle={() => onPinToggle(msg)}
              onForward={() => onForward(msg)}
              messageId={msg.id}
              conversationId={msg.conversationId}
              authorId={msg.senderId}
              authorName={msg.senderFirstName ? `${msg.senderFirstName}${msg.senderLastName ? " " + msg.senderLastName : ""}` : msg.senderUsername || null}
              open={actionMenuOpen}
              onOpenChange={(o) => {
                setActionMenuOpen(o);
                if (!o) setShowReactions(false);
              }}
            />
          )}
          <span className="text-[10px] text-muted-foreground/50">
            {formatTime(msg.createdAt)}
            {msg.editedAt && !isDeleted && <span className="ml-1 italic opacity-70">(edited)</span>}
          </span>
        </div>

        {isMe && readStatus && !isDeleted && (
          <div className="flex justify-end mr-1 mt-0.5">
            <span className={`text-[10px] ${readStatus === "read" ? "text-primary" : "text-muted-foreground/50"}`}>
              {readStatus === "read" ? "Read" : "Delivered"}
            </span>
          </div>
        )}

        {isMe && msg.type === "text" && !isDeleted && canEdit && (
          // hidden marker for tests / future affordance
          <span className="hidden" data-can-edit><Pencil /></span>
        )}
      </div>
    </div>
  );
}

import { useRef, useState, useCallback, useEffect } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { BellOff, Pin, Users } from "lucide-react";
import {
  type Conversation,
  getConvDisplayName,
  getInitials,
  formatTime,
  getDmPartner,
} from "./types";

interface ConversationItemProps {
  conv: Conversation;
  isActive: boolean;
  userId?: number;
  onClick: () => void;
  onSwipeAction?: (action: "mute" | "archive" | "delete" | "read") => void;
  onLongPress?: (rect: DOMRect) => void;
}

const SWIPE_THRESHOLD = 64;
const SWIPE_MAX = 192;
const LONG_PRESS_MS = 500;

export function ConversationItem({
  conv,
  isActive,
  userId,
  onClick,
  onSwipeAction,
  onLongPress,
}: ConversationItemProps) {
  const displayName = getConvDisplayName(conv, userId);
  const dmPartner = getDmPartner(conv, userId);
  const avatarUrl = dmPartner?.avatarUrl || null;
  const isOnline = !!dmPartner?.online;
  // For groups, surface up to two member avatars as a small stack
  const groupAvatars = conv.type === "group"
    ? (conv.participants || [])
        .filter((p) => p.userId !== userId && p.avatarUrl)
        .slice(0, 2)
    : [];

  const containerRef = useRef<HTMLDivElement>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startXRef = useRef<number | null>(null);
  const startYRef = useRef<number | null>(null);
  const movedRef = useRef(false);
  const [offset, setOffset] = useState(0);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => cancelLongPress(), [cancelLongPress]);

  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    startXRef.current = t.clientX;
    startYRef.current = t.clientY;
    movedRef.current = false;
    if (onLongPress) {
      longPressTimerRef.current = setTimeout(() => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) onLongPress(rect);
        longPressTimerRef.current = null;
      }, LONG_PRESS_MS);
    }
  };

  const onTouchMove = (e: React.TouchEvent) => {
    if (startXRef.current === null || startYRef.current === null) return;
    const t = e.touches[0];
    const dx = t.clientX - startXRef.current;
    const dy = t.clientY - startYRef.current;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
      cancelLongPress();
      movedRef.current = true;
    }
    if (Math.abs(dy) > Math.abs(dx)) return;
    const clamped = Math.max(-SWIPE_MAX, Math.min(SWIPE_MAX, dx));
    setOffset(clamped);
  };

  const onTouchEnd = () => {
    cancelLongPress();
    if (Math.abs(offset) < SWIPE_THRESHOLD) {
      setOffset(0);
      return;
    }
    // Snap open at threshold to reveal actions; user must tap action.
    if (Math.abs(offset) >= SWIPE_THRESHOLD) {
      setOffset(offset < 0 ? -SWIPE_MAX : SWIPE_THRESHOLD);
    }
  };

  const closeSwipe = () => setOffset(0);

  const handleAction = (action: "mute" | "archive" | "delete" | "read") => {
    closeSwipe();
    onSwipeAction?.(action);
  };

  const handleClick = () => {
    if (movedRef.current || offset !== 0) {
      closeSwipe();
      return;
    }
    onClick();
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    if (!onLongPress) return;
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect) onLongPress(rect);
  };

  return (
    <div ref={containerRef} className="relative overflow-hidden">
      {offset < 0 && (
        <div className="absolute inset-y-0 right-0 flex items-stretch">
          <button
            onClick={() => handleAction("mute")}
            className="px-3 bg-amber-500/90 text-white text-xs font-medium"
            aria-label="Mute conversation"
          >
            {conv.isMuted ? "Unmute" : "Mute"}
          </button>
          <button
            onClick={() => handleAction("archive")}
            className="px-3 bg-slate-500/90 text-white text-xs font-medium"
            aria-label="Archive conversation"
          >
            {conv.isArchived ? "Unarchive" : "Archive"}
          </button>
          <button
            onClick={() => handleAction("delete")}
            className="px-3 bg-destructive text-destructive-foreground text-xs font-medium"
            aria-label={conv.type === "group" ? "Leave conversation" : "Delete conversation"}
          >
            {conv.type === "group" ? "Leave" : "Delete"}
          </button>
        </div>
      )}
      {offset > 0 && (
        <div className="absolute inset-y-0 left-0 flex items-stretch">
          <button
            onClick={() => handleAction("read")}
            className="px-3 bg-primary text-primary-foreground text-xs font-medium"
            aria-label="Mark read or unread"
          >
            {conv.unreadCount > 0 ? "Mark read" : "Mark unread"}
          </button>
        </div>
      )}
      <button
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        style={{ transform: `translateX(${offset}px)`, transition: offset === 0 ? "transform 200ms ease" : undefined }}
        className={`w-full flex items-center gap-3 p-3 px-4 text-left transition-colors duration-150 bg-[hsl(var(--card)/0.6)] ${
          isActive
            ? "bg-primary/8 border-l-2 border-primary"
            : "hover:bg-white/[0.04] border-l-2 border-transparent"
        }`}
      >
        <div className="relative shrink-0 w-11 h-11">
          {conv.type === "group" && groupAvatars.length >= 2 ? (
            <>
              <Avatar className="w-7 h-7 absolute top-0 left-0 ring-2 ring-background">
                <AvatarImage src={groupAvatars[0].avatarUrl!} />
                <AvatarFallback className="text-[9px] bg-muted text-muted-foreground">
                  {getInitials(groupAvatars[0].firstName || groupAvatars[0].username)}
                </AvatarFallback>
              </Avatar>
              <Avatar className="w-7 h-7 absolute bottom-0 right-0 ring-2 ring-background">
                <AvatarImage src={groupAvatars[1].avatarUrl!} />
                <AvatarFallback className="text-[9px] bg-muted text-muted-foreground">
                  {getInitials(groupAvatars[1].firstName || groupAvatars[1].username)}
                </AvatarFallback>
              </Avatar>
            </>
          ) : (
            <Avatar className={`w-11 h-11 ring-2 ${isActive ? "ring-primary/30" : "ring-transparent"} transition-all`}>
              {avatarUrl && <AvatarImage src={avatarUrl} alt={displayName} />}
              {conv.type === "group" && groupAvatars[0]?.avatarUrl && (
                <AvatarImage src={groupAvatars[0].avatarUrl} alt={displayName} />
              )}
              <AvatarFallback className={`text-xs font-medium ${isActive ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>
                {conv.type === "group" ? <Users className="w-4 h-4" /> : getInitials(displayName)}
              </AvatarFallback>
            </Avatar>
          )}
          {conv.type === "dm" && isOnline && (
            <span
              className="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-500 ring-2 ring-background"
              aria-label="Online"
            />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-1">
            <div className="flex items-center gap-1.5 min-w-0">
              {conv.isPinned && <Pin className="w-3 h-3 shrink-0 text-muted-foreground" />}
              <span
                className={`text-sm truncate ${
                  conv.unreadCount > 0 && !conv.isMuted
                    ? "font-semibold text-foreground"
                    : "font-medium text-foreground/80"
                }`}
              >
                {displayName}
              </span>
              {conv.isMuted && <BellOff className="w-3 h-3 shrink-0 text-muted-foreground/70" />}
            </div>
            {conv.lastMessageAt && (
              <span
                className={`text-[11px] ml-2 shrink-0 ${
                  conv.unreadCount > 0 && !conv.isMuted ? "text-primary font-medium" : "text-muted-foreground"
                }`}
              >
                {formatTime(conv.lastMessageAt)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <span
              className={`text-xs truncate flex-1 ${
                conv.unreadCount > 0 && !conv.isMuted ? "text-foreground/60" : "text-muted-foreground/70"
              }`}
            >
              {conv.lastMessagePreview || "No messages yet"}
            </span>
            {conv.unreadCount > 0 && (
              <Badge
                className={`h-5 min-w-[20px] px-1.5 text-[10px] shrink-0 border-0 rounded-full ${
                  conv.isMuted
                    ? "bg-muted-foreground/30 text-foreground/70"
                    : "bg-primary text-primary-foreground"
                }`}
              >
                {conv.unreadCount}
              </Badge>
            )}
          </div>
        </div>
      </button>
    </div>
  );
}

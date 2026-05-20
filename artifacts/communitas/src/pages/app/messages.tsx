import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { useWS } from "@/contexts/WebSocketContext";
import { useToast } from "@/hooks/use-toast";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Loader2, MessageSquarePlus, Sparkles, X } from "lucide-react";

import { ConversationList } from "@/components/messaging/ConversationList";
import { ChatView } from "@/components/messaging/ChatView";
import { ShareToChatDialog } from "@/components/messaging/ShareToChatDialog";
import type { ComposerSendPayload } from "@/components/messaging/MessageComposer";
import {
  type Conversation,
  type MessageData,
  type MemberOption,
  type Participant,
  apiFetch,
  apiFetchList,
  getInitials,
  getDisplayName,
} from "@/components/messaging/types";
import { assertArray } from "@/lib/api-shape";

type ConvAction = "mute" | "unmute" | "pin" | "unpin" | "archive" | "unarchive" | "delete" | "read" | "unread";

export default function MessagesPage() {
  const { user } = useAuth();
  const ws = useWS();
  const { toast } = useToast();

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageData[]>([]);
  const [loading, setLoading] = useState(true);
  const [conversationsLoadFailed, setConversationsLoadFailed] = useState(false);
  const [showNewConv, setShowNewConv] = useState(false);
  const [newConvType, setNewConvType] = useState<"dm" | "group">("dm");
  const [newConvName, setNewConvName] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<MemberOption[]>([]);
  const [memberSearch, setMemberSearch] = useState("");
  const [memberResults, setMemberResults] = useState<MemberOption[]>([]);
  const [recentContacts, setRecentContacts] = useState<MemberOption[]>([]);
  const [suggestedContacts, setSuggestedContacts] = useState<MemberOption[]>([]);
  const [threadParent, setThreadParent] = useState<MessageData | null>(null);
  const [threadMessages, setThreadMessages] = useState<MessageData[]>([]);
  const [typingUsers, setTypingUsers] = useState<Record<string, number[]>>({});
  const [pinnedRefreshKey, setPinnedRefreshKey] = useState(0);
  const [forwardMsg, setForwardMsg] = useState<MessageData | null>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const typingClearTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const selectedConv = conversations.find((c) => c.id === selectedConvId);

  useEffect(() => {
    loadConversations();
    loadRecentContacts();
    loadSuggestedContacts();

    const TWENTY_MINUTES = 20 * 60 * 1000;
    const refreshInterval = setInterval(() => {
      void loadConversations();
    }, TWENTY_MINUTES);

    return () => clearInterval(refreshInterval);
  }, []);

  const loadConversations = async () => {
    setConversationsLoadFailed(false);
    // Single quick automatic retry for transient hiccups (e.g. the brief
    // network blip that can happen right after a stream ends and the page
    // unmounts a bunch of WebRTC sockets at once). Only the second failure
    // surfaces a UI; the first is silently retried after a short backoff
    // so a one-frame race doesn't show a destructive red toast.
    const tryOnce = async () => {
      const json = await apiFetch("/messaging/conversations");
      setConversations(Array.isArray(json?.data) ? json.data : []);
    };
    try {
      await tryOnce();
      setConversationsLoadFailed(false);
    } catch {
      try {
        await new Promise((r) => setTimeout(r, 600));
        await tryOnce();
        setConversationsLoadFailed(false);
      } catch {
        // Show an inline empty/error state with a "Try again" affordance
        // instead of a destructive toast — toasts on auto-load on mount
        // are confusing because the user didn't initiate anything.
        setConversationsLoadFailed(true);
      }
    } finally {
      setLoading(false);
    }
  };

  const loadRecentContacts = async () => {
    try {
      const items = await apiFetchList<MemberOption>("/messaging/recent-contacts?limit=6");
      setRecentContacts(items);
    } catch {
      setRecentContacts([]);
    }
  };

  const loadSuggestedContacts = async () => {
    try {
      const items = await apiFetchList<MemberOption>("/messaging/suggested-contacts?limit=3");
      setSuggestedContacts(items);
    } catch {
      setSuggestedContacts([]);
    }
  };

  // Subscribe to presence for everyone we have a relationship with
  const presenceUserIds = useMemo(() => {
    const set = new Set<number>();
    for (const c of conversations) {
      for (const p of c.participants || []) {
        if (p.userId !== user?.id) set.add(p.userId);
      }
    }
    return Array.from(set);
  }, [conversations, user?.id]);

  useEffect(() => {
    if (presenceUserIds.length === 0) return;
    ws.subscribePresence(presenceUserIds);
    return () => {
      ws.unsubscribePresence(presenceUserIds);
    };
  }, [presenceUserIds, ws]);

  useEffect(() => {
    const updatePresence = (userId: number, online: boolean) => {
      setConversations((prev) =>
        prev.map((c) => ({
          ...c,
          participants: c.participants.map((p) =>
            p.userId === userId ? { ...p, online } : p,
          ),
        })),
      );
    };
    const removePresence = ws.addHandler("presence_update", (data: { userId: number; online: boolean }) => {
      updatePresence(data.userId, data.online);
    });
    const removeSnapshot = ws.addHandler("presence_snapshot", (data: { online: number[] }) => {
      const onlineSet = new Set(data.online);
      setConversations((prev) =>
        prev.map((c) => ({
          ...c,
          participants: c.participants.map((p) => ({ ...p, online: onlineSet.has(p.userId) })),
        })),
      );
    });
    return () => {
      removePresence();
      removeSnapshot();
    };
  }, [ws]);

  useEffect(() => {
    if (!selectedConvId) return;
    apiFetch(`/messaging/conversations/${selectedConvId}/read`, { method: "POST" }).catch(() => {});
    ws.subscribe(selectedConvId);
    return () => {
      ws.unsubscribe(selectedConvId);
    };
  }, [selectedConvId]);

  const { data: fetchedMessages, isLoading: messagesLoading, isError: messagesError } = useQuery({
    queryKey: ["/messaging/messages", selectedConvId],
    queryFn: async () => {
      const items = await apiFetchList<MessageData>(
        `/messaging/conversations/${selectedConvId!}/messages`,
      );
      return items.reverse();
    },
    enabled: !!selectedConvId,
    staleTime: 20 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
  });

  useEffect(() => {
    if (fetchedMessages) {
      setMessages(fetchedMessages);
    }
  }, [fetchedMessages]);

  useEffect(() => {
    if (messagesError) {
      toast({ variant: "destructive", title: "Error", description: "Failed to load messages" });
    }
  }, [messagesError, toast]);

  useEffect(() => {
    const removeNewMsg = ws.addHandler("new_message", (data: MessageData) => {
      if (data.conversationId === selectedConvId) {
        if (!data.parentMessageId) {
          setMessages((prev) => [...prev, data]);
        }
        if (data.parentMessageId && threadParent && data.parentMessageId === threadParent.id) {
          setThreadMessages((prev) => [...prev, data]);
        }
        if (data.parentMessageId) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === data.parentMessageId ? { ...m, replyCount: m.replyCount + 1 } : m,
            ),
          );
        }
      }
      setConversations((prev) => {
        const updated = prev.map((c) =>
          c.id === data.conversationId
            ? {
                ...c,
                lastMessageAt: data.createdAt,
                lastMessagePreview: data.content?.substring(0, 100) || "Attachment",
                messageCount: c.messageCount + 1,
                unreadCount: data.conversationId === selectedConvId ? 0 : c.unreadCount + 1,
              }
            : c,
        );
        return sortConversations(updated);
      });
    });

    const removeReaction = ws.addHandler("reaction_update", (data: { messageId: string; reactions: Record<string, number[]> }) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === data.messageId ? { ...m, reactions: data.reactions } : m)),
      );
      setThreadMessages((prev) =>
        prev.map((m) => (m.id === data.messageId ? { ...m, reactions: data.reactions } : m)),
      );
    });

    const removeTyping = ws.addHandler("typing", (data: { conversationId: string; userId: number }) => {
      if (data.userId === user?.id) return;
      setTypingUsers((prev) => {
        const convTyping = prev[data.conversationId] || [];
        if (!convTyping.includes(data.userId)) {
          return { ...prev, [data.conversationId]: [...convTyping, data.userId] };
        }
        return prev;
      });
      const key = `${data.conversationId}:${data.userId}`;
      const existing = typingClearTimersRef.current.get(key);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        typingClearTimersRef.current.delete(key);
        setTypingUsers((prev) => {
          const convTyping = (prev[data.conversationId] || []).filter((id) => id !== data.userId);
          return { ...prev, [data.conversationId]: convTyping };
        });
      }, 3000);
      typingClearTimersRef.current.set(key, timer);
    });

    const removeRename = ws.addHandler("conversation_updated", (data: { conversationId: string; name: string }) => {
      setConversations((prev) =>
        prev.map((c) => (c.id === data.conversationId ? { ...c, name: data.name } : c)),
      );
    });

    const removeUpdated = ws.addHandler(
      "message_updated",
      (data: { messageId: string; conversationId: string; content: string; editedAt: string }) => {
        const apply = (m: MessageData) =>
          m.id === data.messageId ? { ...m, content: data.content, editedAt: data.editedAt } : m;
        setMessages((prev) => prev.map(apply));
        setThreadMessages((prev) => prev.map(apply));
      },
    );

    const removeDeleted = ws.addHandler(
      "message_deleted",
      (data: { messageId: string; conversationId: string; deletedAt: string }) => {
        const apply = (m: MessageData) =>
          m.id === data.messageId
            ? { ...m, deletedAt: data.deletedAt, content: null, mediaUrl: null, shareRef: null, isPinnedInConversation: false }
            : m;
        setMessages((prev) => prev.map(apply));
        setThreadMessages((prev) => prev.map(apply));
        setPinnedRefreshKey((k) => k + 1);
      },
    );

    const removePinned = ws.addHandler(
      "message_pinned",
      (data: { messageId: string; conversationId: string; pinned: boolean; pinnedAt?: string }) => {
        const apply = (m: MessageData) =>
          m.id === data.messageId
            ? { ...m, isPinnedInConversation: data.pinned, pinnedAt: data.pinned ? data.pinnedAt || new Date().toISOString() : null }
            : m;
        setMessages((prev) => prev.map(apply));
        setThreadMessages((prev) => prev.map(apply));
        setPinnedRefreshKey((k) => k + 1);
      },
    );

    const removeLeft = ws.addHandler("participant_left", (data: { conversationId: string; userId: number }) => {
      setConversations((prev) =>
        prev.map((c) =>
          c.id === data.conversationId
            ? { ...c, participants: c.participants.filter((p) => p.userId !== data.userId) }
            : c,
        ),
      );
    });

    return () => {
      removeNewMsg();
      removeReaction();
      removeTyping();
      removeRename();
      removeUpdated();
      removeDeleted();
      removePinned();
      removeLeft();
    };
  }, [selectedConvId, threadParent, user?.id]);

  useEffect(() => {
    const timers = typingClearTimersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  const sendMessage = async (payload: ComposerSendPayload) => {
    if (!selectedConvId) return;
    const body: Record<string, unknown> = {};
    if (payload.content) body.content = payload.content;
    if (payload.mediaUrl) {
      body.mediaUrl = payload.mediaUrl;
      body.type = payload.mediaType || "image";
    }
    if (payload.fileMeta) body.fileMeta = payload.fileMeta;
    if (payload.voiceMeta) body.voiceMeta = payload.voiceMeta;
    if (payload.quotedMessageId) body.quotedMessageId = payload.quotedMessageId;
    if (payload.mentionedUserIds && payload.mentionedUserIds.length > 0) {
      body.mentionedUserIds = payload.mentionedUserIds;
    }
    if (!body.content && !body.mediaUrl) return;
    if (threadParent) {
      body.parentMessageId = threadParent.id;
    }
    const json = await apiFetch(`/messaging/conversations/${selectedConvId}/messages`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    const sent = json.data;
    if (sent) {
      if (!sent.parentMessageId) {
        setMessages((prev) => {
          if (prev.some((m) => m.id === sent.id)) return prev;
          return [...prev, sent];
        });
      } else if (threadParent && sent.parentMessageId === threadParent.id) {
        setThreadMessages((prev) => {
          if (prev.some((m) => m.id === sent.id)) return prev;
          return [...prev, sent];
        });
        setMessages((prev) =>
          prev.map((m) =>
            m.id === sent.parentMessageId ? { ...m, replyCount: m.replyCount + 1 } : m,
          ),
        );
      }
      setConversations((prev) => {
        const updated = prev.map((c) =>
          c.id === sent.conversationId
            ? {
                ...c,
                lastMessageAt: sent.createdAt,
                lastMessagePreview: sent.content?.substring(0, 100) || "Attachment",
                messageCount: c.messageCount + 1,
                unreadCount: 0,
              }
            : c,
        );
        return sortConversations(updated);
      });
    }
  };

  const editMessage = async (msg: MessageData, content: string) => {
    try {
      const json = await apiFetch(`/messaging/messages/${msg.id}`, {
        method: "PATCH",
        body: JSON.stringify({ content }),
      });
      const editedAt = json?.data?.editedAt || new Date().toISOString();
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, content, editedAt } : m)));
    } catch {
      toast({ variant: "destructive", description: "Could not edit message" });
      throw new Error("edit failed");
    }
  };

  const deleteMessage = async (msg: MessageData) => {
    if (!confirm("Delete this message? This cannot be undone.")) return;
    try {
      const json = await apiFetch(`/messaging/messages/${msg.id}`, { method: "DELETE" });
      const deletedAt = json?.data?.deletedAt || new Date().toISOString();
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id
            ? { ...m, deletedAt, content: null, mediaUrl: null, shareRef: null, isPinnedInConversation: false }
            : m,
        ),
      );
      setPinnedRefreshKey((k) => k + 1);
    } catch {
      toast({ variant: "destructive", description: "Could not delete message" });
    }
  };

  const togglePinMessage = async (msg: MessageData) => {
    try {
      const method = msg.isPinnedInConversation ? "DELETE" : "POST";
      await apiFetch(`/messaging/messages/${msg.id}/pin`, { method });
      setPinnedRefreshKey((k) => k + 1);
    } catch {
      toast({ variant: "destructive", description: "Could not update pin" });
    }
  };

  const toggleReaction = async (messageId: string, emoji: string) => {
    try {
      await apiFetch(`/messaging/messages/${messageId}/reactions`, {
        method: "POST",
        body: JSON.stringify({ emoji }),
      });
    } catch {
      toast({ variant: "destructive", title: "Error", description: "Failed to update reaction" });
    }
  };

  const openThread = async (msg: MessageData) => {
    setThreadParent(msg);
    try {
      const items = await apiFetchList<MessageData>(
        `/messaging/conversations/${msg.conversationId}/messages/${msg.id}/thread`,
      );
      setThreadMessages(items.reverse());
    } catch {
      setThreadMessages([]);
    }
  };

  const handleTyping = useCallback(() => {
    if (!selectedConvId) return;
    clearTimeout(typingTimeoutRef.current);
    ws.sendTyping(selectedConvId);
    typingTimeoutRef.current = setTimeout(() => {}, 3000);
  }, [selectedConvId, ws]);

  const handleConversationAction = async (convId: string, action: ConvAction) => {
    const conv = conversations.find((c) => c.id === convId);
    if (!conv) return;

    if (action === "delete") {
      const label = conv.type === "group" ? "Leave this conversation?" : "Hide this conversation from your list?";
      if (!confirm(label)) return;
      try {
        await apiFetch(`/messaging/conversations/${convId}`, { method: "DELETE" });
        setConversations((prev) => prev.filter((c) => c.id !== convId));
        if (selectedConvId === convId) setSelectedConvId(null);
      } catch {
        toast({ variant: "destructive", title: "Error", description: "Failed to remove conversation" });
      }
      return;
    }

    if (action === "read" || action === "unread") {
      // Local-only "unread" — full server-side unread mark is out of scope.
      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId ? { ...c, unreadCount: action === "read" ? 0 : Math.max(c.unreadCount, 1) } : c,
        ),
      );
      if (action === "read") {
        apiFetch(`/messaging/conversations/${convId}/read`, { method: "POST" }).catch(() => {});
      }
      return;
    }

    const stateUpdate: Record<string, boolean> = {};
    if (action === "pin") stateUpdate.isPinned = true;
    if (action === "unpin") stateUpdate.isPinned = false;
    if (action === "mute") stateUpdate.isMuted = true;
    if (action === "unmute") stateUpdate.isMuted = false;
    if (action === "archive") stateUpdate.isArchived = true;
    if (action === "unarchive") stateUpdate.isArchived = false;

    try {
      const json = await apiFetch(`/messaging/conversations/${convId}/state`, {
        method: "PATCH",
        body: JSON.stringify(stateUpdate),
      });
      const updated = json?.data;
      if (!updated) return;
      setConversations((prev) =>
        sortConversations(
          prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  isPinned: updated.isPinned,
                  isMuted: updated.isMuted,
                  isArchived: updated.isArchived,
                }
              : c,
          ),
        ),
      );
    } catch {
      toast({ variant: "destructive", title: "Error", description: "Could not update conversation" });
    }
  };

  const handleRenameConversation = async (name: string) => {
    if (!selectedConvId) return;
    try {
      await apiFetch(`/messaging/conversations/${selectedConvId}`, {
        method: "PATCH",
        body: JSON.stringify({ name }),
      });
      setConversations((prev) =>
        prev.map((c) => (c.id === selectedConvId ? { ...c, name } : c)),
      );
    } catch {
      toast({ variant: "destructive", title: "Error", description: "Could not rename conversation" });
    }
  };

  useEffect(() => {
    if (!memberSearch.trim()) {
      setMemberResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const json = await apiFetch(`/users?search=${encodeURIComponent(memberSearch)}&limit=10`);
        const raw = json?.data ?? json;
        const list = assertArray<MemberOption>(
          Array.isArray(raw) ? raw : raw?.data,
          "/users",
        );
        const members = list.filter(
          (m) => m.id !== user?.id && !selectedMembers.some((s) => s.id === m.id),
        );
        setMemberResults(members);
      } catch {
        setMemberResults([]);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [memberSearch, selectedMembers, user?.id]);

  const startConversationWith = (member: MemberOption) => {
    setNewConvType("dm");
    setSelectedMembers([member]);
    setMemberSearch("");
    setShowNewConv(true);
  };

  const createConversation = async () => {
    if (selectedMembers.length === 0) return;
    if (newConvType === "group" && !newConvName.trim()) return;

    try {
      const json = await apiFetch("/messaging/conversations", {
        method: "POST",
        body: JSON.stringify({
          type: newConvType,
          name: newConvType === "group" ? newConvName.trim() : undefined,
          participantIds: selectedMembers.map((m) => m.id),
        }),
      });
      const conv = json.data;
      setConversations((prev) => {
        const next = prev.find((c) => c.id === conv.id)
          ? prev.map((c) => (c.id === conv.id ? { ...conv, unreadCount: 0 } : c))
          : [{ ...conv, unreadCount: 0 }, ...prev];
        return sortConversations(next);
      });
      setSelectedConvId(conv.id);
      setShowNewConv(false);
      setNewConvName("");
      setSelectedMembers([]);
      setMemberSearch("");
      loadRecentContacts();
    } catch {
      toast({ variant: "destructive", title: "Error", description: "Failed to create conversation" });
    }
  };

  const currentTypingUsers = selectedConvId ? (typingUsers[selectedConvId] || []) : [];

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (conversationsLoadFailed && conversations.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-64 px-6 text-center">
        <p className="text-sm font-semibold mb-1">We couldn't load your conversations</p>
        <p className="text-xs text-muted-foreground mb-4 max-w-xs">
          Check your connection and try again.
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setLoading(true);
            void loadConversations();
          }}
        >
          Try again
        </Button>
      </div>
    );
  }

  const showSuggestionsPane =
    !selectedConvId &&
    conversations.filter((c) => !c.isArchived).length < 3 &&
    suggestedContacts.length > 0;

  return (
    <div
      className="flex flex-col h-full md:h-screen"
    >
      <div className="flex flex-1 min-h-0 overflow-hidden border border-border/40 rounded-none md:rounded-xl md:m-4 bg-card shadow-sm">
        <ConversationList
          conversations={conversations}
          selectedConvId={selectedConvId}
          userId={user?.id}
          onSelectConversation={setSelectedConvId}
          onNewConversation={() => setShowNewConv(true)}
          onConversationAction={handleConversationAction}
        />

        {showSuggestionsPane && !selectedConvId ? (
          <div className="hidden md:flex flex-1 flex-col items-center justify-center p-8 bg-background/50">
            <Sparkles className="w-7 h-7 text-primary/60 mb-3" />
            <p className="text-sm font-semibold mb-1">Get the conversation going</p>
            <p className="text-xs text-muted-foreground/70 mb-5 text-center max-w-xs">
              Brothers from your topics you haven't messaged yet. Tap to start a DM.
            </p>
            <div className="grid grid-cols-1 gap-2 w-full max-w-sm">
              {suggestedContacts.map((m) => (
                <SuggestionRow key={m.id} member={m} onStart={() => startConversationWith(m)} />
              ))}
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="mt-5 gap-2"
              onClick={() => setShowNewConv(true)}
            >
              <MessageSquarePlus className="w-4 h-4" />
              Start a different conversation
            </Button>
          </div>
        ) : (
          <ChatView
            conversation={selectedConv || null}
            messages={messages}
            messagesLoading={messagesLoading}
            userId={user?.id || 0}
            threadParent={threadParent}
            threadMessages={threadMessages}
            typingUsers={currentTypingUsers}
            pinnedRefreshKey={pinnedRefreshKey}
            onBack={() => {
              setSelectedConvId(null);
              setThreadParent(null);
              loadConversations();
            }}
            onSendMessage={sendMessage}
            onTyping={handleTyping}
            onReact={toggleReaction}
            onOpenThread={openThread}
            onCloseThread={() => {
              setThreadParent(null);
              setThreadMessages([]);
            }}
            onEditMessage={editMessage}
            onDeleteMessage={deleteMessage}
            onPinToggleMessage={togglePinMessage}
            onForwardMessage={(m) => setForwardMsg(m)}
            onMuteToggle={
              selectedConv
                ? () => handleConversationAction(selectedConv.id, selectedConv.isMuted ? "unmute" : "mute")
                : undefined
            }
            onPinToggle={
              selectedConv
                ? () => handleConversationAction(selectedConv.id, selectedConv.isPinned ? "unpin" : "pin")
                : undefined
            }
            onLeave={
              selectedConv
                ? () => handleConversationAction(selectedConv.id, "delete")
                : undefined
            }
            onRename={handleRenameConversation}
          />
        )}
      </div>

      {forwardMsg && (
        <ShareToChatDialog
          open={!!forwardMsg}
          onOpenChange={(v) => !v && setForwardMsg(null)}
          forwardMessageId={forwardMsg.id}
          userId={user?.id}
          title="Forward message"
        />
      )}

      <Dialog open={showNewConv} onOpenChange={setShowNewConv}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New Conversation</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="flex gap-2">
              <Button
                variant={newConvType === "dm" ? "default" : "outline"}
                size="sm"
                onClick={() => {
                  setNewConvType("dm");
                  setSelectedMembers(selectedMembers.slice(0, 1));
                }}
              >
                Direct Message
              </Button>
              <Button
                variant={newConvType === "group" ? "default" : "outline"}
                size="sm"
                onClick={() => setNewConvType("group")}
              >
                Group Chat
              </Button>
            </div>

            {newConvType === "group" && (
              <Input
                placeholder="Group name"
                value={newConvName}
                onChange={(e) => setNewConvName(e.target.value)}
              />
            )}

            {recentContacts.length > 0 && selectedMembers.length === 0 && (
              <div>
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground/70 mb-2">
                  Recent
                </p>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {recentContacts.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => {
                        if (newConvType === "dm") {
                          setSelectedMembers([m]);
                        } else if (!selectedMembers.some((s) => s.id === m.id)) {
                          setSelectedMembers((prev) => [...prev, m]);
                        }
                      }}
                      className="flex flex-col items-center gap-1 shrink-0 w-16 hover:opacity-80"
                    >
                      <Avatar className="w-12 h-12">
                        {m.avatarUrl && <AvatarImage src={m.avatarUrl} />}
                        <AvatarFallback className="text-xs">{getInitials(getDisplayName(m as Pick<Participant, "firstName" | "lastName" | "username">))}</AvatarFallback>
                      </Avatar>
                      <span className="text-[11px] truncate w-full text-center">
                        {m.firstName || m.username}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="text-sm font-medium mb-2 block">
                {newConvType === "dm" ? "Select member" : "Add members"}
              </label>
              {selectedMembers.length > 0 && (
                <div className="flex flex-wrap gap-1 mb-2">
                  {selectedMembers.map((m) => (
                    <Badge
                      key={m.id}
                      variant="secondary"
                      className="cursor-pointer pl-1.5 gap-1.5 py-1"
                      onClick={() => setSelectedMembers((prev) => prev.filter((p) => p.id !== m.id))}
                    >
                      <Avatar className="w-4 h-4">
                        {m.avatarUrl && <AvatarImage src={m.avatarUrl} />}
                        <AvatarFallback className="text-[8px]">
                          {(m.firstName?.[0] || m.username[0]).toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      {m.firstName || m.username}
                      <X className="w-3 h-3" />
                    </Badge>
                  ))}
                </div>
              )}
              <Input
                placeholder="Search members..."
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
              />
              {memberResults.length > 0 && (
                <div className="mt-2 border border-border rounded-md max-h-40 overflow-y-auto">
                  {memberResults.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => {
                        if (newConvType === "dm") {
                          setSelectedMembers([m]);
                        } else {
                          setSelectedMembers((prev) => [...prev, m]);
                        }
                        setMemberSearch("");
                        setMemberResults([]);
                      }}
                      className="w-full flex items-center gap-2 p-2 hover:bg-secondary text-left text-sm"
                    >
                      <Avatar className="w-6 h-6">
                        {m.avatarUrl && <AvatarImage src={m.avatarUrl} />}
                        <AvatarFallback className="text-[10px]">
                          {(m.firstName?.[0] || m.username[0]).toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      {m.firstName ? `${m.firstName} ${m.lastName || ""}`.trim() : m.username}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowNewConv(false)}>
              Cancel
            </Button>
            <Button
              onClick={createConversation}
              disabled={
                selectedMembers.length === 0 ||
                (newConvType === "group" && !newConvName.trim())
              }
            >
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function sortConversations(list: Conversation[]): Conversation[] {
  return [...list].sort((a, b) => {
    if (!!a.isPinned !== !!b.isPinned) return a.isPinned ? -1 : 1;
    const aTime = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : 0;
    const bTime = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : 0;
    return bTime - aTime;
  });
}

function SuggestionRow({ member, onStart }: { member: MemberOption; onStart: () => void }) {
  const name = member.firstName ? `${member.firstName} ${member.lastName || ""}`.trim() : member.username;
  return (
    <div className="flex items-center gap-3 p-3 rounded-lg border border-border/40 bg-card/40">
      <Avatar className="w-10 h-10">
        {member.avatarUrl && <AvatarImage src={member.avatarUrl} />}
        <AvatarFallback className="text-xs">
          {(member.firstName?.[0] || member.username[0]).toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium truncate">{name}</p>
        <p className="text-[11px] text-muted-foreground">@{member.username}</p>
      </div>
      <Button size="sm" variant="secondary" onClick={onStart}>
        Message
      </Button>
    </div>
  );
}

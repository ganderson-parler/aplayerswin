import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2, Search, Users } from "lucide-react";
import { apiFetch, apiFetchList, getConvDisplayName, getConvAvatarUrl, getInitials, type Conversation, type ShareRef } from "./types";
import { useToast } from "@/hooks/use-toast";

interface ShareToChatDialogProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** When sharing arbitrary content into a chat. */
  shareRef?: ShareRef;
  /** Optional caption */
  defaultMessage?: string;
  /** When forwarding an existing message */
  forwardMessageId?: string;
  userId?: number;
  title?: string;
}

export function ShareToChatDialog({
  open,
  onOpenChange,
  shareRef,
  defaultMessage,
  forwardMessageId,
  userId,
  title = "Share to chat",
}: ShareToChatDialogProps) {
  const { toast } = useToast();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState(defaultMessage || "");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelected(new Set());
    setSearch("");
    setMessage(defaultMessage || "");
    (async () => {
      setLoading(true);
      try {
        const items = await apiFetchList<Conversation>("/messaging/conversations");
        setConversations(items.filter((c) => !c.isArchived));
      } catch {
        setConversations([]);
      } finally {
        setLoading(false);
      }
    })();
  }, [open, defaultMessage]);

  const filtered = conversations.filter((c) => {
    if (!search.trim()) return true;
    return getConvDisplayName(c, userId).toLowerCase().includes(search.toLowerCase());
  });

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSend = async () => {
    if (selected.size === 0) return;
    setSending(true);
    try {
      const ids = Array.from(selected);
      if (forwardMessageId) {
        await apiFetch(`/messaging/messages/${forwardMessageId}/forward`, {
          method: "POST",
          body: JSON.stringify({ conversationIds: ids }),
        });
      } else if (shareRef) {
        for (const cid of ids) {
          await apiFetch(`/messaging/conversations/${cid}/messages`, {
            method: "POST",
            body: JSON.stringify({
              type: "share",
              shareRef,
              content: message.trim() || undefined,
            }),
          });
        }
      }
      toast({ description: `Sent to ${selected.size} conversation${selected.size === 1 ? "" : "s"}` });
      onOpenChange(false);
    } catch {
      toast({ variant: "destructive", description: "Failed to send" });
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search conversations…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>

          <div className="max-h-[300px] overflow-y-auto space-y-1 -mx-1 px-1">
            {loading ? (
              <div className="flex justify-center py-6"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>
            ) : filtered.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-6">No conversations</p>
            ) : (
              filtered.map((c) => {
                const name = getConvDisplayName(c, userId);
                const avatar = getConvAvatarUrl(c, userId);
                const isSelected = selected.has(c.id);
                return (
                  <label
                    key={c.id}
                    className={`flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer ${isSelected ? "bg-primary/10" : "hover:bg-muted/60"}`}
                  >
                    <Checkbox checked={isSelected} onCheckedChange={() => toggle(c.id)} />
                    <Avatar className="w-7 h-7">
                      {avatar && <AvatarImage src={avatar} />}
                      <AvatarFallback className="text-[10px]">
                        {c.type === "group" ? <Users className="w-3 h-3" /> : getInitials(name)}
                      </AvatarFallback>
                    </Avatar>
                    <span className="text-sm truncate">{name}</span>
                  </label>
                );
              })
            )}
          </div>

          {!forwardMessageId && (
            <Input
              placeholder="Add a note (optional)"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleSend} disabled={selected.size === 0 || sending}>
            {sending ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : null}
            Send to {selected.size || ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { useState, useEffect, useCallback } from "react";
import { Pin, ChevronDown, ChevronUp, X } from "lucide-react";
import { apiFetch, apiFetchList, type PinnedMessage } from "./types";
import { useToast } from "@/hooks/use-toast";

interface PinnedRailProps {
  conversationId: string;
  refreshKey: number;
  onJumpTo: (messageId: string) => void;
}

export function PinnedRail({ conversationId, refreshKey, onJumpTo }: PinnedRailProps) {
  const [pinned, setPinned] = useState<PinnedMessage[]>([]);
  const [expanded, setExpanded] = useState(false);
  const { toast } = useToast();

  const load = useCallback(async () => {
    try {
      const items = await apiFetchList<PinnedMessage>(`/messaging/conversations/${conversationId}/pinned`);
      setPinned(items);
    } catch {
      setPinned([]);
    }
  }, [conversationId]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  if (pinned.length === 0) return null;

  const visible = expanded ? pinned : pinned.slice(0, 1);
  const previewLabel = (m: PinnedMessage) => {
    if (m.type === "voice") return "Voice message";
    if (m.type === "image") return "Photo";
    if (m.type === "video") return "Video";
    if (m.type === "file") return "File attachment";
    if (m.type === "share") return "Shared content";
    return m.content || "Message";
  };

  const unpin = async (id: string) => {
    try {
      await apiFetch(`/messaging/messages/${id}/pin`, { method: "DELETE" });
      setPinned((prev) => prev.filter((p) => p.id !== id));
    } catch {
      toast({ variant: "destructive", description: "Could not unpin" });
    }
  };

  return (
    <div className="border-b border-border/50 bg-card/40" data-testid="pinned-rail">
      <div className="px-4 py-2 space-y-1.5">
        {visible.map((m) => (
          <div key={m.id} className="flex items-center gap-2 group">
            <Pin className="w-3.5 h-3.5 text-primary shrink-0" />
            <button
              onClick={() => onJumpTo(m.id)}
              className="flex-1 min-w-0 text-left text-xs hover:text-primary transition-colors"
            >
              <span className="font-semibold text-foreground/80">{m.senderFirstName || m.senderUsername}: </span>
              <span className="text-muted-foreground truncate">{previewLabel(m)}</span>
            </button>
            <button
              onClick={() => unpin(m.id)}
              className="opacity-0 group-hover:opacity-100 transition-opacity p-0.5 rounded hover:bg-muted"
              aria-label="Unpin"
            >
              <X className="w-3 h-3 text-muted-foreground" />
            </button>
          </div>
        ))}
        {pinned.length > 1 && (
          <button
            onClick={() => setExpanded((v) => !v)}
            className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
          >
            {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            {expanded ? "Hide" : `+${pinned.length - 1} more pinned`}
          </button>
        )}
      </div>
    </div>
  );
}

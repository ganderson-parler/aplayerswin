import { useEffect, useState, useRef } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { getInitials, getDisplayName, type Participant } from "./types";

export interface MentionMatch {
  /** Index in text where '@' appears */
  start: number;
  /** Index after the search term */
  end: number;
  /** Search term (without @) */
  query: string;
}

export function findActiveMention(text: string, caret: number): MentionMatch | null {
  const slice = text.slice(0, caret);
  const at = slice.lastIndexOf("@");
  if (at < 0) return null;
  // '@' must be at start or preceded by whitespace
  if (at > 0 && !/\s/.test(slice[at - 1])) return null;
  const after = slice.slice(at + 1);
  if (/\s/.test(after)) return null;
  if (after.length > 30) return null;
  return { start: at, end: caret, query: after };
}

interface MentionAutocompleteProps {
  participants: Participant[];
  match: MentionMatch | null;
  selfUserId?: number;
  onSelect: (p: Participant) => void;
}

export function MentionAutocomplete({ participants, match, selfUserId, onSelect }: MentionAutocompleteProps) {
  const [highlight, setHighlight] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  const candidates = match
    ? participants
        .filter((p) => p.userId !== selfUserId)
        .filter((p) => {
          if (!match.query) return true;
          const q = match.query.toLowerCase();
          return (
            (p.username || "").toLowerCase().includes(q) ||
            (p.firstName || "").toLowerCase().includes(q) ||
            (p.lastName || "").toLowerCase().includes(q)
          );
        })
        .slice(0, 6)
    : [];

  useEffect(() => {
    setHighlight(0);
  }, [match?.query]);

  useEffect(() => {
    if (!match) return;
    const handler = (e: KeyboardEvent) => {
      if (candidates.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlight((h) => (h + 1) % candidates.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlight((h) => (h - 1 + candidates.length) % candidates.length);
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        onSelect(candidates[highlight]);
      } else if (e.key === "Escape") {
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [candidates, highlight, match, onSelect]);

  if (!match || candidates.length === 0) return null;

  return (
    <div
      ref={containerRef}
      className="absolute bottom-full left-0 right-0 mb-2 mx-3 z-30 bg-popover border border-border rounded-lg shadow-lg overflow-hidden max-h-[260px] overflow-y-auto"
      data-testid="mention-autocomplete"
    >
      {candidates.map((p, i) => {
        const name = getDisplayName(p);
        return (
          <button
            key={p.userId}
            onMouseEnter={() => setHighlight(i)}
            onClick={() => onSelect(p)}
            className={`flex items-center gap-2 w-full px-3 py-2 text-left ${i === highlight ? "bg-muted" : "hover:bg-muted/60"}`}
          >
            <Avatar className="w-6 h-6">
              {p.avatarUrl && <AvatarImage src={p.avatarUrl} />}
              <AvatarFallback className="text-[9px]">{getInitials(name)}</AvatarFallback>
            </Avatar>
            <span className="text-sm font-medium truncate">{name}</span>
            <span className="text-xs text-muted-foreground truncate">@{p.username}</span>
          </button>
        );
      })}
    </div>
  );
}

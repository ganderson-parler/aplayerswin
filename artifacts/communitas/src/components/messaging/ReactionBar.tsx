import { COMMON_EMOJIS } from "./types";

interface ReactionBarProps {
  onReact: (emoji: string) => void;
  visible: boolean;
  isMe: boolean;
}

export function ReactionBar({ onReact, visible, isMe }: ReactionBarProps) {
  if (!visible) return null;

  return (
    <div
      className={`absolute -top-10 ${isMe ? "right-0" : "left-0"} z-10 flex items-center gap-0.5 bg-popover border border-border/60 rounded-full px-1.5 py-1 shadow-lg animate-in fade-in zoom-in-90 duration-150`}
    >
      {COMMON_EMOJIS.map((emoji) => (
        <button
          key={emoji}
          onClick={(e) => {
            e.stopPropagation();
            onReact(emoji);
          }}
          className="w-7 h-7 flex items-center justify-center rounded-full hover:bg-muted text-base transition-transform hover:scale-125"
        >
          {emoji}
        </button>
      ))}
    </div>
  );
}

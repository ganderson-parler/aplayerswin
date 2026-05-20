import { lazy, Suspense } from "react";
import data from "@emoji-mart/data";

const Picker = lazy(() => import("@emoji-mart/react").then((m) => ({ default: m.default })));

interface EmojiPickerProps {
  onSelect: (emoji: string) => void;
  theme?: "light" | "dark" | "auto";
}

export function EmojiPicker({ onSelect, theme = "auto" }: EmojiPickerProps) {
  return (
    <Suspense fallback={<div className="w-[320px] h-[360px] flex items-center justify-center text-xs text-muted-foreground">Loading…</div>}>
      <Picker
        data={data}
        theme={theme}
        previewPosition="none"
        skinTonePosition="none"
        navPosition="bottom"
        perLine={8}
        emojiSize={20}
        onEmojiSelect={(e: { native?: string }) => {
          if (e?.native) onSelect(e.native);
        }}
      />
    </Suspense>
  );
}

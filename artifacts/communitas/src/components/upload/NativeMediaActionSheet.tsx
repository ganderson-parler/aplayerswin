import { Camera, ImageIcon, Video, X } from "lucide-react";
import { Button } from "@/components/ui/button";

export type MediaAction = "take-photo" | "choose-photo" | "record-video" | "choose-video";

interface NativeMediaActionSheetProps {
  open: boolean;
  onSelect: (action: MediaAction) => void;
  onClose: () => void;
  showVideo?: boolean;
  showPhoto?: boolean;
}

const actions: { key: MediaAction; label: string; icon: typeof Camera; category: "photo" | "video" }[] = [
  { key: "take-photo", label: "Take Photo", icon: Camera, category: "photo" },
  { key: "choose-photo", label: "Choose from Library", icon: ImageIcon, category: "photo" },
  { key: "record-video", label: "Take Video", icon: Video, category: "video" },
  { key: "choose-video", label: "Choose Video", icon: Video, category: "video" },
];

export function NativeMediaActionSheet({
  open,
  onSelect,
  onClose,
  showVideo = true,
  showPhoto = true,
}: NativeMediaActionSheetProps) {
  if (!open) return null;

  const visibleActions = actions.filter((a) => {
    if (a.category === "photo" && !showPhoto) return false;
    if (a.category === "video" && !showVideo) return false;
    return true;
  });

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center" onClick={onClose}>
      <div className="absolute inset-0 bg-black/50" />
      <div
        className="relative w-full max-w-md bg-card rounded-t-2xl border-t border-border p-4 pb-8 animate-in slide-in-from-bottom duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-medium text-foreground">Add Media</h3>
          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>
        <div className="space-y-1">
          {visibleActions.map((action) => {
            const Icon = action.icon;
            return (
              <button
                key={action.key}
                type="button"
                className="w-full flex items-center gap-3 px-4 py-3 rounded-lg text-left text-sm text-foreground hover:bg-muted active:bg-muted/80 transition-colors"
                onClick={() => {
                  onSelect(action.key);
                  onClose();
                }}
              >
                <Icon className="w-5 h-5 text-muted-foreground" />
                {action.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="w-full mt-3 px-4 py-3 rounded-lg text-sm text-muted-foreground text-center hover:bg-muted transition-colors"
          onClick={onClose}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

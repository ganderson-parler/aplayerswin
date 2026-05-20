import { useLocation } from "wouter";
import { FileText, Image as ImageIcon, Megaphone, Radio, User, BookOpen, PlayCircle } from "lucide-react";
import type { ShareRef } from "./types";

interface ShareCardProps {
  share: ShareRef;
}

function getIcon(kind?: string) {
  switch (kind) {
    case "feed_post":
      return Megaphone;
    case "past_stream":
      return Radio;
    case "member_profile":
      return User;
    case "course":
      return BookOpen;
    case "lesson":
      return PlayCircle;
    default:
      return ImageIcon;
  }
}

function getRoute(share: ShareRef): string | null {
  if (!share.kind || share.id == null) return null;
  switch (share.kind) {
    case "feed_post":
      return `/app?post=${share.id}`;
    case "past_stream":
      return `/app/past-streams?id=${share.id}`;
    case "member_profile":
      return `/app/members/${share.id}`;
    case "course":
      return `/app/courses?id=${share.id}`;
    case "lesson":
      return `/app/courses?lesson=${share.id}`;
    default:
      return null;
  }
}

export function ShareCard({ share }: ShareCardProps) {
  const [, setLocation] = useLocation();
  const Icon = getIcon(share.kind);
  const snap = (share.snapshot || {}) as { title?: string; subtitle?: string; description?: string; thumbnail?: string };
  const title = snap.title || labelForKind(share.kind);
  const subtitle = snap.subtitle || snap.description || "";
  const route = getRoute(share);

  return (
    <button
      type="button"
      onClick={() => route && setLocation(route)}
      className="flex gap-2 max-w-[280px] text-left p-2 rounded-lg bg-background/40 border border-border/40 hover:bg-background/70 transition-colors"
    >
      {snap.thumbnail ? (
        <img src={snap.thumbnail} alt="" className="w-12 h-12 rounded-md object-cover shrink-0" />
      ) : (
        <div className="w-12 h-12 rounded-md bg-primary/10 flex items-center justify-center shrink-0">
          <Icon className="w-5 h-5 text-primary" />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-[10px] uppercase tracking-wide text-muted-foreground/70 font-semibold">
          {labelForKind(share.kind)}
        </p>
        <p className="text-sm font-medium leading-tight truncate">{title}</p>
        {subtitle && <p className="text-xs text-muted-foreground line-clamp-2 mt-0.5">{subtitle}</p>}
      </div>
    </button>
  );
}

function labelForKind(kind?: string): string {
  switch (kind) {
    case "feed_post": return "Post";
    case "past_stream": return "Past stream";
    case "member_profile": return "Member";
    case "course": return "Course";
    case "lesson": return "Lesson";
    default: return "Shared";
  }
}

export function FileCard({ name, size, url }: { name: string; size?: number; url: string }) {
  const ext = (name.split(".").pop() || "FILE").toUpperCase().slice(0, 4);
  const sizeLabel = typeof size === "number" ? `${(size / (1024 * 1024)).toFixed(1)} MB` : "";
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="flex items-center gap-2 max-w-[280px] p-2 rounded-lg bg-background/40 border border-border/40 hover:bg-background/70 transition-colors"
    >
      <div className="w-10 h-10 rounded-md bg-primary/10 text-primary flex items-center justify-center text-[10px] font-bold shrink-0">
        {ext}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium truncate">{name}</p>
        {sizeLabel && <p className="text-xs text-muted-foreground">{sizeLabel}</p>}
      </div>
      <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
    </a>
  );
}

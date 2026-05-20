import { useState, useEffect } from "react";
import { ExternalLink } from "lucide-react";
import { apiFetch } from "./types";

interface LinkPreviewData {
  url: string;
  title: string | null;
  description: string | null;
  image: string | null;
}

const previewCache = new Map<string, LinkPreviewData | null>();

interface LinkPreviewProps {
  url: string;
}

export function LinkPreview({ url }: LinkPreviewProps) {
  const [data, setData] = useState<LinkPreviewData | null>(previewCache.get(url) ?? null);
  const [loaded, setLoaded] = useState(previewCache.has(url));

  useEffect(() => {
    if (previewCache.has(url)) {
      setData(previewCache.get(url) ?? null);
      setLoaded(true);
      return;
    }

    let cancelled = false;
    apiFetch(`/messaging/link-preview?url=${encodeURIComponent(url)}`)
      .then((res) => {
        if (cancelled) return;
        const preview = res.data || null;
        previewCache.set(url, preview);
        setData(preview);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        previewCache.set(url, null);
        setLoaded(true);
      });

    return () => { cancelled = true; };
  }, [url]);

  if (!loaded || !data || (!data.title && !data.description)) return null;

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-2 block rounded-lg border border-border/60 overflow-hidden bg-muted/30 hover:bg-muted/50 transition-colors max-w-sm"
    >
      {data.image && (
        <div className="w-full h-32 overflow-hidden">
          <img
            src={data.image}
            alt={data.title || ""}
            className="w-full h-full object-cover"
            onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
          />
        </div>
      )}
      <div className="p-3 space-y-1">
        {data.title && (
          <p className="text-xs font-semibold text-foreground line-clamp-2 leading-snug">{data.title}</p>
        )}
        {data.description && (
          <p className="text-[11px] text-muted-foreground line-clamp-2 leading-relaxed">{data.description}</p>
        )}
        <div className="flex items-center gap-1 text-[10px] text-muted-foreground/70">
          <ExternalLink className="w-3 h-3" />
          <span className="truncate">{new URL(url).hostname}</span>
        </div>
      </div>
    </a>
  );
}

const URL_REGEX = /https?:\/\/[^\s<>"{}|\\^`[\]]+/g;

export function extractUrls(text: string): string[] {
  return text.match(URL_REGEX) || [];
}

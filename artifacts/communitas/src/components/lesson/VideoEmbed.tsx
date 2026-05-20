import { useState } from "react";
import { Loader2 } from "lucide-react";

interface VideoEmbedProps {
  src: string;
  provider?: string;
  className?: string;
}

const providerLabels: Record<string, string> = {
  youtube: "YouTube",
  vimeo: "Vimeo",
  wistia: "Wistia",
};

export function VideoEmbed({ src, provider, className }: VideoEmbedProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const label = provider ? providerLabels[provider] : undefined;

  return (
    <div className={`relative rounded-lg overflow-hidden bg-muted ${className || ""}`}>
      {loading && !error && (
        <div className="absolute inset-0 z-10 flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-muted-foreground animate-spin" />
        </div>
      )}

      {error ? (
        <div className="flex flex-col items-center justify-center p-8 text-muted-foreground text-sm gap-2">
          <span>Could not load {label || "video"} embed.</span>
          <a href={src} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline text-xs">
            Open in new tab
          </a>
        </div>
      ) : (
        <iframe
          src={src}
          className="w-full aspect-video border-0"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          onLoad={() => setLoading(false)}
          onError={() => { setLoading(false); setError(true); }}
          title={label ? `${label} video` : "Embedded video"}
        />
      )}
    </div>
  );
}

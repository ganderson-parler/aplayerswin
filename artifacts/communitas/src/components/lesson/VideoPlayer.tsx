import { useState, useRef } from "react";
import { Play, Loader2, Maximize } from "lucide-react";
import { isNativePlatform, playNativeVideo } from "@/lib/capacitor";

interface VideoPlayerProps {
  src: string;
  poster?: string;
  className?: string;
}

export function VideoPlayer({ src, poster, className }: VideoPlayerProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [started, setStarted] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  const handlePlay = async () => {
    if (isNativePlatform) {
      const played = await playNativeVideo(src);
      if (played) return;
    }
    setStarted(true);
    videoRef.current?.play();
  };

  const handleNativeFullscreen = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (video && !video.paused) {
      video.pause();
    }
    const played = await playNativeVideo(src);
    if (!played && video) {
      video.play();
    }
  };

  const handleVideoClick = async () => {
    if (!isNativePlatform) return;
    const video = videoRef.current;
    if (video && !video.paused) {
      video.pause();
    }
    const played = await playNativeVideo(src);
    if (!played && video) {
      video.play();
    }
  };

  return (
    <div className={`relative rounded-lg overflow-hidden bg-black ${className || ""}`}>
      {!started && (poster || isNativePlatform) && (
        <button
          onClick={handlePlay}
          aria-label="Play video"
          data-testid="lesson-video-play"
          className="absolute inset-0 z-10 flex items-center justify-center bg-black/30 hover:bg-black/40 transition-colors cursor-pointer group"
        >
          <div className="w-16 h-16 rounded-full bg-white/90 group-hover:bg-white flex items-center justify-center shadow-lg transition-all group-hover:scale-110">
            <Play className="w-7 h-7 text-foreground ml-1" />
          </div>
        </button>
      )}

      {loading && (started || (!poster && !isNativePlatform)) && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/50">
          <Loader2 className="w-8 h-8 text-white animate-spin" />
        </div>
      )}

      {error && (
        <div className="flex items-center justify-center p-8 text-muted-foreground text-sm">
          Video could not be loaded.
        </div>
      )}

      <video
        ref={videoRef}
        src={src}
        poster={poster}
        controls={!isNativePlatform}
        playsInline
        preload="metadata"
        className="w-full max-h-[480px] object-contain"
        onLoadedData={() => setLoading(false)}
        onError={() => { setLoading(false); setError(true); }}
        onClick={handleVideoClick}
        style={{ display: error ? "none" : "block" }}
      />

      {isNativePlatform && !error && (
        <button
          onClick={handleNativeFullscreen}
          className="absolute top-2 right-2 z-20 w-8 h-8 bg-black/50 rounded-full flex items-center justify-center backdrop-blur-sm"
        >
          <Maximize className="w-4 h-4 text-white" />
        </button>
      )}
    </div>
  );
}

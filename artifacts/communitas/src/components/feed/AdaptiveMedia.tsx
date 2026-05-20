import { useState, useRef, useEffect, useCallback } from "react";
import { Play, Pause, Maximize, Download, SkipForward, RefreshCw } from "lucide-react";
import { ImageLightbox } from "@/components/shared/ImageLightbox";
import { isNativePlatform, playNativeVideo } from "@/lib/capacitor";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";

let currentlyPlayingVideo: HTMLVideoElement | null = null;

function extractDominantColors(
  source: HTMLImageElement | HTMLVideoElement,
  width: number,
  height: number
): [string, string] {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return ["#1a1a2e", "#16213e"];
    ctx.drawImage(source, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    let r1 = 0, g1 = 0, b1 = 0, c1 = 0;
    let r2 = 0, g2 = 0, b2 = 0, c2 = 0;
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const idx = (y * 16 + x) * 4;
        if (x < 4 || x > 11) {
          r1 += data[idx]; g1 += data[idx + 1]; b1 += data[idx + 2]; c1++;
        } else {
          r2 += data[idx]; g2 += data[idx + 1]; b2 += data[idx + 2]; c2++;
        }
      }
    }
    const clr1 = `rgb(${Math.round(r1 / c1)}, ${Math.round(g1 / c1)}, ${Math.round(b1 / c1)})`;
    const clr2 = `rgb(${Math.round(r2 / c2)}, ${Math.round(g2 / c2)}, ${Math.round(b2 / c2)})`;
    return [clr1, clr2];
  } catch {
    return ["#1a1a2e", "#16213e"];
  }
}

function formatTime(seconds: number): string {
  if (!isFinite(seconds) || isNaN(seconds)) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

interface AdaptiveMediaProps {
  url: string;
  isVideo: boolean;
  storedAspectRatio?: number;
  isAuthor: boolean;
}

export function AdaptiveMedia({
  url,
  isVideo,
  storedAspectRatio,
  isAuthor,
}: AdaptiveMediaProps) {
  const [aspectRatio, setAspectRatio] = useState<number | null>(
    storedAspectRatio ?? null
  );
  const [gradientColors, setGradientColors] = useState<[string, string] | null>(
    null
  );
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 768);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  const orientation = aspectRatio
    ? aspectRatio < 0.9
      ? "portrait"
      : aspectRatio > 1.2
        ? "landscape"
        : "square"
    : null;

  const clampedRatio = (() => {
    if (!aspectRatio) return 16 / 9;
    if (isMobile) {
      if (aspectRatio > 16 / 9) return 16 / 9;
      if (aspectRatio < 4 / 5) return 4 / 5;
      return aspectRatio;
    }
    return aspectRatio;
  })();

  const isVerticalDesktop = !isMobile && orientation === "portrait";

  const [imageFailed, setImageFailed] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const queryClient = useQueryClient();

  const handleRatioDetected = useCallback((w: number, h: number) => {
    setAspectRatio(w / h);
  }, []);

  const handleColorExtraction = useCallback((source: HTMLImageElement | HTMLVideoElement, w: number, h: number) => {
    const ratio = w / h;
    if (ratio < 0.9 && !isMobile) {
      const colors = extractDominantColors(source, w, h);
      setGradientColors(colors);
    }
  }, [isMobile]);

  const handleRetry = useCallback(async () => {
    setIsRetrying(true);
    await queryClient.invalidateQueries({ queryKey: ["/api/feed"], exact: false });
    setImageFailed(false);
    setRetryKey((k) => k + 1);
    setIsRetrying(false);
  }, [queryClient]);

  if (isVideo) {
    return (
      <VideoPlayer
        url={url}
        aspectRatio={aspectRatio}
        clampedRatio={clampedRatio}
        isVerticalDesktop={isVerticalDesktop}
        gradientColors={gradientColors}
        isAuthor={isAuthor}
        onMetadataLoaded={handleRatioDetected}
        onFrameReady={(w, h, el) => handleColorExtraction(el, w, h)}
      />
    );
  }

  if (imageFailed) {
    return (
      <div
        className="w-full flex flex-col items-center justify-center gap-2 bg-muted/30 rounded-lg text-muted-foreground text-sm"
        style={{ aspectRatio: clampedRatio }}
      >
        <button
          onClick={handleRetry}
          disabled={isRetrying}
          className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-muted hover:bg-muted/70 transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-sm font-medium"
        >
          <RefreshCw className={`w-4 h-4 ${isRetrying ? "animate-spin" : ""}`} />
          {isRetrying ? "Retrying…" : "Tap to retry"}
        </button>
      </div>
    );
  }

  return (
    <AdaptiveImage
      key={retryKey}
      url={url}
      clampedRatio={clampedRatio}
      isVerticalDesktop={isVerticalDesktop}
      gradientColors={gradientColors}
      onImageLoaded={(w, h, el) => {
        handleRatioDetected(w, h);
        handleColorExtraction(el, w, h);
      }}
      onError={() => setImageFailed(true)}
    />
  );
}

function AdaptiveImage({
  url,
  clampedRatio,
  isVerticalDesktop,
  gradientColors,
  onImageLoaded,
  onError,
}: {
  url: string;
  clampedRatio: number;
  isVerticalDesktop: boolean;
  gradientColors: [string, string] | null;
  onImageLoaded: (w: number, h: number, el: HTMLImageElement) => void;
  onError: () => void;
}) {
  const imgRef = useRef<HTMLImageElement>(null);

  const handleLoad = () => {
    const img = imgRef.current;
    if (img && img.naturalWidth && img.naturalHeight) {
      onImageLoaded(img.naturalWidth, img.naturalHeight, img);
    }
  };

  const effectiveGradient = gradientColors || ["#1a1a2e", "#16213e"];
  const isPortrait = clampedRatio < 0.9;

  if (isVerticalDesktop) {
    return (
      <ImageLightbox src={url} alt="Attachment">
        <div
          className="rounded-lg overflow-hidden border border-border relative w-full"
          style={{
            aspectRatio: `${clampedRatio}`,
            maxHeight: "70vh",
            background: `linear-gradient(135deg, ${effectiveGradient[0]}, ${effectiveGradient[1]})`,
          }}
        >
          <div
            className="absolute inset-0"
            style={{
              background: "rgba(0,0,0,0.3)",
              backdropFilter: "blur(20px)",
            }}
          />
          <img
            ref={imgRef}
            src={url}
            alt="Attachment"
            crossOrigin="anonymous"
            onLoad={handleLoad}
            onError={onError}
            className="absolute inset-0 m-auto max-w-[60%] max-h-full object-contain z-10"
          />
        </div>
      </ImageLightbox>
    );
  }

  return (
    <ImageLightbox src={url} alt="Attachment">
      <div
        className="rounded-lg overflow-hidden border border-border bg-muted relative w-full"
        style={{
          aspectRatio: `${clampedRatio}`,
          maxHeight: "70vh",
        }}
      >
        <img
          ref={imgRef}
          src={url}
          alt="Attachment"
          crossOrigin="anonymous"
          onLoad={handleLoad}
          onError={onError}
          className={`absolute inset-0 w-full h-full ${isPortrait ? "object-contain" : "object-cover"}`}
        />
      </div>
    </ImageLightbox>
  );
}

function VideoPlayer({
  url,
  aspectRatio,
  clampedRatio,
  isVerticalDesktop,
  gradientColors,
  isAuthor,
  onMetadataLoaded,
  onFrameReady,
}: {
  url: string;
  aspectRatio: number | null;
  clampedRatio: number;
  isVerticalDesktop: boolean;
  gradientColors: [string, string] | null;
  isAuthor: boolean;
  onMetadataLoaded: (w: number, h: number) => void;
  onFrameReady?: (w: number, h: number, el: HTMLVideoElement) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isMetadataLoaded, setIsMetadataLoaded] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [showControls, setShowControls] = useState(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [videoFailed, setVideoFailed] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const [videoKey, setVideoKey] = useState(0);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  useEffect(() => {
    setIsMetadataLoaded(false);
  }, [videoKey]);

  useEffect(() => {
    const video = videoRef.current;
    const container = containerRef.current;
    if (!video || !container) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.intersectionRatio < 0.5 && !video.paused) {
          video.pause();
          setIsPlaying(false);
        }
      },
      { threshold: [0, 0.5] }
    );
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (video) {
      setDuration(video.duration);
      if (video.videoWidth && video.videoHeight) {
        onMetadataLoaded(video.videoWidth, video.videoHeight);
      }
    }
    setIsMetadataLoaded(true);
  };

  const handleLoadedData = () => {
    const video = videoRef.current;
    if (video && video.videoWidth && video.videoHeight && onFrameReady) {
      onFrameReady(video.videoWidth, video.videoHeight, video);
    }
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (video) setCurrentTime(video.currentTime);
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      if (currentlyPlayingVideo && currentlyPlayingVideo !== video) {
        currentlyPlayingVideo.pause();
      }
      video.play();
      currentlyPlayingVideo = video;
      setIsPlaying(true);
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  const handleSkipForward = (e: React.MouseEvent) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (video) video.currentTime = Math.min(video.duration, video.currentTime + 10);
  };

  const handleScrub = (e: React.MouseEvent) => {
    e.stopPropagation();
    const video = videoRef.current;
    const bar = progressRef.current;
    if (!video || !bar) return;
    const rect = bar.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    video.currentTime = pct * video.duration;
  };

  const handleFullscreen = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isNativePlatform) {
      const video = videoRef.current;
      if (video && !video.paused) {
        video.pause();
        setIsPlaying(false);
      }
      try {
        const played = await playNativeVideo(url);
        if (!played) {
          toast({
            title: "Video unavailable",
            description: "Unable to play this video. Please try again later.",
            variant: "destructive",
          });
        }
      } catch {
        toast({
          title: "Video unavailable",
          description: "Unable to play this video. Please try again later.",
          variant: "destructive",
        });
      }
      return;
    }
    const container = containerRef.current;
    if (!container) return;
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      container.requestFullscreen();
    }
  };

  const handleDownload = (e: React.MouseEvent) => {
    e.stopPropagation();
    const a = document.createElement("a");
    a.href = url;
    a.download = "";
    a.click();
  };

  const handleMouseMove = () => {
    setShowControls(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    if (isPlaying) {
      hideTimerRef.current = setTimeout(() => setShowControls(false), 3000);
    }
  };

  const handleTouch = () => {
    setShowControls(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    if (isPlaying) {
      hideTimerRef.current = setTimeout(() => setShowControls(false), 3000);
    }
  };

  const handleEnded = () => {
    setIsPlaying(false);
    setIsBuffering(false);
    setShowControls(true);
  };

  const handlePlay = () => {
    setIsPlaying(true);
  };

  const handlePause = () => {
    setIsPlaying(false);
    setIsBuffering(false);
    setShowControls(true);
  };

  const handleWaiting = () => {
    setIsBuffering(true);
  };

  const handleCanPlay = () => {
    setIsBuffering(false);
  };

  const handleVideoError = useCallback(async () => {
    let is403 = false;
    try {
      const res = await fetch(url, { method: "HEAD" });
      if (res.status === 403) is403 = true;
    } catch {
    }
    if (is403) {
      await queryClient.invalidateQueries({ queryKey: ["/api/feed"], exact: false });
    }
    setVideoFailed(true);
  }, [url, queryClient]);

  const handleVideoRetry = useCallback(async () => {
    setIsRetrying(true);
    await queryClient.invalidateQueries({ queryKey: ["/api/feed"], exact: false });
    setVideoFailed(false);
    setVideoKey((k) => k + 1);
    setIsRetrying(false);
  }, [queryClient]);

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;

  if (videoFailed) {
    return (
      <div
        className="w-full flex flex-col items-center justify-center gap-2 bg-muted/30 rounded-lg text-muted-foreground text-sm"
        style={{ aspectRatio: clampedRatio }}
      >
        <button
          onClick={handleVideoRetry}
          disabled={isRetrying}
          className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-muted hover:bg-muted/70 transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-sm font-medium"
        >
          <RefreshCw className={`w-4 h-4 ${isRetrying ? "animate-spin" : ""}`} />
          {isRetrying ? "Retrying…" : "Tap to retry"}
        </button>
      </div>
    );
  }

  const videoElement = (
    <video
      key={videoKey}
      ref={videoRef}
      src={url}
      playsInline
      preload="metadata"
      crossOrigin="anonymous"
      onLoadedMetadata={handleLoadedMetadata}
      onLoadedData={handleLoadedData}
      onTimeUpdate={handleTimeUpdate}
      onEnded={handleEnded}
      onPlay={handlePlay}
      onPause={handlePause}
      onWaiting={handleWaiting}
      onStalled={handleWaiting}
      onPlaying={handleCanPlay}
      onCanPlay={handleCanPlay}
      onError={handleVideoError}
      onContextMenu={(e) => e.preventDefault()}
      className={
        isVerticalDesktop && gradientColors
          ? "absolute inset-0 m-auto max-w-[60%] max-h-full object-contain z-10"
          : "absolute inset-0 w-full h-full object-contain bg-black"
      }
    />
  );

  const controlBar = (
    <div
      className={`absolute bottom-0 left-0 right-0 z-20 transition-opacity duration-300 ${
        showControls ? "opacity-100" : "opacity-0 pointer-events-none"
      }`}
      style={{
        background: "linear-gradient(transparent, rgba(0,0,0,0.8))",
      }}
    >
      <div className="px-3 pb-2 pt-6">
        <div
          ref={progressRef}
          className="w-full h-1.5 bg-white/30 rounded-full cursor-pointer mb-2 group"
          onClick={handleScrub}
        >
          <div
            className="h-full bg-white rounded-full relative"
            style={{ width: `${progress}%` }}
          >
            <div className="absolute right-0 top-1/2 -translate-y-1/2 w-3 h-3 bg-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity" />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={(e) => { e.stopPropagation(); togglePlay(); }}
            className="text-white hover:text-white/80 transition-colors"
          >
            {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
          </button>
          <button
            onClick={handleSkipForward}
            className="text-white hover:text-white/80 transition-colors"
            title="Skip 10s"
          >
            <SkipForward className="w-4 h-4" />
          </button>
          <span className="text-white text-xs font-mono ml-1">
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>
          <div className="flex-1" />
          {isAuthor && (
            <button
              onClick={handleDownload}
              className="text-white hover:text-white/80 transition-colors"
              title="Download"
            >
              <Download className="w-4 h-4" />
            </button>
          )}
          <button
            onClick={handleFullscreen}
            className="text-white hover:text-white/80 transition-colors"
            title="Fullscreen"
          >
            <Maximize className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  if (isVerticalDesktop) {
    const effectiveGradient = gradientColors || ["#1a1a2e", "#16213e"];
    return (
      <div
        ref={containerRef}
        className="rounded-lg overflow-hidden border border-border relative cursor-pointer select-none w-full"
        style={{
          aspectRatio: `${clampedRatio}`,
          maxHeight: "70vh",
          background: `linear-gradient(135deg, ${effectiveGradient[0]}, ${effectiveGradient[1]})`,
        }}
        onClick={togglePlay}
        onMouseMove={handleMouseMove}
        onTouchStart={handleTouch}
        onMouseLeave={() => {
          if (isPlaying) {
            hideTimerRef.current = setTimeout(() => setShowControls(false), 1000);
          }
        }}
      >
        <div
          className="absolute inset-0"
          style={{
            background: "rgba(0,0,0,0.3)",
            backdropFilter: "blur(20px)",
          }}
        />
        {videoElement}
        <div
          className={`absolute inset-0 z-10 pointer-events-none transition-opacity duration-500 ${
            isMetadataLoaded ? "opacity-0" : "opacity-100"
          }`}
        >
          <div className="absolute inset-0 bg-muted/90 animate-pulse" />
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="w-14 h-14 bg-muted-foreground/10 rounded-full flex items-center justify-center animate-pulse" style={{ animationDelay: "150ms" }}>
              <Play className="w-7 h-7 text-muted-foreground/20 ml-1" />
            </div>
          </div>
        </div>
        {isBuffering && (
          <div className="absolute inset-0 flex items-center justify-center z-20 pointer-events-none">
            <div className="w-14 h-14 bg-black/50 rounded-full flex items-center justify-center backdrop-blur-sm">
              <svg className="w-7 h-7 text-white animate-spin" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
            </div>
          </div>
        )}
        {!isPlaying && !isBuffering && isMetadataLoaded && (
          <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none">
            <div className="w-14 h-14 bg-black/50 rounded-full flex items-center justify-center backdrop-blur-sm">
              <Play className="w-7 h-7 text-white ml-1" />
            </div>
          </div>
        )}
        {controlBar}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="rounded-lg overflow-hidden border border-border bg-black relative cursor-pointer select-none w-full"
      style={{
        aspectRatio: `${clampedRatio}`,
        maxHeight: "70vh",
      }}
      onClick={togglePlay}
      onMouseMove={handleMouseMove}
      onTouchStart={handleTouch}
      onMouseLeave={() => {
        if (isPlaying) {
          hideTimerRef.current = setTimeout(() => setShowControls(false), 1000);
        }
      }}
    >
      {videoElement}
      <div
        className={`absolute inset-0 z-10 pointer-events-none transition-opacity duration-500 ${
          isMetadataLoaded ? "opacity-0" : "opacity-100"
        }`}
      >
        <div className="absolute inset-0 bg-muted/90 animate-pulse" />
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="w-14 h-14 bg-muted-foreground/10 rounded-full flex items-center justify-center animate-pulse" style={{ animationDelay: "150ms" }}>
            <Play className="w-7 h-7 text-muted-foreground/20 ml-1" />
          </div>
        </div>
      </div>
      {isBuffering && (
        <div className="absolute inset-0 flex items-center justify-center z-20 pointer-events-none">
          <div className="w-14 h-14 bg-black/50 rounded-full flex items-center justify-center backdrop-blur-sm">
            <svg className="w-7 h-7 text-white animate-spin" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
          </div>
        </div>
      )}
      {!isPlaying && !isBuffering && isMetadataLoaded && (
        <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none">
          <div className="w-14 h-14 bg-black/50 rounded-full flex items-center justify-center backdrop-blur-sm">
            <Play className="w-7 h-7 text-white ml-1" />
          </div>
        </div>
      )}
      {controlBar}
    </div>
  );
}

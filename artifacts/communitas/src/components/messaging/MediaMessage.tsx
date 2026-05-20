import { ImageLightbox } from "@/components/shared/ImageLightbox";
import { VideoPlayer } from "@/components/lesson/VideoPlayer";
import { VoicePlayer } from "./VoicePlayer";
import { ShareCard, FileCard } from "./ShareCard";
import type { ShareRef } from "./types";

interface MediaMessageProps {
  type: string;
  mediaUrl: string;
  content?: string | null;
  shareRef?: ShareRef | null;
  /** Sender display name — shown on the iOS lock-screen card while a
   * voice note is playing in the background. */
  senderName?: string;
}

export function MediaMessage({ type, mediaUrl, content, shareRef, senderName }: MediaMessageProps) {
  if (type === "voice") {
    return (
      <div className="space-y-1">
        <VoicePlayer
          url={mediaUrl}
          durationMs={shareRef?.voice?.durationMs}
          waveform={shareRef?.voice?.waveform}
          senderName={senderName}
        />
        {content && <p className="text-sm leading-relaxed">{content}</p>}
      </div>
    );
  }

  if (type === "file") {
    return (
      <div className="space-y-1">
        <FileCard
          name={shareRef?.file?.name || "File"}
          size={shareRef?.file?.size}
          url={mediaUrl}
        />
        {content && <p className="text-sm leading-relaxed">{content}</p>}
      </div>
    );
  }

  if (type === "share" && shareRef) {
    return (
      <div className="space-y-1">
        <ShareCard share={shareRef} />
        {content && <p className="text-sm leading-relaxed">{content}</p>}
      </div>
    );
  }

  if (type === "image" || (mediaUrl && /\.(jpg|jpeg|png|gif|webp|svg)(\?|$)/i.test(mediaUrl))) {
    return (
      <div className="space-y-1.5">
        <ImageLightbox src={mediaUrl} alt={content || "Shared image"}>
          <img
            src={mediaUrl}
            alt={content || "Shared image"}
            className="max-w-[280px] max-h-[300px] rounded-lg object-cover"
            loading="lazy"
          />
        </ImageLightbox>
        {content && <p className="text-sm leading-relaxed">{content}</p>}
      </div>
    );
  }

  if (type === "video" || (mediaUrl && /\.(mp4|webm|mov)(\?|$)/i.test(mediaUrl))) {
    return (
      <div className="space-y-1.5">
        <VideoPlayer
          src={mediaUrl}
          className="max-w-[320px] max-h-[300px]"
        />
        {content && <p className="text-sm leading-relaxed">{content}</p>}
      </div>
    );
  }

  return null;
}

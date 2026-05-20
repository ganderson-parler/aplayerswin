import { FileUploader, type UploadResult } from "./FileUploader";
import { useToast } from "@/hooks/use-toast";

interface VideoUploaderProps {
  onUploadComplete: (result: UploadResult) => void;
  onRemove?: () => void;
  existingUrl?: string;
  className?: string;
  compact?: boolean;
  maxDurationSeconds?: number;
}

function getVideoDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    const url = URL.createObjectURL(file);
    video.src = url;
    video.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(video.duration);
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read video metadata"));
    };
  });
}

export function VideoUploader({ maxDurationSeconds = 120, onUploadComplete, ...props }: VideoUploaderProps) {
  const { toast } = useToast();

  return (
    <FileUploader
      accept="video"
      maxSizeMB={500}
      existingType={props.existingUrl ? "video/mp4" : undefined}
      onUploadComplete={onUploadComplete}
      beforeUpload={async (file: File) => {
        try {
          const duration = await getVideoDuration(file);
          if (duration > maxDurationSeconds) {
            const maxMinutes = Math.floor(maxDurationSeconds / 60);
            toast({
              variant: "destructive",
              title: "Video too long",
              description: `Video must be ${maxMinutes} minutes or less. Your video is ${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, "0")} long.`,
            });
            return false;
          }
          return true;
        } catch {
          toast({
            variant: "destructive",
            title: "Could not verify video",
            description: "Unable to read video duration. Please try a different file.",
          });
          return false;
        }
      }}
      {...props}
    />
  );
}

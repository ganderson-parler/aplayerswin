import { FileUploader, type UploadResult } from "./FileUploader";

interface ImageUploaderProps {
  onUploadComplete: (result: UploadResult) => void;
  onRemove?: () => void;
  existingUrl?: string;
  className?: string;
  compact?: boolean;
}

export function ImageUploader(props: ImageUploaderProps) {
  return (
    <FileUploader
      accept="image"
      maxSizeMB={10}
      existingType={props.existingUrl ? "image/jpeg" : undefined}
      {...props}
    />
  );
}

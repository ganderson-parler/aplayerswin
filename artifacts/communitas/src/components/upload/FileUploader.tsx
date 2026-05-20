import { useState, useCallback, useRef } from "react";
import { Upload, X, FileVideo, FileImage, Loader2, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { requestUploadUrl, uploadToPresignedUrl, verifyUpload } from "@/lib/storage-api";
import { cn } from "@/lib/utils";
import { isNativePlatform, pickNativePhoto, pickNativeVideo, recordNativeVideo, PermissionDeniedError } from "@/lib/capacitor";
import { NativeMediaActionSheet, type MediaAction } from "./NativeMediaActionSheet";

export interface UploadResult {
  objectPath: string;
  url: string;
  name: string;
  size: number;
  contentType: string;
}

interface FileUploaderProps {
  accept?: "image" | "video" | "all";
  maxSizeMB?: number;
  onUploadComplete: (result: UploadResult) => void;
  onRemove?: () => void;
  existingUrl?: string;
  existingType?: string;
  className?: string;
  compact?: boolean;
  beforeUpload?: (file: File) => Promise<boolean>;
}

const ACCEPT_MAP = {
  image: "image/jpeg,image/png,image/gif,image/webp",
  video: "video/mp4,video/webm,video/quicktime",
  all: "image/jpeg,image/png,image/gif,image/webp,video/mp4,video/webm,video/quicktime",
};

type UploadState = "idle" | "uploading" | "complete" | "error";

export function FileUploader({
  accept = "all",
  maxSizeMB = 500,
  onUploadComplete,
  onRemove,
  existingUrl,
  existingType,
  className,
  compact = false,
  beforeUpload,
}: FileUploaderProps) {
  const [state, setState] = useState<UploadState>(existingUrl ? "complete" : "idle");
  const [progress, setProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");
  const [preview, setPreview] = useState<string | null>(existingUrl || null);
  const [fileName, setFileName] = useState("");
  const [fileType, setFileType] = useState(existingType || "");
  const [showMediaSheet, setShowMediaSheet] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFile = useCallback(async (file: File) => {
    const maxBytes = maxSizeMB * 1024 * 1024;
    if (file.size > maxBytes) {
      setErrorMsg(`File exceeds ${maxSizeMB}MB limit`);
      setState("error");
      return;
    }

    if (beforeUpload) {
      const ok = await beforeUpload(file);
      if (!ok) return;
    }

    setState("uploading");
    setProgress(10);
    setFileName(file.name);
    setFileType(file.type);
    setErrorMsg("");

    if (file.type.startsWith("image/")) {
      setPreview(URL.createObjectURL(file));
    } else {
      setPreview(null);
    }

    try {
      setProgress(20);
      const uploadData = await requestUploadUrl(file);
      setProgress(40);
      await uploadToPresignedUrl(file, uploadData.uploadURL);
      setProgress(80);
      await verifyUpload(uploadData.objectPath);
      setProgress(100);
      setState("complete");

      const result: UploadResult = {
        objectPath: uploadData.objectPath,
        url: uploadData.objectPath,
        name: file.name,
        size: file.size,
        contentType: file.type,
      };
      onUploadComplete(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Upload failed";
      setErrorMsg(msg);
      setState("error");
      setPreview(null);
    }
  }, [maxSizeMB, onUploadComplete, beforeUpload]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }, [handleFile]);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
    if (inputRef.current) inputRef.current.value = "";
  }, [handleFile]);

  const handleRemove = useCallback(() => {
    setState("idle");
    setPreview(null);
    setFileName("");
    setFileType("");
    setProgress(0);
    setErrorMsg("");
    onRemove?.();
  }, [onRemove]);

  const handleNativeAction = useCallback(async (action: MediaAction) => {
    try {
      if (action === "take-photo") {
        const result = await pickNativePhoto({ source: "camera" });
        if (result) handleFile(result.file);
      } else if (action === "choose-photo") {
        const result = await pickNativePhoto({ source: "library" });
        if (result) handleFile(result.file);
      } else if (action === "record-video") {
        const result = await recordNativeVideo();
        if (result) handleFile(result.file);
      } else if (action === "choose-video") {
        const result = await pickNativeVideo();
        if (result) handleFile(result.file);
      }
    } catch (err) {
      if (err instanceof PermissionDeniedError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg("Could not access camera or photo library.");
      }
      setState("error");
    }
  }, [handleFile]);

  const handlePickClick = useCallback(() => {
    if (isNativePlatform) {
      if (accept === "image") {
        pickNativePhoto({ source: "prompt" }).then((result) => {
          if (result) handleFile(result.file);
        }).catch((err) => {
          if (err instanceof PermissionDeniedError) {
            setErrorMsg(err.message);
          } else {
            setErrorMsg("Could not access camera or photo library.");
          }
          setState("error");
        });
      } else {
        setShowMediaSheet(true);
      }
    } else {
      inputRef.current?.click();
    }
  }, [accept, handleFile]);

  const isImage = fileType.startsWith("image/");
  const isVideo = fileType.startsWith("video/");

  if (compact && state === "idle") {
    return (
      <div className={cn("relative", className)}>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT_MAP[accept]}
          onChange={handleChange}
          className="hidden"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handlePickClick}
        >
          <Upload className="h-4 w-4 mr-1" />
          Upload {accept === "image" ? "Image" : accept === "video" ? "Video" : "File"}
        </Button>
        {isNativePlatform && (
          <NativeMediaActionSheet
            open={showMediaSheet}
            onSelect={handleNativeAction}
            onClose={() => setShowMediaSheet(false)}
            showVideo={accept !== "image"}
            showPhoto={accept !== "video"}
          />
        )}
      </div>
    );
  }

  return (
    <div className={cn("relative", className)}>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT_MAP[accept]}
        onChange={handleChange}
        className="hidden"
      />

      {state === "idle" && (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleDrop}
          onClick={handlePickClick}
          className="border-2 border-dashed border-muted-foreground/25 rounded-lg p-6 text-center cursor-pointer hover:border-primary/50 transition-colors"
        >
          <Upload className="h-8 w-8 mx-auto mb-2 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">
            Drop a file here or click to browse
          </p>
          <p className="text-xs text-muted-foreground/60 mt-1">
            {accept === "image" ? "Images" : accept === "video" ? "Videos" : "Images & Videos"} up to {maxSizeMB}MB
          </p>
        </div>
      )}

      {state === "uploading" && (
        <div className="border rounded-lg p-4 space-y-2">
          <div className="flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            <span className="text-sm truncate flex-1">{fileName}</span>
          </div>
          <Progress value={progress} className="h-1.5" />
        </div>
      )}

      {state === "complete" && (
        <div className="border rounded-lg p-3 space-y-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-green-500 shrink-0" />
            <span className="text-sm truncate flex-1">{fileName || "Uploaded file"}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0"
              onClick={handleRemove}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>

          {preview && isImage && (
            <img
              src={preview}
              alt={fileName}
              className="w-full max-h-48 object-contain rounded"
            />
          )}

          {isVideo && (
            <div className="flex items-center gap-2 text-muted-foreground">
              <FileVideo className="h-5 w-5" />
              <span className="text-xs">{fileName}</span>
            </div>
          )}
        </div>
      )}

      {state === "error" && (
        <div className="border border-destructive/50 rounded-lg p-4 text-center space-y-2">
          <p className="text-sm text-destructive">{errorMsg}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setState("idle");
              setErrorMsg("");
            }}
          >
            Try Again
          </Button>
        </div>
      )}

      {isNativePlatform && (
        <NativeMediaActionSheet
          open={showMediaSheet}
          onSelect={handleNativeAction}
          onClose={() => setShowMediaSheet(false)}
          showVideo={accept !== "image"}
          showPhoto={accept !== "video"}
        />
      )}
    </div>
  );
}

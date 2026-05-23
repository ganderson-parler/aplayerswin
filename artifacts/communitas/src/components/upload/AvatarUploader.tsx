import { useState, useCallback, useRef, useEffect } from "react";
import { Camera, Loader2 } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Progress } from "@/components/ui/progress";
import { requestUploadUrl, uploadToPresignedUrl, verifyUpload } from "@/lib/storage-api";
import { cn } from "@/lib/utils";
import { AvatarCropDialog } from "./AvatarCropDialog";
import type { UploadResult } from "./FileUploader";
import { isNativePlatform, pickNativePhoto, PermissionDeniedError } from "@/lib/capacitor";

const ACCEPT_TYPES = "image/jpeg,image/png,image/gif,image/webp";
const MAX_SIZE_MB = 10;

interface AvatarUploaderProps {
  currentAvatarUrl?: string;
  fallbackInitials: string;
  onUploadComplete: (result: UploadResult) => void;
  className?: string;
}

type UploadState = "idle" | "cropping" | "uploading" | "error";

export function AvatarUploader({
  currentAvatarUrl,
  fallbackInitials,
  onUploadComplete,
  className,
}: AvatarUploaderProps) {
  const [state, setState] = useState<UploadState>("idle");
  const [progress, setProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");
  const [localPreview, setLocalPreview] = useState<string | null>(null);
  const [cropImageSrc, setCropImageSrc] = useState<string | null>(null);
  const [selectedFileName, setSelectedFileName] = useState<string>("avatar.jpg");
  const inputRef = useRef<HTMLInputElement>(null);

  const displayUrl = localPreview || currentAvatarUrl;

  useEffect(() => {
    return () => {
      if (localPreview && localPreview.startsWith("blob:")) {
        URL.revokeObjectURL(localPreview);
      }
    };
  }, [localPreview]);

  useEffect(() => {
    return () => {
      if (cropImageSrc && cropImageSrc.startsWith("blob:")) {
        URL.revokeObjectURL(cropImageSrc);
      }
    };
  }, [cropImageSrc]);

  const handleUpload = useCallback(async (blob: Blob, fileName: string) => {
    const file = new File([blob], fileName, { type: blob.type || "image/jpeg" });

    setState("uploading");
    setProgress(10);
    setErrorMsg("");
    setLocalPreview(URL.createObjectURL(blob));

    try {
      setProgress(20);
      const uploadData = await requestUploadUrl(file);
      setProgress(40);
      await uploadToPresignedUrl(file, uploadData.uploadURL);
      setProgress(80);
      await verifyUpload(uploadData.objectPath);
      setProgress(100);
      setState("idle");

      onUploadComplete({
        objectPath: uploadData.objectPath,
        url: uploadData.objectPath,
        name: file.name,
        size: file.size,
        contentType: file.type,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Upload failed";
      setErrorMsg(msg);
      setState("error");
      setLocalPreview(null);
    }
  }, [onUploadComplete]);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const maxBytes = MAX_SIZE_MB * 1024 * 1024;
    if (file.size > maxBytes) {
      setErrorMsg(`Image exceeds ${MAX_SIZE_MB}MB limit`);
      setState("error");
      if (inputRef.current) inputRef.current.value = "";
      return;
    }

    if (!ACCEPT_TYPES.split(",").includes(file.type)) {
      setErrorMsg("Only JPEG, PNG, GIF, and WebP images are allowed");
      setState("error");
      if (inputRef.current) inputRef.current.value = "";
      return;
    }

    setSelectedFileName(file.name);
    setCropImageSrc(URL.createObjectURL(file));
    setState("cropping");
    if (inputRef.current) inputRef.current.value = "";
  }, []);

  const handleCropComplete = useCallback((blob: Blob) => {
    if (cropImageSrc) {
      URL.revokeObjectURL(cropImageSrc);
    }
    setCropImageSrc(null);
    handleUpload(blob, selectedFileName);
  }, [cropImageSrc, handleUpload, selectedFileName]);

  const handleCropCancel = useCallback(() => {
    if (cropImageSrc) {
      URL.revokeObjectURL(cropImageSrc);
    }
    setCropImageSrc(null);
    setState("idle");
  }, [cropImageSrc]);

  const handleNativePick = useCallback(async () => {
    if (state === "uploading" || state === "cropping") return;
    try {
      const result = await pickNativePhoto({ allowEditing: false });
      if (!result) return;

      const maxBytes = MAX_SIZE_MB * 1024 * 1024;
      if (result.file.size > maxBytes) {
        setErrorMsg(`Image exceeds ${MAX_SIZE_MB}MB limit`);
        setState("error");
        return;
      }

      const allowedTypes = ACCEPT_TYPES.split(",");
      if (result.file.type && !allowedTypes.includes(result.file.type)) {
        setErrorMsg("Only JPEG, PNG, GIF, and WebP images are allowed");
        setState("error");
        return;
      }

      setSelectedFileName(result.file.name);
      setCropImageSrc(URL.createObjectURL(result.file));
      setState("cropping");
    } catch (err) {
      if (err instanceof PermissionDeniedError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg("Could not access camera or photo library.");
      }
      setState("error");
    }
  }, [state]);

  const handleAvatarClick = useCallback(() => {
    if (state === "uploading" || state === "cropping") return;
    if (isNativePlatform) {
      handleNativePick();
    } else {
      inputRef.current?.click();
    }
  }, [state, handleNativePick]);

  return (
    <div className={cn("flex flex-col items-center gap-2", className)}>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT_TYPES}
        onChange={handleChange}
        className="hidden"
      />

      <div
        className="relative group cursor-pointer"
        onClick={handleAvatarClick}
        role="button"
        tabIndex={0}
        aria-label="Upload avatar image"
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleAvatarClick();
          }
        }}
      >
        <Avatar className="w-24 h-24 border-4 border-background shadow-md">
          <AvatarImage src={displayUrl} />
          <AvatarFallback className="bg-primary/10 text-primary text-2xl font-medium">
            {fallbackInitials}
          </AvatarFallback>
        </Avatar>

        <div className="absolute inset-0 bg-black/40 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
          {state === "uploading" ? (
            <Loader2 className="w-6 h-6 text-white animate-spin" />
          ) : (
            <Camera className="w-6 h-6 text-white" />
          )}
        </div>
      </div>

      {state === "uploading" && (
        <div className="w-24">
          <Progress value={progress} className="h-1.5" />
        </div>
      )}

      {state === "error" && (
        <p className="text-xs text-destructive text-center max-w-[200px]">
          {errorMsg}{" "}
          <button
            type="button"
            className="underline hover:no-underline"
            onClick={() => {
              setState("idle");
              setErrorMsg("");
            }}
          >
            Try again
          </button>
        </p>
      )}

      <p className="text-xs text-muted-foreground">Click to upload avatar</p>

      {cropImageSrc && (
        <AvatarCropDialog
          open={state === "cropping"}
          imageSrc={cropImageSrc}
          onCropComplete={handleCropComplete}
          onCancel={handleCropCancel}
        />
      )}
    </div>
  );
}

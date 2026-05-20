import { useState, useRef, useCallback, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useCreateCard, CreateCardInputVisibility } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Form, FormControl, FormField, FormItem } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { Image as ImageIcon, Send, Loader2, X, BarChart3, Plus, Minus } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useAuth } from "@/hooks/use-auth";
import { usePlatformSettings } from "@/hooks/use-platform-settings";
import { requestUploadUrl, uploadToPresignedUrlWithProgress, verifyUpload, getObjectUrl } from "@/lib/storage-api";
import { isNativePlatform, pickNativePhoto, pickNativeVideo, recordNativeVideo, PermissionDeniedError } from "@/lib/capacitor";
import { NativeMediaActionSheet, type MediaAction } from "@/components/upload/NativeMediaActionSheet";

interface Topic {
  id: string;
  name: string;
  postingRoleIds?: number[];
  postingRoleNames?: string[];
  canPost?: boolean;
}

interface CreatePostFormProps {
  activeTopic?: string;
  topics?: Topic[];
}

const createPostSchema = z.object({
  content: z.string(),
  topicId: z.string().min(1, "Topic is required"),
});

export function CreatePostForm({ activeTopic, topics: propTopics }: CreatePostFormProps) {
  const { user } = useAuth();
  const { enabledSections } = usePlatformSettings();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [isExpanded, setIsExpanded] = useState(false);
  const [isPollMode, setIsPollMode] = useState(false);
  const [pollTitle, setPollTitle] = useState("");
  const [pollOptions, setPollOptions] = useState(["", ""]);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [mediaAspectRatio, setMediaAspectRatio] = useState<number | null>(null);
  const [showMediaSheet, setShowMediaSheet] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const topics = propTopics || [];

  const createCardMutation = useCreateCard();

  const form = useForm<z.infer<typeof createPostSchema>>({
    resolver: zodResolver(createPostSchema),
    defaultValues: {
      content: "",
      topicId: activeTopic || "",
    },
  });

  const effectiveTopicId = activeTopic || form.watch("topicId");

  const postableTopics = topics.filter(t => t.canPost !== false);

  useEffect(() => {
    if (topics.length > 0 && !form.getValues("topicId")) {
      const defaultTopic = activeTopic || (postableTopics.length > 0 ? postableTopics[0].id : topics[0].id);
      form.setValue("topicId", defaultTopic);
    }
  }, [topics, activeTopic, form, postableTopics]);

  useEffect(() => {
    if (activeTopic) {
      form.setValue("topicId", activeTopic);
    }
  }, [activeTopic, form]);

  const processSelectedFile = useCallback((file: File, previewUrl?: string) => {
    const isImage = file.type.startsWith("image/");
    const isVideo = file.type.startsWith("video/");
    if (!isImage && !isVideo) {
      toast({ variant: "destructive", description: "Please select an image or video file." });
      return;
    }
    const maxMB = isVideo ? 100 : 10;
    if (file.size > maxMB * 1024 * 1024) {
      toast({ variant: "destructive", description: `File must be under ${maxMB}MB.` });
      return;
    }
    setImageFile(file);
    setImagePreview(previewUrl || (isImage ? URL.createObjectURL(file) : null));

    if (isVideo) {
      const vidPreview = URL.createObjectURL(file);
      setVideoPreviewUrl(vidPreview);
    } else {
      setVideoPreviewUrl(null);
    }

    const objectUrl = URL.createObjectURL(file);
    if (isImage) {
      const img = new Image();
      img.onload = () => {
        if (img.naturalWidth && img.naturalHeight) {
          setMediaAspectRatio(img.naturalWidth / img.naturalHeight);
        }
        URL.revokeObjectURL(objectUrl);
      };
      img.onerror = () => URL.revokeObjectURL(objectUrl);
      img.src = objectUrl;
    } else if (isVideo) {
      const vid = document.createElement("video");
      vid.preload = "metadata";
      vid.onloadedmetadata = () => {
        if (vid.videoWidth && vid.videoHeight) {
          setMediaAspectRatio(vid.videoWidth / vid.videoHeight);
        }
        URL.revokeObjectURL(objectUrl);
      };
      vid.onerror = () => URL.revokeObjectURL(objectUrl);
      vid.src = objectUrl;
    }
  }, [toast]);

  const handleMediaSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    processSelectedFile(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [processSelectedFile]);

  const handleNativeMediaAction = useCallback(async (action: MediaAction) => {
    try {
      if (action === "take-photo") {
        const result = await pickNativePhoto({ source: "camera" });
        if (result) processSelectedFile(result.file, result.dataUrl);
      } else if (action === "choose-photo") {
        const result = await pickNativePhoto({ source: "library" });
        if (result) processSelectedFile(result.file, result.dataUrl);
      } else if (action === "record-video") {
        const result = await recordNativeVideo();
        if (result) processSelectedFile(result.file);
      } else if (action === "choose-video") {
        const result = await pickNativeVideo();
        if (result) processSelectedFile(result.file);
      }
    } catch (err) {
      if (err instanceof PermissionDeniedError) {
        toast({ variant: "destructive", title: "Permission Required", description: err.message });
      } else {
        toast({ variant: "destructive", description: "Could not access camera or photo library." });
      }
    }
  }, [processSelectedFile, toast]);

  const removeImage = useCallback(() => {
    setImageFile(null);
    if (imagePreview) URL.revokeObjectURL(imagePreview);
    setImagePreview(null);
    if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
    setVideoPreviewUrl(null);
    setMediaAspectRatio(null);
    setUploadProgress(0);
  }, [imagePreview, videoPreviewUrl]);

  const uploadImage = async (file: File): Promise<string> => {
    setUploadProgress(0);
    const uploadData = await requestUploadUrl(file);
    setUploadProgress(10);
    await uploadToPresignedUrlWithProgress(file, uploadData.uploadURL, (pct) => {
      setUploadProgress(10 + Math.round(pct * 0.8));
    });
    setUploadProgress(90);
    await verifyUpload(uploadData.objectPath);
    setUploadProgress(100);
    return uploadData.objectPath;
  };

  const addPollOption = () => {
    if (pollOptions.length < 4) setPollOptions([...pollOptions, ""]);
  };

  const removePollOption = (index: number) => {
    if (pollOptions.length > 2) setPollOptions(pollOptions.filter((_, i) => i !== index));
  };

  const updatePollOption = (index: number, value: string) => {
    const updated = [...pollOptions];
    updated[index] = value;
    setPollOptions(updated);
  };

  const onSubmit = async (values: z.infer<typeof createPostSchema>) => {
    const topicId = activeTopic || values.topicId;
    const rawVisibility = enabledSections.defaultPostVisibility;
    const visibility: CreateCardInputVisibility =
      rawVisibility && (rawVisibility as string) in CreateCardInputVisibility
        ? CreateCardInputVisibility[rawVisibility as keyof typeof CreateCardInputVisibility]
        : CreateCardInputVisibility.members;

    try {
      let mediaUrls: string[] | undefined;

      if (imageFile && !isPollMode) {
        setIsUploading(true);
        const objectPath = await uploadImage(imageFile);
        mediaUrls = [getObjectUrl(objectPath)];
        setIsUploading(false);
      }

      if (isPollMode) {
        const filledOptions = pollOptions.filter(o => o.trim());
        if (filledOptions.length < 2) {
          toast({ variant: "destructive", description: "At least 2 poll options are required." });
          return;
        }
        if (!pollTitle.trim()) {
          toast({ variant: "destructive", description: "Poll question is required." });
          return;
        }

        createCardMutation.mutate(
          {
            data: {
              type: "poll",
              title: pollTitle.trim(),
              content: values.content,
              topicId,
              status: "published",
              visibility,
              metadata: {
                options: filledOptions.map(label => ({ label: label.trim(), votes: 0 })),
              },
            },
          },
          {
            onSuccess: () => {
              form.reset({ content: "", topicId: activeTopic || values.topicId });
              setIsExpanded(false);
              setIsPollMode(false);
              setPollTitle("");
              setPollOptions(["", ""]);
              toast({ description: "Poll published successfully." });
              queryClient.invalidateQueries({ queryKey: ["/api/feed"] });
            },
            onError: (err: any) => {
              toast({ variant: "destructive", title: "Failed to post", description: err.message || "Something went wrong." });
            },
          }
        );
      } else {
        const mediaMetadata = imageFile ? {
          mediaTypes: [imageFile.type],
          ...(mediaAspectRatio ? { mediaAspectRatios: [mediaAspectRatio] } : {}),
        } : undefined;
        createCardMutation.mutate(
          {
            data: {
              type: "post",
              title: "",
              content: values.content,
              topicId,
              status: "published",
              visibility,
              ...(mediaUrls ? { mediaUrls } : {}),
              ...(mediaMetadata ? { metadata: mediaMetadata } : {}),
            },
          },
          {
            onSuccess: () => {
              form.reset({ content: "", topicId: activeTopic || values.topicId });
              setIsExpanded(false);
              removeImage();
              toast({ description: "Post published successfully." });
              queryClient.invalidateQueries({ queryKey: ["/api/feed"] });
            },
            onError: (err: any) => {
              setIsUploading(false);
              toast({ variant: "destructive", title: "Failed to post", description: err.message || "Something went wrong." });
            },
          }
        );
      }
    } catch (err: any) {
      setIsUploading(false);
      toast({ variant: "destructive", title: "Upload failed", description: err.message || "Could not upload image." });
    }
  };

  const getAuthorInitials = () => {
    if (user?.firstName) return `${user.firstName[0]}${user.lastName?.[0] || ""}`.toUpperCase();
    return user?.email?.[0].toUpperCase() || "?";
  };

  const isSubmitting = createCardMutation.isPending || isUploading;

  const selectedTopic = topics.find(t => t.id === effectiveTopicId);
  const canPostInSelectedTopic = selectedTopic ? (selectedTopic.canPost !== false) : true;
  const selectedPostingRoleNames = selectedTopic?.postingRoleNames || [];

  if (activeTopic && !canPostInSelectedTopic) {
    return (
      <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden mb-8 p-6 text-center">
        <p className="text-sm text-muted-foreground">
          Only {selectedPostingRoleNames.length > 0 ? selectedPostingRoleNames.join(", ") : "specific roles"} can post in this topic.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden mb-8 transition-all">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp,video/mp4,video/webm,video/quicktime"
        onChange={handleMediaSelect}
        className="hidden"
      />
      <div className="p-4 flex gap-4">
        <Avatar className="w-10 h-10 border border-border hidden sm:block">
          <AvatarImage src={user?.profile?.avatarUrl} />
          <AvatarFallback className="bg-primary/10 text-primary text-sm font-medium">
            {getAuthorInitials()}
          </AvatarFallback>
        </Avatar>
        <div className="flex-1">
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)}>
              {isPollMode && isExpanded && (
                <div className="mb-3 space-y-2">
                  <Input
                    placeholder="Ask a question..."
                    value={pollTitle}
                    onChange={(e) => setPollTitle(e.target.value)}
                    className="font-medium"
                  />
                  {pollOptions.map((opt, i) => (
                    <div key={`poll-opt-${i}`} className="flex items-center gap-2">
                      <Input
                        placeholder={`Option ${i + 1}`}
                        value={opt}
                        onChange={(e) => updatePollOption(i, e.target.value)}
                        className="text-sm"
                      />
                      {pollOptions.length > 2 && (
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => removePollOption(i)}>
                          <Minus className="w-3 h-3" />
                        </Button>
                      )}
                    </div>
                  ))}
                  {pollOptions.length < 4 && (
                    <Button type="button" variant="ghost" size="sm" className="text-xs" onClick={addPollOption}>
                      <Plus className="w-3 h-3 mr-1" />
                      Add option
                    </Button>
                  )}
                </div>
              )}

              <FormField
                control={form.control}
                name="content"
                render={({ field }) => (
                  <FormItem>
                    <FormControl>
                      <Textarea
                        placeholder={isPollMode ? "Add context (optional)..." : "Share something with the community..."}
                        className="min-h-[56px] resize-none border-0 focus-visible:ring-0 p-0 text-base bg-transparent shadow-none"
                        {...field}
                        onClick={() => setIsExpanded(true)}
                        rows={isExpanded ? 3 : 1}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />

              {imageFile && !isPollMode && (
                <div className="mt-3 space-y-2">
                  <div className="relative inline-block">
                    {videoPreviewUrl ? (
                      <video
                        src={videoPreviewUrl}
                        className="max-h-40 rounded-lg border border-border bg-black"
                        muted
                        playsInline
                        preload="metadata"
                      />
                    ) : imagePreview ? (
                      <img src={imagePreview} alt="Preview" className="max-h-40 rounded-lg border border-border" />
                    ) : null}
                    <div className="flex items-center gap-2 bg-muted rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground mt-1">
                      <span className="truncate max-w-[200px]">{imageFile.name}</span>
                      <span className="text-xs shrink-0">({(imageFile.size / (1024 * 1024)).toFixed(1)}MB)</span>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="icon"
                      className="absolute top-1 right-1 h-6 w-6 rounded-full"
                      onClick={removeImage}
                      disabled={isUploading}
                    >
                      <X className="w-3 h-3" />
                    </Button>
                  </div>
                  {isUploading && (
                    <div className="space-y-1">
                      <Progress value={uploadProgress} className="h-1.5" />
                      <p className="text-xs text-muted-foreground">
                        {uploadProgress < 100 ? `Uploading… ${uploadProgress}%` : "Finalising…"}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {isExpanded && (
                <div className="mt-4 pt-4 border-t border-border flex flex-col sm:flex-row sm:items-center justify-between gap-4 animate-in fade-in slide-in-from-top-2">
                  <div className="flex items-center gap-2">
                    {!activeTopic && (
                      <FormField
                        control={form.control}
                        name="topicId"
                        render={({ field }) => (
                          <FormItem>
                            <Select onValueChange={field.onChange} value={field.value}>
                              <FormControl>
                                <SelectTrigger className="h-8 text-xs bg-muted border-0 w-[140px]">
                                  <SelectValue placeholder="Select topic" />
                                </SelectTrigger>
                              </FormControl>
                              <SelectContent>
                                {postableTopics.map(t => (
                                  <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </FormItem>
                        )}
                      />
                    )}
                    {activeTopic && (
                      <span className="text-xs text-muted-foreground bg-muted px-3 py-1.5 rounded-md">
                        {topics.find(t => t.id === activeTopic)?.name || "Topic"}
                      </span>
                    )}
                    {!isPollMode && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground"
                        onClick={() => isNativePlatform ? setShowMediaSheet(true) : fileInputRef.current?.click()}
                      >
                        <ImageIcon className="w-4 h-4" />
                      </Button>
                    )}
                    {(enabledSections.memberPolls || user?.role === "admin") && (
                      <Button
                        type="button"
                        variant={isPollMode ? "secondary" : "ghost"}
                        size="icon"
                        className="h-8 w-8 text-muted-foreground"
                        onClick={() => {
                          setIsPollMode(!isPollMode);
                          if (!isPollMode) removeImage();
                        }}
                      >
                        <BarChart3 className="w-4 h-4" />
                      </Button>
                    )}
                  </div>
                  <div className="flex items-center gap-2 self-end sm:self-auto">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setIsExpanded(false);
                        setIsPollMode(false);
                        setPollTitle("");
                        setPollOptions(["", ""]);
                        removeImage();
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={isSubmitting || (!isPollMode && !form.watch("content").trim()) || (isPollMode && (!pollTitle.trim() || pollOptions.filter(o => o.trim()).length < 2))}
                      className="gap-2"
                    >
                      {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                      {isPollMode ? "Create Poll" : "Post"}
                    </Button>
                  </div>
                </div>
              )}
            </form>
          </Form>
        </div>
      </div>
      {isNativePlatform && (
        <NativeMediaActionSheet
          open={showMediaSheet}
          onSelect={handleNativeMediaAction}
          onClose={() => setShowMediaSheet(false)}
          showVideo
        />
      )}
    </div>
  );
}

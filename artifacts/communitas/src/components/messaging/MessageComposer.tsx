import { useState, useRef, useCallback, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Send, Paperclip, X, Loader2, Image as ImageIcon, FileText, Smile, Reply } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { requestUploadUrl, uploadToPresignedUrlWithProgress, verifyUpload, getObjectUrl } from "@/lib/storage-api";
import { useToast } from "@/hooks/use-toast";
import { EmojiPicker } from "./EmojiPicker";
import { VoiceRecorder, VoiceMicButton } from "./VoiceRecorder";
import { MentionAutocomplete, findActiveMention, type MentionMatch } from "./MentionAutocomplete";
import type { Participant, MessageData } from "./types";

export interface ComposerSendPayload {
  content: string;
  mediaUrl?: string;
  mediaType?: "image" | "video" | "voice" | "file";
  fileMeta?: { name: string; size: number; contentType: string };
  voiceMeta?: { durationMs: number; waveform: number[] };
  quotedMessageId?: string;
  mentionedUserIds?: number[];
}

interface MessageComposerProps {
  onSend: (payload: ComposerSendPayload) => Promise<void>;
  onTyping: () => void;
  placeholder?: string;
  disabled?: boolean;
  participants?: Participant[];
  selfUserId?: number;
  replyTo?: MessageData | null;
  onCancelReply?: () => void;
}

const DOC_EXTS = [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".csv", ".rtf", ".pages", ".numbers", ".key"];
const DOC_MIMES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/rtf",
]);

function classifyFile(file: File): "image" | "video" | "file" | null {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  if (DOC_MIMES.has(file.type)) return "file";
  const lower = file.name.toLowerCase();
  if (DOC_EXTS.some((e) => lower.endsWith(e))) return "file";
  return null;
}

export function MessageComposer({
  onSend,
  onTyping,
  placeholder = "Type a message...",
  disabled,
  participants = [],
  selfUserId,
  replyTo,
  onCancelReply,
}: MessageComposerProps) {
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [attachedKind, setAttachedKind] = useState<"image" | "video" | "file" | null>(null);
  const [attachedPreview, setAttachedPreview] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [recording, setRecording] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [mention, setMention] = useState<MentionMatch | null>(null);
  const [focused, setFocused] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  // While the user is actively composing (focused OR has text), collapse the
  // attachment + emoji buttons so the typing area gets the maximum width.
  // Tap the input to expand back, or just blur it.
  const isComposing = focused || text.length > 0;

  // Measure the composer's rendered height and expose it as a CSS variable
  // (--chat-composer-h) on <html>. The messages scroll container reads this
  // to add matching bottom padding so the last message bubble stays visible
  // just above the (now position: fixed on mobile) composer. Reset to 0 on
  // unmount so other pages aren't affected.
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const root = document.documentElement;
    const update = () => {
      root.style.setProperty("--chat-composer-h", `${el.offsetHeight}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--chat-composer-h");
    };
  }, []);

  const adjustHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 120) + "px";
  }, []);

  useEffect(() => {
    adjustHeight();
  }, [text, adjustHeight]);

  useEffect(() => {
    if (replyTo && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [replyTo]);

  const handleFileSelect = useCallback((file: File) => {
    const kind = classifyFile(file);
    if (!kind) {
      toast({ variant: "destructive", description: "Unsupported file type." });
      return;
    }
    const maxMB = kind === "video" ? 100 : kind === "file" ? 25 : 10;
    if (file.size > maxMB * 1024 * 1024) {
      toast({ variant: "destructive", description: `File must be under ${maxMB}MB.` });
      return;
    }
    setAttachedFile(file);
    setAttachedKind(kind);
    if (kind === "image") {
      setAttachedPreview(URL.createObjectURL(file));
    } else {
      setAttachedPreview(null);
    }
  }, [toast]);

  const handleFileInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFileSelect(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [handleFileSelect]);

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const items = e.clipboardData.items;
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        const file = item.getAsFile();
        if (file) handleFileSelect(file);
        return;
      }
    }
  }, [handleFileSelect]);

  const removeAttachment = useCallback(() => {
    if (attachedPreview) URL.revokeObjectURL(attachedPreview);
    setAttachedFile(null);
    setAttachedKind(null);
    setAttachedPreview(null);
  }, [attachedPreview]);

  const collectMentions = useCallback((body: string): number[] => {
    if (!participants.length) return [];
    const ids = new Set<number>();
    const re = /@([a-zA-Z0-9_]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) {
      const handle = m[1].toLowerCase();
      const p = participants.find((x) => x.username?.toLowerCase() === handle);
      if (p && p.userId !== selfUserId) ids.add(p.userId);
    }
    return Array.from(ids);
  }, [participants, selfUserId]);

  const handleSend = async () => {
    if ((!text.trim() && !attachedFile) || sending || disabled) return;
    setSending(true);
    try {
      let mediaUrl: string | undefined;
      let mediaType: ComposerSendPayload["mediaType"];
      let fileMeta: ComposerSendPayload["fileMeta"];

      if (attachedFile && attachedKind) {
        setUploading(true);
        setUploadProgress(0);
        const uploadData = await requestUploadUrl(attachedFile);
        setUploadProgress(10);
        await uploadToPresignedUrlWithProgress(attachedFile, uploadData.uploadURL, (pct) => {
          setUploadProgress(10 + Math.round(pct * 0.8));
        });
        setUploadProgress(90);
        await verifyUpload(uploadData.objectPath);
        setUploadProgress(100);
        mediaUrl = getObjectUrl(uploadData.objectPath);
        mediaType = attachedKind;
        if (attachedKind === "file") {
          fileMeta = { name: attachedFile.name, size: attachedFile.size, contentType: attachedFile.type || "application/octet-stream" };
        }
        setUploading(false);
        setUploadProgress(0);
      }

      await onSend({
        content: text.trim(),
        mediaUrl,
        mediaType,
        fileMeta,
        quotedMessageId: replyTo?.id,
        mentionedUserIds: collectMentions(text),
      });
      setText("");
      removeAttachment();
      onCancelReply?.();
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }
    } catch {
      toast({ variant: "destructive", description: "Failed to send message" });
      setUploading(false);
    } finally {
      setSending(false);
    }
  };

  const sendVoice = async (blob: Blob, durationMs: number, waveform: number[]) => {
    try {
      // Normalize the MIME type. MediaRecorder returns values like
      // "audio/webm;codecs=opus", but the server's allow-list (and GCS
      // presigned Content-Type) compares with exact equality, so the
      // codecs parameter must be stripped.
      const rawType = blob.type || "audio/webm";
      const baseType = rawType.split(";")[0].trim() || "audio/webm";
      const ext = baseType.includes("mp4")
        ? "m4a"
        : baseType.includes("ogg")
          ? "ogg"
          : baseType.includes("mpeg")
            ? "mp3"
            : baseType.includes("wav")
              ? "wav"
              : "webm";
      const normalizedBlob =
        rawType === baseType ? blob : new Blob([blob], { type: baseType });
      const file = new File([normalizedBlob], `voice-${Date.now()}.${ext}`, {
        type: baseType,
      });
      const uploadData = await requestUploadUrl(file);
      await uploadToPresignedUrlWithProgress(file, uploadData.uploadURL, () => {});
      await verifyUpload(uploadData.objectPath);
      const mediaUrl = getObjectUrl(uploadData.objectPath);
      await onSend({
        content: "",
        mediaUrl,
        mediaType: "voice",
        voiceMeta: { durationMs, waveform },
        quotedMessageId: replyTo?.id,
      });
      onCancelReply?.();
      setRecording(false);
    } catch (err) {
      const message =
        err instanceof Error && err.message ? err.message : "Failed to send voice message";
      toast({ variant: "destructive", description: message });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !mention) {
      e.preventDefault();
      handleSend();
    }
  };

  const updateMention = (value: string, caret: number) => {
    setMention(findActiveMention(value, caret));
  };

  const insertMention = (p: Participant) => {
    if (!mention) return;
    const before = text.slice(0, mention.start);
    const after = text.slice(mention.end);
    const insert = `@${p.username} `;
    const next = before + insert + after;
    setText(next);
    setMention(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        const pos = (before + insert).length;
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    });
  };

  const insertEmoji = (emoji: string) => {
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? text.length;
    const next = text.slice(0, caret) + emoji + text.slice(caret);
    setText(next);
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      if (el) {
        const pos = caret + emoji.length;
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    });
  };

  const replyPreview = replyTo
    ? (replyTo.deletedAt
        ? "Original message was deleted"
        : (replyTo.content || (replyTo.type === "voice" ? "Voice message" : replyTo.type === "image" ? "Photo" : replyTo.type === "video" ? "Video" : "Attachment")))
    : "";

  return (
    <div
      ref={wrapperRef}
      data-kb-anchored
      className="fixed left-0 right-0 z-40 md:static md:left-auto md:right-auto md:z-auto p-3 border-t border-border/50 bg-card/50 backdrop-blur-sm"
      style={{
        // On mobile (fixed): when the keyboard is open, anchor to the top
        // of the keyboard. When closed, sit just above the bottom tab bar
        // (which itself has safe-area padding). On desktop the wrapper is
        // `static` so this `bottom` value is ignored.
        bottom:
          "max(calc(var(--bottom-tab-h, 4rem) + env(safe-area-inset-bottom)), var(--kb-inset, 0px))",
        transition: "bottom 250ms cubic-bezier(0.17, 0.59, 0.4, 0.77)",
      }}
    >
      {replyTo && (
        <div className="mb-2 flex items-start gap-2 px-3 py-1.5 rounded-lg bg-muted/60 border-l-2 border-primary">
          <Reply className="w-3.5 h-3.5 text-primary mt-0.5 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-[11px] font-semibold text-primary">
              Replying to {replyTo.senderFirstName || replyTo.senderUsername}
            </p>
            <p className="text-xs text-muted-foreground truncate">{replyPreview}</p>
          </div>
          <button onClick={onCancelReply} className="p-0.5 rounded hover:bg-muted">
            <X className="w-3.5 h-3.5 text-muted-foreground" />
          </button>
        </div>
      )}

      {attachedFile && (
        <div className="mb-2 space-y-1.5">
          <div className="relative inline-block">
            {attachedPreview ? (
              <img src={attachedPreview} alt="Preview" className="max-h-24 rounded-lg border border-border/50 object-cover" />
            ) : (
              <div className="flex items-center gap-2 bg-muted/50 rounded-lg border border-border/50 px-3 py-2 text-sm text-muted-foreground">
                {attachedKind === "file" ? <FileText className="w-4 h-4" /> : <ImageIcon className="w-4 h-4" />}
                <span className="truncate max-w-[200px]">{attachedFile.name}</span>
                <span className="text-xs shrink-0">({(attachedFile.size / (1024 * 1024)).toFixed(1)}MB)</span>
              </div>
            )}
            {!uploading && (
              <button
                onClick={removeAttachment}
                className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-destructive text-destructive-foreground flex items-center justify-center hover:bg-destructive/90 transition-colors"
                aria-label="Remove attachment"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          {uploading && (
            <div className="space-y-0.5">
              <Progress value={uploadProgress} className="h-1.5" />
              <p className="text-xs text-muted-foreground">
                {uploadProgress < 100 ? `Uploading… ${uploadProgress}%` : "Finalising…"}
              </p>
            </div>
          )}
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp,video/mp4,video/webm,video/quicktime,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/csv,application/rtf"
        onChange={handleFileInputChange}
        className="hidden"
      />

      {recording ? (
        <VoiceRecorder onCancel={() => setRecording(false)} onSend={sendVoice} />
      ) : (
        <>
          <MentionAutocomplete
            participants={participants}
            match={mention}
            selfUserId={selfUserId}
            onSelect={insertMention}
          />
          <div className="flex items-end gap-1">
            {!isComposing && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-10 w-10 shrink-0 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/80"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={sending}
                  aria-label="Attach file"
                >
                  <Paperclip className="w-[18px] h-[18px]" />
                </Button>

                <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-10 w-10 shrink-0 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/80"
                      aria-label="Insert emoji"
                      data-testid="emoji-trigger"
                    >
                      <Smile className="w-[18px] h-[18px]" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent side="top" align="start" className="w-auto p-0 border-0 bg-transparent shadow-none">
                    <EmojiPicker onSelect={insertEmoji} />
                  </PopoverContent>
                </Popover>
              </>
            )}

            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                updateMention(e.target.value, e.target.selectionStart || 0);
                onTyping();
              }}
              onSelect={(e) => updateMention(text, (e.target as HTMLTextAreaElement).selectionStart || 0)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              placeholder={placeholder}
              disabled={disabled || sending}
              rows={1}
              className="flex-1 resize-none bg-muted/40 border border-border/40 rounded-xl px-3.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary/30 focus:border-primary/30 placeholder:text-muted-foreground/50 disabled:opacity-50 transition-all leading-relaxed"
              style={{ minHeight: "36px", maxHeight: "120px" }}
            />

            {!text.trim() && !attachedFile ? (
              <VoiceMicButton onStart={() => setRecording(true)} disabled={disabled} />
            ) : (
              <Button
                size="icon"
                onClick={handleSend}
                disabled={(!text.trim() && !attachedFile) || sending || disabled}
                className="h-10 w-10 shrink-0 rounded-full"
                aria-label="Send message"
                data-testid="send-message"
              >
                {sending || uploading ? (
                  <Loader2 className="w-[18px] h-[18px] animate-spin" />
                ) : (
                  <Send className="w-[18px] h-[18px]" />
                )}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

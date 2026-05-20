import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import { useState, useCallback, useEffect } from "react";
import "./editor-styles.css";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Bold, Italic, List, ListOrdered, Heading2, Heading3,
  Quote, Code, Link as LinkIcon, ImageIcon, Video,
  Undo, Redo, Minus,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { VideoEmbed, parseVideoUrl } from "./video-embed";
import { requestUploadUrl, uploadToPresignedUrl, verifyUpload, getObjectUrl } from "@/lib/storage-api";

interface RichTextEditorProps {
  content: string;
  onChange: (html: string) => void;
  placeholder?: string;
  className?: string;
}

export function RichTextEditor({ content, onChange, placeholder, className }: RichTextEditorProps) {
  const [imageDialogOpen, setImageDialogOpen] = useState(false);
  const [videoDialogOpen, setVideoDialogOpen] = useState(false);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
      }),
      Image.configure({ inline: false, allowBase64: false }),
      Link.configure({ openOnClick: false, autolink: true }),
      VideoEmbed,
    ],
    content: content || "",
    onUpdate: ({ editor: e }) => {
      onChange(e.getHTML());
    },
    editorProps: {
      attributes: {
        class: "tiptap prose prose-sm dark:prose-invert max-w-none focus:outline-none min-h-[200px] px-4 py-3",
        ...(placeholder ? { "data-placeholder": placeholder } : {}),
      },
    },
  });

  useEffect(() => {
    if (editor && content !== editor.getHTML()) {
      editor.commands.setContent(content || "", { emitUpdate: false });
    }
  }, [content, editor]);

  if (!editor) return null;

  return (
    <div className={cn("border border-input rounded-md overflow-hidden bg-background", className)}>
      <Toolbar
        editor={editor}
        onImageClick={() => setImageDialogOpen(true)}
        onVideoClick={() => setVideoDialogOpen(true)}
        onLinkClick={() => setLinkDialogOpen(true)}
      />
      <EditorContent editor={editor} />

      <ImageDialog
        open={imageDialogOpen}
        onOpenChange={setImageDialogOpen}
        onInsert={(src, alt) => {
          editor.chain().focus().setImage({ src, alt }).run();
          setImageDialogOpen(false);
        }}
      />

      <VideoDialog
        open={videoDialogOpen}
        onOpenChange={setVideoDialogOpen}
        onInsert={(src, provider) => {
          editor.chain().focus().setVideoEmbed({ src, provider }).run();
          setVideoDialogOpen(false);
        }}
      />

      <LinkDialog
        open={linkDialogOpen}
        onOpenChange={setLinkDialogOpen}
        editor={editor}
        onInsert={(url) => {
          editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
          setLinkDialogOpen(false);
        }}
        onRemove={() => {
          editor.chain().focus().unsetLink().run();
          setLinkDialogOpen(false);
        }}
      />
    </div>
  );
}

function ToolbarButton({
  onClick, active, disabled, children, title,
}: {
  onClick: () => void; active?: boolean; disabled?: boolean; children: React.ReactNode; title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        "p-1.5 rounded hover:bg-muted transition-colors",
        active && "bg-muted text-primary",
        disabled && "opacity-40 cursor-not-allowed"
      )}
    >
      {children}
    </button>
  );
}

function Toolbar({
  editor,
  onImageClick,
  onVideoClick,
  onLinkClick,
}: {
  editor: ReturnType<typeof useEditor>;
  onImageClick: () => void;
  onVideoClick: () => void;
  onLinkClick: () => void;
}) {
  if (!editor) return null;
  const iconSize = "h-4 w-4";

  return (
    <div className="flex flex-wrap items-center gap-0.5 px-2 py-1.5 border-b border-input bg-muted/30">
      <ToolbarButton onClick={() => editor.chain().focus().toggleBold().run()} active={editor.isActive("bold")} title="Bold">
        <Bold className={iconSize} />
      </ToolbarButton>
      <ToolbarButton onClick={() => editor.chain().focus().toggleItalic().run()} active={editor.isActive("italic")} title="Italic">
        <Italic className={iconSize} />
      </ToolbarButton>
      <div className="w-px h-5 bg-border mx-1" />
      <ToolbarButton onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} active={editor.isActive("heading", { level: 2 })} title="Heading 2">
        <Heading2 className={iconSize} />
      </ToolbarButton>
      <ToolbarButton onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} active={editor.isActive("heading", { level: 3 })} title="Heading 3">
        <Heading3 className={iconSize} />
      </ToolbarButton>
      <div className="w-px h-5 bg-border mx-1" />
      <ToolbarButton onClick={() => editor.chain().focus().toggleBulletList().run()} active={editor.isActive("bulletList")} title="Bullet List">
        <List className={iconSize} />
      </ToolbarButton>
      <ToolbarButton onClick={() => editor.chain().focus().toggleOrderedList().run()} active={editor.isActive("orderedList")} title="Ordered List">
        <ListOrdered className={iconSize} />
      </ToolbarButton>
      <div className="w-px h-5 bg-border mx-1" />
      <ToolbarButton onClick={() => editor.chain().focus().toggleBlockquote().run()} active={editor.isActive("blockquote")} title="Blockquote">
        <Quote className={iconSize} />
      </ToolbarButton>
      <ToolbarButton onClick={() => editor.chain().focus().toggleCodeBlock().run()} active={editor.isActive("codeBlock")} title="Code Block">
        <Code className={iconSize} />
      </ToolbarButton>
      <ToolbarButton onClick={() => editor.chain().focus().setHorizontalRule().run()} title="Horizontal Rule">
        <Minus className={iconSize} />
      </ToolbarButton>
      <div className="w-px h-5 bg-border mx-1" />
      <ToolbarButton onClick={onLinkClick} active={editor.isActive("link")} title="Link">
        <LinkIcon className={iconSize} />
      </ToolbarButton>
      <ToolbarButton onClick={onImageClick} title="Image">
        <ImageIcon className={iconSize} />
      </ToolbarButton>
      <ToolbarButton onClick={onVideoClick} title="Video">
        <Video className={iconSize} />
      </ToolbarButton>
      <div className="flex-1" />
      <ToolbarButton onClick={() => editor.chain().focus().undo().run()} disabled={!editor.can().undo()} title="Undo">
        <Undo className={iconSize} />
      </ToolbarButton>
      <ToolbarButton onClick={() => editor.chain().focus().redo().run()} disabled={!editor.can().redo()} title="Redo">
        <Redo className={iconSize} />
      </ToolbarButton>
    </div>
  );
}

function ImageDialog({
  open, onOpenChange, onInsert,
}: {
  open: boolean; onOpenChange: (open: boolean) => void; onInsert: (src: string, alt: string) => void;
}) {
  const [tab, setTab] = useState<string>("upload");
  const [url, setUrl] = useState("");
  const [alt, setAlt] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  const reset = useCallback(() => {
    setUrl(""); setAlt(""); setError(""); setUploading(false); setTab("upload");
  }, []);

  const handleUpload = useCallback(async (file: File) => {
    setUploading(true);
    setError("");
    try {
      const data = await requestUploadUrl(file);
      await uploadToPresignedUrl(file, data.uploadURL);
      await verifyUpload(data.objectPath);
      const objectUrl = getObjectUrl(data.objectPath);
      onInsert(objectUrl, alt || file.name);
      reset();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }, [alt, onInsert, reset]);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) reset(); onOpenChange(v); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Insert Image</DialogTitle>
        </DialogHeader>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="w-full">
            <TabsTrigger value="upload" className="flex-1">Upload</TabsTrigger>
            <TabsTrigger value="url" className="flex-1">URL</TabsTrigger>
          </TabsList>
          <TabsContent value="upload" className="space-y-3 pt-2">
            <Input
              type="file"
              accept="image/jpeg,image/png,image/gif,image/webp"
              disabled={uploading}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleUpload(file);
              }}
            />
            <Input placeholder="Alt text (optional)" value={alt} onChange={(e) => setAlt(e.target.value)} />
            {uploading && <p className="text-sm text-muted-foreground">Uploading...</p>}
            {error && <p className="text-sm text-destructive">{error}</p>}
          </TabsContent>
          <TabsContent value="url" className="space-y-3 pt-2">
            <Input placeholder="Image URL" value={url} onChange={(e) => setUrl(e.target.value)} />
            <Input placeholder="Alt text (optional)" value={alt} onChange={(e) => setAlt(e.target.value)} />
            <DialogFooter>
              <Button
                disabled={!url.trim()}
                onClick={() => { onInsert(url, alt); reset(); }}
              >
                Insert
              </Button>
            </DialogFooter>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function VideoDialog({
  open, onOpenChange, onInsert,
}: {
  open: boolean; onOpenChange: (open: boolean) => void; onInsert: (src: string, provider: string) => void;
}) {
  const [tab, setTab] = useState<string>("url");
  const [url, setUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  const reset = useCallback(() => {
    setUrl(""); setError(""); setUploading(false); setTab("url");
  }, []);

  const handleUrlInsert = useCallback(() => {
    const parsed = parseVideoUrl(url);
    if (!parsed) {
      setError("Could not parse video URL. Supported: YouTube, Vimeo, Wistia.");
      return;
    }
    onInsert(parsed.embedUrl, parsed.provider);
    reset();
  }, [url, onInsert, reset]);

  const handleUpload = useCallback(async (file: File) => {
    setUploading(true);
    setError("");
    try {
      const data = await requestUploadUrl(file);
      await uploadToPresignedUrl(file, data.uploadURL);
      await verifyUpload(data.objectPath);
      const objectUrl = getObjectUrl(data.objectPath);
      onInsert(objectUrl, "upload");
      reset();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }, [onInsert, reset]);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) reset(); onOpenChange(v); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Insert Video</DialogTitle>
        </DialogHeader>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="w-full">
            <TabsTrigger value="url" className="flex-1">URL</TabsTrigger>
            <TabsTrigger value="upload" className="flex-1">Upload</TabsTrigger>
          </TabsList>
          <TabsContent value="url" className="space-y-3 pt-2">
            <Input
              placeholder="YouTube, Vimeo, or Wistia URL"
              value={url}
              onChange={(e) => { setUrl(e.target.value); setError(""); }}
            />
            {error && <p className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              <Button disabled={!url.trim()} onClick={handleUrlInsert}>
                Insert
              </Button>
            </DialogFooter>
          </TabsContent>
          <TabsContent value="upload" className="space-y-3 pt-2">
            <Input
              type="file"
              accept="video/mp4,video/webm,video/quicktime"
              disabled={uploading}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleUpload(file);
              }}
            />
            {uploading && <p className="text-sm text-muted-foreground">Uploading video...</p>}
            {error && <p className="text-sm text-destructive">{error}</p>}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function LinkDialog({
  open, onOpenChange, editor, onInsert, onRemove,
}: {
  open: boolean; onOpenChange: (open: boolean) => void;
  editor: ReturnType<typeof useEditor>;
  onInsert: (url: string) => void; onRemove: () => void;
}) {
  const [url, setUrl] = useState("");

  useEffect(() => {
    if (open && editor) {
      const existing = editor.getAttributes("link").href || "";
      setUrl(existing);
    }
  }, [open, editor]);

  const hasLink = editor?.isActive("link");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{hasLink ? "Edit Link" : "Insert Link"}</DialogTitle>
        </DialogHeader>
        <Input placeholder="https://..." value={url} onChange={(e) => setUrl(e.target.value)} />
        <DialogFooter className="gap-2">
          {hasLink && (
            <Button variant="destructive" onClick={onRemove}>
              Remove Link
            </Button>
          )}
          <Button disabled={!url.trim()} onClick={() => onInsert(url)}>
            {hasLink ? "Update" : "Insert"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

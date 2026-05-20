import { useMemo, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import DOMPurify from "dompurify";
import { VideoPlayer } from "./VideoPlayer";
import { VideoEmbed } from "./VideoEmbed";

interface LessonContentProps {
  content: string;
  className?: string;
}

const ALLOWED_TAGS = [
  "h2", "h3", "p", "br", "strong", "em", "u", "s",
  "ul", "ol", "li", "blockquote", "pre", "code",
  "a", "img", "video", "iframe", "hr", "div", "source",
];

const ALLOWED_ATTR = [
  "href", "target", "rel",
  "src", "alt", "width", "height", "style",
  "controls", "autoplay", "loop", "muted", "playsinline", "preload", "poster",
  "frameborder", "allowfullscreen", "allow",
  "data-video-embed", "data-provider",
  "class", "type",
];

const ALLOWED_URI_REGEXP = /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

const ALLOWED_IFRAME_PREFIXES = [
  "https://www.youtube.com/embed/",
  "https://player.vimeo.com/video/",
  "https://fast.wistia.net/embed/",
];

function isHtmlContent(content: string): boolean {
  return /<[a-z][\s\S]*>/i.test(content);
}

function plainTextToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped
    .split("\n")
    .map((line) => `<p>${line || "<br>"}</p>`)
    .join("");
}

function detectProvider(src: string): string | undefined {
  if (src.includes("youtube.com")) return "youtube";
  if (src.includes("vimeo.com")) return "vimeo";
  if (src.includes("wistia.net")) return "wistia";
  return undefined;
}

function sanitize(html: string): string {
  const purify = DOMPurify;
  purify.addHook("uponSanitizeElement", (node, data) => {
    if (data.tagName === "iframe") {
      const src = (node as Element).getAttribute("src") || "";
      const allowed = ALLOWED_IFRAME_PREFIXES.some((prefix) => src.startsWith(prefix));
      if (!allowed) {
        node.parentNode?.removeChild(node);
      }
    }
  });

  const clean = purify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOWED_URI_REGEXP,
    ADD_TAGS: ["iframe"],
    ADD_ATTR: ["allowfullscreen", "frameborder", "data-video-embed", "data-provider", "controls", "playsinline", "poster", "preload"],
  });

  purify.removeHook("uponSanitizeElement");
  return clean;
}

interface MediaPortal {
  container: HTMLElement;
  element: React.ReactNode;
}

export function LessonContent({ content, className }: LessonContentProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mediaPortals, setMediaPortals] = useState<MediaPortal[]>([]);

  const sanitizedHtml = useMemo(() => {
    const html = isHtmlContent(content) ? content : plainTextToHtml(content);
    return sanitize(html);
  }, [content]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const portals: MediaPortal[] = [];

    const iframes = container.querySelectorAll("iframe");
    iframes.forEach((iframe) => {
      const src = iframe.getAttribute("src") || "";
      const provider = iframe.getAttribute("data-provider") || detectProvider(src);
      const wrapper = document.createElement("div");
      wrapper.setAttribute("data-media-portal", "iframe");
      iframe.parentNode?.replaceChild(wrapper, iframe);
      portals.push({
        container: wrapper,
        element: <VideoEmbed src={src} provider={provider} />,
      });
    });

    const videos = container.querySelectorAll("video");
    videos.forEach((video) => {
      const src = video.getAttribute("src") || video.querySelector("source")?.getAttribute("src") || "";
      const poster = video.getAttribute("poster") || undefined;
      const wrapper = document.createElement("div");
      wrapper.setAttribute("data-media-portal", "video");
      video.parentNode?.replaceChild(wrapper, video);
      portals.push({
        container: wrapper,
        element: <VideoPlayer src={src} poster={poster} />,
      });
    });

    setMediaPortals(portals);
  }, [sanitizedHtml]);

  return (
    <>
      <div
        ref={containerRef}
        className={`prose prose-sm max-w-none text-foreground lesson-content ${className || ""}`}
        dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
      />
      {mediaPortals.map((portal, i) =>
        createPortal(portal.element, portal.container, `media-${i}`)
      )}
    </>
  );
}

export function stripHtmlTags(html: string): string {
  return html.replace(/<[^>]*>/g, "").trim();
}

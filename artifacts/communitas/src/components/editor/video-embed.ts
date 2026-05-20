import { Node, mergeAttributes } from "@tiptap/core";

export interface VideoEmbedOptions {
  HTMLAttributes: Record<string, string>;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    videoEmbed: {
      setVideoEmbed: (options: { src: string; provider?: string }) => ReturnType;
    };
  }
}

function parseVideoUrl(url: string): { embedUrl: string; provider: string } | null {
  const ytMatch = url.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  if (ytMatch) {
    return { embedUrl: `https://www.youtube.com/embed/${ytMatch[1]}`, provider: "youtube" };
  }

  const vimeoMatch = url.match(/vimeo\.com\/(\d+)/);
  if (vimeoMatch) {
    return { embedUrl: `https://player.vimeo.com/video/${vimeoMatch[1]}`, provider: "vimeo" };
  }

  const wistiaMatch = url.match(/(?:wistia\.com|wi\.st)\/(?:medias|embed)\/([a-zA-Z0-9]+)/);
  if (wistiaMatch) {
    return { embedUrl: `https://fast.wistia.net/embed/iframe/${wistiaMatch[1]}`, provider: "wistia" };
  }

  return null;
}

export { parseVideoUrl };

const providerLabels: Record<string, string> = {
  youtube: "YouTube",
  vimeo: "Vimeo",
  wistia: "Wistia",
  upload: "Uploaded Video",
};

export const VideoEmbed = Node.create<VideoEmbedOptions>({
  name: "videoEmbed",
  group: "block",
  atom: true,
  draggable: true,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  addAttributes() {
    return {
      src: { default: null },
      provider: { default: "upload" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-video-embed]',
        getAttrs(node: HTMLElement) {
          const provider = node.getAttribute("data-provider") || "upload";
          const iframe = node.querySelector("iframe");
          const video = node.querySelector("video");
          const src = iframe?.getAttribute("src") || video?.getAttribute("src") || null;
          return { src, provider };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const provider = HTMLAttributes.provider || "upload";
    const src = HTMLAttributes.src || "";

    if (provider === "upload") {
      return [
        "div",
        mergeAttributes(this.options.HTMLAttributes, {
          "data-video-embed": "",
          "data-provider": provider,
          class: "video-embed-block",
        }),
        [
          "video",
          { src, controls: "true", style: "width:100%;max-height:480px;border-radius:8px;" },
        ],
      ];
    }

    return [
      "div",
      mergeAttributes(this.options.HTMLAttributes, {
        "data-video-embed": "",
        "data-provider": provider,
        class: "video-embed-block",
      }),
      [
        "iframe",
        {
          src,
          "data-video-embed": "",
          frameborder: "0",
          allowfullscreen: "true",
          style: "width:100%;aspect-ratio:16/9;border-radius:8px;",
        },
      ],
    ];
  },

  addNodeView() {
    return ({ node }) => {
      const provider = node.attrs.provider || "upload";
      const src = node.attrs.src || "";
      const label = providerLabels[provider] || provider;

      const dom = document.createElement("div");
      dom.classList.add("video-embed-placeholder");
      dom.setAttribute("data-video-embed", "");
      dom.setAttribute("data-provider", provider);
      dom.contentEditable = "false";
      dom.style.cssText =
        "display:flex;flex-direction:column;align-items:center;justify-content:center;" +
        "gap:8px;padding:24px 16px;margin:12px 0;border-radius:8px;" +
        "background:hsl(var(--muted));border:1px dashed hsl(var(--border));" +
        "cursor:pointer;min-height:80px;";

      const icon = document.createElement("span");
      icon.textContent = provider === "upload" ? "\u25B6" : "\u25B6\uFE0F";
      icon.style.cssText = "font-size:24px;";

      const labelEl = document.createElement("span");
      labelEl.textContent = label;
      labelEl.style.cssText = "font-weight:600;font-size:14px;color:hsl(var(--foreground));";

      const srcEl = document.createElement("span");
      srcEl.textContent = src.length > 60 ? src.substring(0, 57) + "..." : src;
      srcEl.style.cssText = "font-size:12px;color:hsl(var(--muted-foreground));max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";

      dom.appendChild(icon);
      dom.appendChild(labelEl);
      dom.appendChild(srcEl);

      return { dom };
    };
  },

  addCommands() {
    return {
      setVideoEmbed:
        (options) =>
        ({ commands }) => {
          return commands.insertContent({
            type: this.name,
            attrs: options,
          });
        },
    };
  },
});

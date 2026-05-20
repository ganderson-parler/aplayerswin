import sanitizeHtmlLib from "sanitize-html";

export function sanitizeHtml(html: string): string {
  return sanitizeHtmlLib(html, {
    allowedTags: [
      "h2", "h3", "p", "br", "strong", "em", "u", "s",
      "ul", "ol", "li", "blockquote", "pre", "code",
      "a", "img", "video", "iframe", "hr", "div", "source",
    ],
    allowedAttributes: {
      a: ["href", "target", "rel"],
      img: ["src", "alt", "width", "height", "style"],
      video: ["src", "controls", "style", "width", "height"],
      source: ["src", "type"],
      iframe: ["src", "frameborder", "allowfullscreen", "allow", "style", "data-video-embed", "data-provider"],
      div: ["class", "data-video-embed", "data-provider", "style"],
      pre: ["class"],
      code: ["class"],
    },
    allowedIframeHostnames: [
      "www.youtube.com",
      "player.vimeo.com",
      "fast.wistia.net",
    ],
  });
}

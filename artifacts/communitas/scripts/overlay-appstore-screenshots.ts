/**
 * App Store marketing overlay generator.
 *
 * Takes the raw 1290×2796 Playwright screenshots from
 * app-store-assets/screenshots/ and composites a branded
 * header on each one (app name + red accent bar + headline + subtext).
 *
 * Output: app-store-assets/screenshots-marketing/*.png
 * These are ready to upload directly to App Store Connect.
 *
 * Run with:
 *   pnpm --filter @workspace/communitas run screenshots:overlay
 */

import sharp from "sharp";
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

const COLOR = {
  bg: "#0f0f0f",
  red: "#CC0000",
  white: "#ffffff",
  gray: "#9ca3af",
};

interface Shot {
  file: string;
  headline: string;
  subtext: string;
}

const SHOTS: Shot[] = [
  {
    file: "01-feed",
    headline: "Your Den. Your Feed.",
    subtext: "Updates, announcements & community posts",
  },
  {
    file: "02-live",
    headline: "Never Miss a Moment",
    subtext: "Watch every recorded stream on demand",
  },
  {
    file: "03-courses",
    headline: "Level Up",
    subtext: "Exclusive courses & training from Lions Not Sheep",
  },
  {
    file: "04-dms",
    headline: "Direct Connections",
    subtext: "Private messaging with every member",
  },
  {
    file: "05-profile",
    headline: "Own Your Profile",
    subtext: "Track progress & manage your membership",
  },
  {
    file: "06-paywall",
    headline: "Join the Den",
    subtext: "Monthly membership — $297/mo",
  },
];

interface OverlayConfig {
  /** Physical pixel width of source screenshots and output images. */
  w: number;
  /** Physical pixel height of source screenshots and output images. */
  h: number;
  /** Height of the branded header strip at the top. */
  headerH: number;
  /** Source screenshot directory. */
  inDir: string;
  /** Output directory. */
  outDir: string;
  /** Label font size in SVG px. */
  labelSize: number;
  /** Headline font size in SVG px. */
  headlineSize: number;
  /** Subtext font size in SVG px. */
  subtextSize: number;
  /** Left padding for all text elements. */
  pad: number;
}

const IPHONE: OverlayConfig = {
  w: 1290, h: 2796, headerH: 220,
  inDir: resolve(__dirname, "..", "app-store-assets", "screenshots"),
  outDir: resolve(__dirname, "..", "app-store-assets", "screenshots-marketing"),
  labelSize: 22, headlineSize: 52, subtextSize: 28, pad: 64,
};

const IPAD: OverlayConfig = {
  w: 2048, h: 2732, headerH: 320,
  inDir: resolve(__dirname, "..", "app-store-assets", "screenshots-ipad"),
  outDir: resolve(__dirname, "..", "app-store-assets", "screenshots-marketing-ipad"),
  labelSize: 34, headlineSize: 74, subtextSize: 42, pad: 96,
};

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildHeaderSvg(cfg: OverlayConfig, headline: string, subtext: string): Buffer {
  const { w, headerH, pad, labelSize, headlineSize, subtextSize } = cfg;
  const barY = Math.round(headerH * 0.17);
  const labelY = Math.round(headerH * 0.34);
  const headlineY = Math.round(headerH * 0.64);
  const subtextY = Math.round(headerH * 0.86);
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${w}" height="${headerH}" xmlns="http://www.w3.org/2000/svg">
  <!-- Background -->
  <rect width="${w}" height="${headerH}" fill="${COLOR.bg}"/>

  <!-- Red left accent bar -->
  <rect x="${pad}" y="${barY}" width="${Math.round(labelSize * 2.5)}" height="${Math.round(labelSize * 0.23)}" fill="${COLOR.red}" rx="2.5"/>

  <!-- App label -->
  <text
    x="${pad}" y="${labelY}"
    font-family="DejaVu Sans, Arial, sans-serif"
    font-size="${labelSize}"
    font-weight="bold"
    fill="${COLOR.red}"
    letter-spacing="${Math.round(labelSize * 0.14)}"
  >LIONS NOT SHEEP — THE DEN</text>

  <!-- Headline -->
  <text
    x="${pad}" y="${headlineY}"
    font-family="DejaVu Sans, Arial, sans-serif"
    font-size="${headlineSize}"
    font-weight="bold"
    fill="${COLOR.white}"
  >${escapeXml(headline)}</text>

  <!-- Subtext -->
  <text
    x="${pad}" y="${subtextY}"
    font-family="DejaVu Sans, Arial, sans-serif"
    font-size="${subtextSize}"
    fill="${COLOR.gray}"
  >${escapeXml(subtext)}</text>

  <!-- Bottom separator -->
  <rect x="0" y="${headerH - 1}" width="${w}" height="1" fill="${COLOR.red}" opacity="0.4"/>
</svg>`;
  return Buffer.from(svg);
}

async function processShot(cfg: OverlayConfig, shot: Shot): Promise<void> {
  const { w, h, headerH } = cfg;
  const screenshotH = h - headerH;
  const inPath = resolve(cfg.inDir, `${shot.file}.png`);
  const outPath = resolve(cfg.outDir, `${shot.file}.png`);

  if (!existsSync(inPath)) {
    console.warn(`  SKIP  ${shot.file}.png — source not found at ${inPath}`);
    return;
  }

  const headerSvg = buildHeaderSvg(cfg, shot.headline, shot.subtext);

  const screenshotBuf = await sharp(inPath)
    .resize(w, screenshotH, { fit: "cover", position: "top" })
    .toBuffer();

  const headerBuf = await sharp(headerSvg)
    .png()
    .toBuffer();

  await sharp({
    create: {
      width: w,
      height: h,
      channels: 3,
      background: { r: 15, g: 15, b: 15 },
    },
  })
    .composite([
      { input: headerBuf, top: 0, left: 0 },
      { input: screenshotBuf, top: headerH, left: 0 },
    ])
    .png({ compressionLevel: 8 })
    .toFile(outPath);

  console.log(`  ✓  ${shot.file}.png`);
}

async function runPass(cfg: OverlayConfig, label: string): Promise<void> {
  if (!existsSync(cfg.inDir)) {
    if (label === "iPad") {
      console.log(`\n[iPad] No screenshots found at ${cfg.inDir} — skipping iPad pass.`);
      console.log(`       Run 'pnpm --filter @workspace/communitas run screenshots:appstore:ipad' first.`);
      return;
    }
    throw new Error(
      `Source screenshots not found at ${cfg.inDir}.\n` +
        `Run 'pnpm --filter @workspace/communitas run screenshots:appstore' first.`,
    );
  }

  await mkdir(cfg.outDir, { recursive: true });

  console.log(`\n[${label}] App Store marketing overlay`);
  console.log(`  in  : ${cfg.inDir}`);
  console.log(`  out : ${cfg.outDir}`);
  console.log(`  size: ${cfg.w} × ${cfg.h} px`);

  for (const shot of SHOTS) {
    await processShot(cfg, shot);
  }

  console.log(`  → Output: ${cfg.outDir}`);
}

async function main() {
  console.log("App Store marketing overlay generator — Lions Not Sheep: The Den\n");
  await runPass(IPHONE, "iPhone");
  await runPass(IPAD, "iPad");
  console.log("\nDone.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

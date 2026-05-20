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
const IN_DIR = resolve(__dirname, "..", "app-store-assets", "screenshots");
const OUT_DIR = resolve(__dirname, "..", "app-store-assets", "screenshots-marketing");

const W = 1290;
const H = 2796;
const HEADER_H = 220;
const SCREENSHOT_H = H - HEADER_H;

const COLOR = {
  bg: "#0f0f0f",
  red: "#CC0000",
  white: "#ffffff",
  gray: "#9ca3af",
  redFaint: "rgba(204,0,0,0.25)",
};

interface Shot {
  file: string;
  headline: string;
  subtext: string;
}

const SHOTS: Shot[] = [
  {
    file: "01-feed",
    headline: "Your Brotherhood. Your Feed.",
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
    headline: "Join the Brotherhood",
    subtext: "Annual and monthly plans available",
  },
];

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildHeaderSvg(headline: string, subtext: string): Buffer {
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${W}" height="${HEADER_H}" xmlns="http://www.w3.org/2000/svg">
  <!-- Background -->
  <rect width="${W}" height="${HEADER_H}" fill="${COLOR.bg}"/>

  <!-- Red left accent bar -->
  <rect x="64" y="38" width="56" height="5" fill="${COLOR.red}" rx="2.5"/>

  <!-- App label -->
  <text
    x="64" y="74"
    font-family="DejaVu Sans, Arial, sans-serif"
    font-size="22"
    font-weight="bold"
    fill="${COLOR.red}"
    letter-spacing="3"
  >LIONS NOT SHEEP BROTHERHOOD</text>

  <!-- Headline -->
  <text
    x="64" y="140"
    font-family="DejaVu Sans, Arial, sans-serif"
    font-size="52"
    font-weight="bold"
    fill="${COLOR.white}"
  >${escapeXml(headline)}</text>

  <!-- Subtext -->
  <text
    x="64" y="188"
    font-family="DejaVu Sans, Arial, sans-serif"
    font-size="28"
    fill="${COLOR.gray}"
  >${escapeXml(subtext)}</text>

  <!-- Bottom separator -->
  <rect x="0" y="${HEADER_H - 1}" width="${W}" height="1" fill="${COLOR.red}" opacity="0.4"/>
</svg>`;
  return Buffer.from(svg);
}

async function processShot(shot: Shot): Promise<void> {
  const inPath = resolve(IN_DIR, `${shot.file}.png`);
  const outPath = resolve(OUT_DIR, `${shot.file}.png`);

  if (!existsSync(inPath)) {
    console.warn(`  SKIP  ${shot.file}.png — source not found at ${inPath}`);
    return;
  }

  const headerSvg = buildHeaderSvg(shot.headline, shot.subtext);

  const screenshotBuf = await sharp(inPath)
    .resize(W, SCREENSHOT_H, { fit: "cover", position: "top" })
    .toBuffer();

  const headerBuf = await sharp(headerSvg)
    .png()
    .toBuffer();

  await sharp({
    create: {
      width: W,
      height: H,
      channels: 3,
      background: { r: 15, g: 15, b: 15 },
    },
  })
    .composite([
      { input: headerBuf, top: 0, left: 0 },
      { input: screenshotBuf, top: HEADER_H, left: 0 },
    ])
    .png({ compressionLevel: 8 })
    .toFile(outPath);

  console.log(`  ✓  ${shot.file}.png`);
}

async function main() {
  if (!existsSync(IN_DIR)) {
    throw new Error(
      `Source screenshots not found at ${IN_DIR}.\n` +
        `Run 'pnpm --filter @workspace/communitas run screenshots:appstore' first.`,
    );
  }

  if (!existsSync(OUT_DIR)) {
    await mkdir(OUT_DIR, { recursive: true });
  }

  console.log("App Store marketing overlay generator");
  console.log(`  in  : ${IN_DIR}`);
  console.log(`  out : ${OUT_DIR}`);
  console.log(`  size: ${W} × ${H} px\n`);

  for (const shot of SHOTS) {
    await processShot(shot);
  }

  console.log(`\nDone. Upload files from:\n  ${OUT_DIR}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

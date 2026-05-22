/**
 * Focused capture for `06-paywall-ios.png` only.
 *
 * The full `screenshots-appstore.ts` runs a full DB re-seed first, which
 * is slow (multiple minutes) and not needed when the smoke fixtures are
 * already in place from a recent run. This script reuses the same
 * viewport / login / CoC bypass / screenshot CSS as the main script,
 * but skips the seed step and captures only the App Review IAP paywall.
 */
import { chromium } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const CSS_VIEWPORT = { width: 430, height: 932 } as const;
const DEVICE_SCALE_FACTOR = 3;
const WEB_BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:8082").replace(/\/$/, "");
// API_BASE is used for Node-side fetch calls (login, CoC accept, healthz).
// Hit the API server directly on 8080 to avoid the Vite dev-proxy rate limiter.
const API_BASE = (process.env.E2E_API_URL || "http://127.0.0.1:8080").replace(/\/$/, "");
const SMOKE_MEMBER = {
  email: "smoke-member@lionsnotsheep.test",
  password: "smoke!member!2026",
} as const;
const TOKEN_KEY = "lns_auth_token";
const OUT_DIR = path.resolve(__dirname, "..", "app-store-assets", "screenshots");
const OUT_FILE = path.join(OUT_DIR, "06-paywall-ios.png");

async function login(): Promise<string> {
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(SMOKE_MEMBER),
  });
  if (!res.ok) throw new Error(`login ${res.status}`);
  const j = (await res.json()) as { token?: string; data?: { token?: string } };
  const t = j.token ?? j.data?.token;
  if (!t) throw new Error("no token in login response");
  return t;
}

async function acceptCoc(token: string): Promise<void> {
  const s = await fetch(`${API_BASE}/api/safety/code-of-conduct/status`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!s.ok) return;
  const j = (await s.json()) as
    | { needsAcceptance?: boolean; currentVersion?: string | null; data?: { needsAcceptance?: boolean; currentVersion?: string | null } };
  const inner = j.data ?? j;
  if (!inner.needsAcceptance || !inner.currentVersion) return;
  await fetch(`${API_BASE}/api/safety/code-of-conduct/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ version: inner.currentVersion }),
  });
}

async function main(): Promise<void> {
  console.log(`web=${WEB_BASE} api=${API_BASE}`);
  const token = await login();
  await acceptCoc(token);
  console.log("logged in + CoC accepted");

  await mkdir(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({
    executablePath: process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox"],
  });
  const context = await browser.newContext({
    viewport: CSS_VIEWPORT,
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 " +
      "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    reducedMotion: "reduce",
    colorScheme: "dark",
  });
  await context.addInitScript(
    ({ token, key }) => {
      try {
        window.localStorage.setItem(key, token);
        window.localStorage.setItem("lns_intro_played", "1");
      } catch { /* noop */ }
    },
    { token, key: TOKEN_KEY },
  );
  const seeder = await context.newPage();
  await seeder.goto(`${WEB_BASE}/`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await seeder.evaluate(
    ({ token, key }) => {
      window.localStorage.setItem(key, token);
      window.localStorage.setItem("lns_intro_played", "1");
    },
    { token, key: TOKEN_KEY },
  );
  await seeder.close();

  const page = await context.newPage();
  const url = `${WEB_BASE}/checkout?forceIosPaywall=1`;
  console.log(`navigating ${url}`);
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });

  // Click into a plan card if the picker is showing.
  const candidates = [
    page.locator('button:has-text("Get Started")').first(),
    page.locator('button:has-text("Select Plan")').first(),
    page.locator('h3.font-serif').first(),
  ];
  for (const c of candidates) {
    try {
      await c.waitFor({ state: "visible", timeout: 4000 });
      await c.click({ timeout: 4000 });
      break;
    } catch { /* try next */ }
  }

  await page
    .locator('[data-testid="button-restore-purchases-checkout"]')
    .first()
    .waitFor({ state: "visible", timeout: 15_000 })
    .catch(() => {
      console.warn("     (warn) restore-purchases button not visible within 15s — capturing anyway");
    });

  // Hide the EmailVerificationBanner / toasts as the main script does.
  await page.addStyleTag({
    content: `
      div.bg-amber-50, div.dark\\:bg-amber-950\\/30,
      [class*="bg-amber-50"][class*="border-amber-200"] { display: none !important; }
      [data-radix-toast-viewport], ol[role="region"][aria-label*="otification"] { display: none !important; }
    `,
  });

  // Scroll to bring the legal footer (auto-renew disclosure + Restore +
  // Terms / Privacy) into the visible viewport.
  await page.evaluate(() =>
    window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" as ScrollBehavior }),
  );
  await page.waitForTimeout(800);

  const buf = await page.screenshot({ type: "png", fullPage: false });
  await writeFile(OUT_FILE, buf);
  console.log(`wrote ${OUT_FILE} (${buf.length} bytes)`);
  await browser.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

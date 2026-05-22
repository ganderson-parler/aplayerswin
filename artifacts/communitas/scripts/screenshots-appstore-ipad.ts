/**
 * App Store screenshot generator — iPad 12.9" slot (2048×2732).
 *
 * Captures the same six routes as screenshots-appstore.ts but at the
 * iPad Pro 12.9" resolution Apple requires for the iPad slot in
 * App Store Connect. The page renders at 1024×1366 CSS px with a 2×
 * device scale factor, producing exactly 2048×2732 physical pixels.
 *
 * At 1024px CSS width the Tailwind `lg:` breakpoint fires, so the app
 * renders its two-column desktop layout — exactly what reviewers expect
 * to see on an iPad-sized screenshot.
 *
 * Does NOT re-seed the database. Run `screenshots:appstore` (which seeds)
 * before running this script, or seed manually:
 *   ALLOW_SMOKE_SEED=1 NODE_ENV=development pnpm --filter @workspace/db run seed:screenshots
 *
 * Run with:
 *   pnpm --filter @workspace/communitas run screenshots:appstore:ipad
 *
 * Outputs:
 *   artifacts/communitas/app-store-assets/screenshots-ipad/0{1..6}-*.png
 */

import { chromium, type Browser, type Page, type BrowserContext } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(__dirname, "..", "app-store-assets", "screenshots-ipad");

// iPad Pro 12.9" App Store slot: 2048×2732 physical pixels.
// Render at 1024×1366 CSS px × 2× DPR.
const CSS_VIEWPORT = { width: 1024, height: 1366 } as const;
const DEVICE_SCALE_FACTOR = 2;

const WEB_BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:8082").replace(/\/$/, "");
// API_BASE is used for Node-side fetch calls (login, CoC accept, healthz).
// Hit the API server directly on 8080 to avoid the Vite dev-proxy rate limiter.
const API_BASE = (process.env.E2E_API_URL || "http://127.0.0.1:8080").replace(/\/$/, "");

const SMOKE_MEMBER = {
  email: "smoke-member@lionsnotsheep.test",
  password: "smoke!member!2026",
} as const;

const TOKEN_KEY = "lns_auth_token";

interface ShotPlan {
  file: string;
  path: string;
  ready: string;
  prepare?: (page: Page) => Promise<void>;
}

const PLAN: ShotPlan[] = [
  {
    file: "01-feed",
    path: "/app",
    ready: 'main, [data-testid="app-shell-main"]',
  },
  {
    file: "02-live",
    path: "/app/past-streams",
    ready: "main",
  },
  {
    file: "03-courses",
    path: "/app/courses",
    ready: "main",
  },
  {
    file: "04-dms",
    path: "/app/messages",
    ready: "main",
    prepare: async (page) => {
      const candidates = [
        page.getByText("James Carter", { exact: false }).first(),
        page.getByText("Smoke Admin", { exact: false }).first(),
        page.locator('[data-testid="conversation-item"]').first(),
        page.locator('[role="button"]').filter({ hasText: /James|Smoke|admin/i }).first(),
      ];
      for (const c of candidates) {
        try {
          await c.waitFor({ state: "visible", timeout: 3000 });
          await c.click({ timeout: 3000 });
          break;
        } catch {
          // try the next candidate
        }
      }
      await page.waitForTimeout(1500);
    },
  },
  {
    file: "05-profile",
    path: "/app/profile",
    ready: "main",
  },
  {
    file: "06-paywall",
    path: "/checkout",
    ready: 'main, [data-testid="checkout-root"], h1, h2',
  },
];

const SCREENSHOT_HIDE_CSS = `
  div.bg-amber-50, div.dark\\:bg-amber-950\\/30,
  [class*="bg-amber-50"][class*="border-amber-200"] { display: none !important; }
  [data-radix-toast-viewport], ol[role="region"][aria-label*="otification"] { display: none !important; }
  p.text-sm.text-muted-foreground\\/80.mt-2 { display: none !important; }
`;

async function ensureUp(label: string, url: string): Promise<void> {
  try {
    const res = await fetch(url, { method: "GET" });
    // 404 and 429 both mean the server is up — 404 for unknown routes,
    // 429 for rate-limited healthz when the proxy is under load.
    if (!res.ok && res.status !== 404 && res.status !== 429) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    throw new Error(
      `${label} is not reachable at ${url}: ${(e as Error).message}.\n` +
        `  Make sure the '${label}' Replit workflow is running.`,
    );
  }
}

async function loginAndGetToken(): Promise<string> {
  const url = `${API_BASE}/api/auth/login`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(SMOKE_MEMBER),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Login failed (${res.status}): ${body}`);
  }
  const json = (await res.json()) as { token?: string; data?: { token?: string } };
  const token = json.token ?? json.data?.token;
  if (!token) throw new Error(`Login response missing token: ${JSON.stringify(json)}`);
  return token;
}

async function acceptCodeOfConduct(token: string): Promise<void> {
  const statusRes = await fetch(`${API_BASE}/api/safety/code-of-conduct/status`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!statusRes.ok) return;
  const j = (await statusRes.json()) as {
    needsAcceptance?: boolean;
    currentVersion?: string | null;
    data?: { needsAcceptance?: boolean; currentVersion?: string | null };
  };
  const inner = j.data ?? j;
  if (!inner.needsAcceptance || !inner.currentVersion) return;
  await fetch(`${API_BASE}/api/safety/code-of-conduct/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ version: inner.currentVersion }),
  });
  console.log(`  pre-accepted Code of Conduct v${inner.currentVersion}`);
}

async function newLoggedInContext(browser: Browser, token: string): Promise<BrowserContext> {
  // Use storageState to pre-populate localStorage before any navigation.
  // This is more reliable than addInitScript + a seeder page because it
  // writes directly into the context's storage without requiring a live
  // page load that could race against the React AuthProvider initializer.
  const context = await browser.newContext({
    viewport: CSS_VIEWPORT,
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    isMobile: false,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 " +
      "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    reducedMotion: "reduce",
    colorScheme: "dark",
    storageState: {
      cookies: [],
      origins: [
        {
          origin: WEB_BASE,
          localStorage: [
            { name: TOKEN_KEY, value: token },
            { name: "lns_intro_played", value: "1" },
          ],
        },
      ],
    },
  });
  return context;
}

async function captureOne(page: Page, plan: ShotPlan): Promise<string> {
  const url = `${WEB_BASE}${plan.path}`;
  console.log(`  → ${plan.file}.png  ${url}`);
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.addStyleTag({ content: SCREENSHOT_HIDE_CSS }).catch(() => {});

  const ls = await page.evaluate(() => ({
    hasToken: !!localStorage.getItem("lns_auth_token"),
    href: location.href,
  }));
  console.log(`     debug: ${JSON.stringify(ls)}`);

  const finalPath = new URL(ls.href).pathname;
  const expectedPath = new URL(url).pathname;
  const isAuthBounce = finalPath.startsWith("/auth") && !expectedPath.startsWith("/auth");
  const isOnboardingBounce =
    finalPath.startsWith("/onboarding") && !expectedPath.startsWith("/onboarding");
  if (isAuthBounce || isOnboardingBounce) {
    throw new Error(
      `Captured wrong page for ${plan.file}: expected ${expectedPath}, landed on ${finalPath}.`,
    );
  }

  try {
    await page.locator(plan.ready).first().waitFor({ state: "visible", timeout: 3_000 });
  } catch {
    console.warn(`     (warn) ready selector "${plan.ready}" not visible within 3s — capturing anyway`);
  }

  if (plan.prepare) {
    try {
      await plan.prepare(page);
    } catch (e) {
      console.warn(`     (warn) prepare hook failed: ${(e as Error).message}`);
    }
  }

  await page.waitForTimeout(800);

  const filePath = resolve(OUT_DIR, `${plan.file}.png`);
  const buf = await page.screenshot({ fullPage: false, type: "png" });
  await writeFile(filePath, buf);
  return filePath;
}

async function main() {
  if (!existsSync(OUT_DIR)) await mkdir(OUT_DIR, { recursive: true });

  console.log("App Store screenshot generator — iPad 12.9\" (2048×2732)");
  console.log(`  web : ${WEB_BASE}`);
  console.log(`  api : ${API_BASE}`);
  console.log(`  out : ${OUT_DIR}`);

  await ensureUp("artifacts/communitas: web", `${WEB_BASE}/`);
  await ensureUp("artifacts/api-server: API Server", `${API_BASE}/api/healthz`);

  const token = await loginAndGetToken();
  await acceptCodeOfConduct(token);

  const browser = await chromium.launch({
    executablePath:
      process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
      undefined,
    args: ["--no-sandbox"],
  });
  try {
    const context = await newLoggedInContext(browser, token);
    const page = await context.newPage();
    page.on("pageerror", (err) => console.warn(`     (page error) ${err.message}`));

    const written: string[] = [];
    for (const plan of PLAN) {
      const filePath = await captureOne(page, plan);
      written.push(filePath);
      await page.waitForTimeout(1500);
    }
    await context.close();
    console.log("\nWrote:");
    for (const p of written) console.log(`  ${p}`);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

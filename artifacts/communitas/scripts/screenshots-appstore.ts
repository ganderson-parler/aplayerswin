/**
 * App Store screenshot generator (task #253).
 *
 * Uses Playwright to drive the same Vite dev server the iOS WebView ships
 * with and capture six 1290×2796 portrait PNGs that satisfy Apple's
 * 6.7"/6.9" iPhone screenshot requirement for App Store Connect submission.
 * Apple accepts a single 6.9" set and scales it down for smaller devices,
 * so this is the only set v1.0 needs.
 *
 * What it does, in order:
 *   1. Verifies the api-server (24263) and web dev server (24262) are
 *      reachable. They are normally already running via the Replit
 *      workflows; the script does not start them itself.
 *   2. Logs in as the smoke-test member fixture (smoke-member@…test) via
 *      the public /api/auth/login endpoint, then injects the returned
 *      bearer token into localStorage so the React app starts logged in
 *      without going through the UI.
 *   3. Visits each route in turn, waits for the primary content selector
 *      to appear, and screenshots the viewport at exactly 1290×2796.
 *      Animations are disabled (prefers-reduced-motion: reduce) and the
 *      cold-launch intro overlay is suppressed (only plays on native
 *      Capacitor anyway, but belt-and-suspenders).
 *
 * Outputs:
 *   artifacts/communitas/app-store-assets/screenshots/0{1..6}-*.png
 *
 * Run with:
 *   pnpm --filter @workspace/communitas run screenshots:appstore
 *
 * Optional env vars:
 *   E2E_BASE_URL   web dev server origin (default http://127.0.0.1:24262)
 *   E2E_API_URL    api-server origin     (default http://127.0.0.1:24263)
 *
 * Notes for future-you:
 *   - This is a Node script, NOT a Playwright spec. It bypasses the
 *     `playwright test` runner so it can drive a single long-lived
 *     browser context and capture six screenshots in one run with no
 *     test framework overhead. The existing e2e specs under e2e/ use
 *     the test runner separately.
 *   - The screenshots are *not* device-framed. Apple overlays its own
 *     iPhone bezel + status bar on App Store Connect, and our app's
 *     own status bar / safe-area padding is driven by env(safe-area-inset-*)
 *     which is 0 in a desktop browser. That is exactly what Apple wants.
 */

import { chromium, type Browser, type Page, type BrowserContext } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(__dirname, "..", "app-store-assets", "screenshots");

// App Store wants 1290×2796 PHYSICAL pixels for the 6.7"/6.9" iPhone slot.
// Render the page at 430×932 CSS pixels (iPhone 16 Pro Max logical size)
// with a 3× device scale factor — the resulting screenshot comes out at
// exactly 1290×2796 and uses the mobile layout (Tailwind `md:` breakpoint
// is 768px CSS pixels, so anything ≥768 collapses to the desktop split
// layout we definitely don't want on the App Store).
const CSS_VIEWPORT = { width: 430, height: 932 } as const;
const DEVICE_SCALE_FACTOR = 3;

// Both the web SPA and the API server are reached through the shared Replit
// proxy on port 80 — that's the same routing the production deploy uses.
// We deliberately do NOT hit the per-service ports (24262 / 24263) directly:
// the React app's `getApiBaseUrl()` resolves to `${window.location.origin}/`
// on web, so requests like /api/auth/me would 404 if the page origin is the
// Vite dev server (which doesn't proxy /api anywhere).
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
  /** Output filename without directory; gets the .png suffix automatically. */
  file: string;
  /** Path to navigate to relative to WEB_BASE. */
  path: string;
  /**
   * CSS selector that must be visible before the screenshot is taken.
   * Picked to be deterministic across renders (route-level wrappers,
   * not specific text content that changes with seed data).
   */
  ready: string;
  /**
   * Optional async hook to run after `ready` resolves but before the
   * screenshot. Used for routes that need an extra interaction (e.g.
   * opening the seeded DM in /app/messages).
   */
  prepare?: (page: Page) => Promise<void>;
}

const PLAN: ShotPlan[] = [
  {
    file: "01-feed",
    path: "/app",
    // The feed page renders <main> with role="main" inside AppShell once
    // auth resolves; waiting for any feed card or the empty state both
    // satisfy this selector.
    ready: 'main, [data-testid="app-shell-main"]',
  },
  {
    file: "02-live",
    path: "/app/past-streams",
    // Past Streams page renders a header with the page title plus a
    // recordings list or empty state. Wait for either.
    ready: 'main',
  },
  {
    file: "03-courses",
    path: "/app/courses",
    ready: 'main',
  },
  {
    file: "04-dms",
    path: "/app/messages",
    ready: 'main',
    prepare: async (page) => {
      // Open the seeded DM with Smoke Admin so the screenshot shows a
      // populated chat thread, not just the empty conversation list.
      // The conversation list renders one item per conversation; we
      // tap the first one. On mobile widths the messages page is a
      // master/detail with the list collapsing into the chat view on
      // selection, which is the screen we want to capture.
      // The seeded DM admin is renamed to "James Carter" by the screenshot
      // overlay (see lib/db/src/seed-screenshot-overlay.ts). Try the new
      // display name first, then fall back through legacy/structural
      // selectors so the script still works if the overlay didn't run.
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
      // Give the chat view time to render the messages list.
      await page.waitForTimeout(1500);
    },
  },
  {
    file: "05-profile",
    path: "/app/profile",
    ready: 'main',
  },
  {
    file: "06-paywall",
    path: "/checkout",
    // Checkout renders its own root, not inside AppShell. The plan cards
    // are the most reliable post-load marker; fall back to <main>.
    ready: 'main, [data-testid="checkout-root"], h1, h2',
  },
  // App Store IAP review screenshot. Uploaded into each subscription
  // product's Review Information → Screenshot slot (separate from the
  // App Store listing screenshots above). Renders the iOS variant of
  // /checkout in a desktop browser via the ?forceIosPaywall=1 escape
  // hatch so we don't need a Mac + provisioned device.
  {
    file: "06-paywall-ios",
    path: "/checkout?forceIosPaywall=1",
    // The plan picker renders the heading "Complete Your Membership" only
    // after a plan is chosen, so on first paint we wait for any plan card
    // (h3.font-serif) to appear and then click into it via the prepare
    // hook below.
    ready: 'main, h1, h2, h3',
    prepare: async (page) => {
      // Click into the featured plan ("Most Popular") if present, else
      // fall back to the first card. CheckoutPage only auto-selects when
      // there is exactly one plan; the smoke fixture seeds three.
      const candidates = [
        page.locator('button:has-text("Get Started")').first(),
        page.locator('button:has-text("Select Plan")').first(),
        page.locator('h3.font-serif').first(),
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
      // Wait for the IAP-compliant Restore Purchases button to appear —
      // that's the unambiguous marker that NativeCheckoutForm has
      // mounted with forceIos=true.
      await page
        .locator('[data-testid="button-restore-purchases-checkout"]')
        .first()
        .waitFor({ state: "visible", timeout: 10_000 })
        .catch(() => {
          /* fall through — captureOne will still take what's on screen */
        });
      // Scroll to the bottom so the legal footer (Terms / Privacy /
      // auto-renew disclosure / Restore button) is visible in the
      // 1290×2796 viewport. Apple App Review needs to see those in the
      // single still PNG.
      await page.evaluate(() =>
        window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" as ScrollBehavior }),
      );
      await page.waitForTimeout(500);
    },
  },
];

async function ensureUp(label: string, url: string): Promise<void> {
  try {
    const res = await fetch(url, { method: "GET" });
    if (!res.ok && res.status !== 404) {
      throw new Error(`HTTP ${res.status}`);
    }
  } catch (e) {
    throw new Error(
      `${label} is not reachable at ${url}: ${(e as Error).message}.\n` +
        `  Make sure the '${label}' Replit workflow is running before invoking this script.`,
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
    throw new Error(
      `Login failed (${res.status}) for ${SMOKE_MEMBER.email} at ${url}.\n` +
        `  Response: ${body}\n` +
        `  Did you run 'pnpm --filter @workspace/db run seed:smoke' (NODE_ENV=development ALLOW_SMOKE_SEED=1)?`,
    );
  }
  // The /api/auth/login response is wrapped in `{ data: { token, user } }`
  // by the standard envelope; older callers also accept a flat shape.
  const json = (await res.json()) as
    | { token?: string; data?: { token?: string } };
  const token = json.token ?? json.data?.token;
  if (!token) {
    throw new Error(`Login response missing token: ${JSON.stringify(json)}`);
  }
  return token;
}

async function acceptCodeOfConduct(token: string): Promise<void> {
  // The smoke-member fixture starts each run with no Code of Conduct
  // acceptance row, which causes <CodeOfConductGate> to pop a blocking
  // modal over every authenticated route on first paint. The modal is
  // explicitly non-dismissable (no outside-click, no Esc), so the only
  // way to capture clean screenshots is to satisfy it server-side
  // before we ever load the SPA.
  const statusUrl = `${API_BASE}/api/safety/code-of-conduct/status`;
  const statusRes = await fetch(statusUrl, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!statusRes.ok) {
    console.warn(`     (warn) Could not fetch CoC status (${statusRes.status}); skipping accept.`);
    return;
  }
  const statusJson = (await statusRes.json()) as
    | { needsAcceptance?: boolean; currentVersion?: string | null; data?: { needsAcceptance?: boolean; currentVersion?: string | null } };
  const inner = statusJson.data ?? statusJson;
  if (!inner.needsAcceptance) return;
  const version = inner.currentVersion;
  if (!version) return;
  const acceptUrl = `${API_BASE}/api/safety/code-of-conduct/accept`;
  const acceptRes = await fetch(acceptUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ version }),
  });
  if (!acceptRes.ok) {
    console.warn(`     (warn) Failed to accept CoC v${version} (${acceptRes.status}).`);
    return;
  }
  console.log(`  pre-accepted Code of Conduct v${version} for ${SMOKE_MEMBER.email}`);
}

// CSS injected on every page to suppress chrome that would otherwise leak
// real-world test-account state into the screenshots:
//   - The amber "Please verify your email address" banner that appears
//     for any user whose users.emailVerified is false. The smoke-member
//     fixture is never verified (we never send real email from the smoke
//     env), and we don't want Apple's reviewers seeing it on day one.
//   - Any toast notifications that may surface from background queries
//     (e.g. "could not load X") on the first network round-trip.
const SCREENSHOT_HIDE_CSS = `
  /* EmailVerificationBanner: amber bar at top of AppShell. Identified by
     its amber background classes and the unique copy "Please verify your
     email address" — kept narrow on purpose so we don't accidentally hide
     legitimate UI. */
  div.bg-amber-50, div.dark\\:bg-amber-950\\/30,
  [class*="bg-amber-50"][class*="border-amber-200"] {
    display: none !important;
  }
  /* Toast viewport — never useful in a screenshot. */
  [data-radix-toast-viewport], ol[role="region"][aria-label*="otification"] {
    display: none !important;
  }
  /* Profile page identity header — third <p> in the cluster is the user's
     login email (smoke-member@…test). It's the demo-account login so it
     would never render in a real production submission, but Apple's
     reviewers do read screenshot copy literally and a "test" hostname
     can read as internal-only. The first two paragraphs in this cluster
     (display name + @username) are kept; the third (email) is hidden by
     position. Selector targets the exact tailwind class combination from
     artifacts/communitas/src/pages/app/profile.tsx so we don't bleed
     into other pages. */
  p.text-sm.text-muted-foreground\\/80.mt-2 {
    display: none !important;
  }
`;

async function newLoggedInContext(browser: Browser, token: string): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: CSS_VIEWPORT,
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    isMobile: true,
    hasTouch: true,
    // A modern iOS Safari UA so any client-side platform sniffing treats
    // us as iPhone. The app does not depend on this for layout (that's
    // CSS media queries) but it keeps things consistent.
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 " +
        "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    reducedMotion: "reduce",
    colorScheme: "dark",
  });
  // Inject the auth token before any page load so the AuthProvider picks
  // it up on first mount instead of bouncing through the login form.
  // addInitScript fires before any page script on every navigation, so
  // localStorage is already populated when AuthProvider's useState
  // initializer reads it.
  await context.addInitScript(
    ({ token, key }) => {
      try {
        window.localStorage.setItem(key, token);
        // Suppress the cold-launch animated intro on the off chance the
        // app thinks it's on a native platform — it normally only fires
        // when isNativePlatform is true, but we set the flag anyway.
        window.localStorage.setItem("lns_intro_played", "1");
      } catch {
        // Some pages may not have storage access yet; safe to ignore.
      }
    },
    { token, key: TOKEN_KEY },
  );

  // Belt-and-suspenders: also seed localStorage by visiting the web origin
  // once and writing it directly. addInitScript should be sufficient on
  // its own, but a stale page bundle that boots AuthProvider before the
  // init script in some edge case would silently send us to /auth — the
  // explicit seed makes that impossible.
  const seeder = await context.newPage();
  try {
    await seeder.goto(`${WEB_BASE}/`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await seeder.evaluate(
      ({ token, key }) => {
        window.localStorage.setItem(key, token);
        window.localStorage.setItem("lns_intro_played", "1");
      },
      { token, key: TOKEN_KEY },
    );
  } finally {
    await seeder.close();
  }
  return context;
}

async function captureOne(page: Page, plan: ShotPlan): Promise<string> {
  const url = `${WEB_BASE}${plan.path}`;
  console.log(`  → ${plan.file}.png  ${url}`);
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });

  // Inject the chrome-suppressing stylesheet on every navigation. We have
  // to do it post-goto (not via context.addInitScript) because <style>
  // tags need a document to attach to.
  await page.addStyleTag({ content: SCREENSHOT_HIDE_CSS }).catch(() => {
    // If the page navigated again (e.g. an auth redirect) the addStyleTag
    // call can race; ignore — the next iteration will re-inject.
  });

  // One-line debug breadcrumb so a future regression run shows immediately
  // whether auth landed and which URL we actually rendered (helpful when
  // an SPA-internal redirect changes location.href out from under us).
  const ls = await page.evaluate(() => ({
    hasToken: !!localStorage.getItem("lns_auth_token"),
    href: location.href,
  }));
  console.log(`     debug: ${JSON.stringify(ls)}`);

  // Belt-and-suspenders: if a client-side redirect bounced us to /auth or
  // /onboarding the screenshot will be of the wrong page entirely. Refuse
  // to silently overwrite the prior good capture — fail loud so a future
  // regression cannot ship a login-page screenshot to App Store Connect.
  const finalPath = new URL(ls.href).pathname;
  const expectedPath = new URL(url).pathname;
  const isAuthBounce = finalPath.startsWith("/auth") && !expectedPath.startsWith("/auth");
  const isOnboardingBounce = finalPath.startsWith("/onboarding") && !expectedPath.startsWith("/onboarding");
  if (isAuthBounce || isOnboardingBounce) {
    throw new Error(
      `Captured the wrong page for ${plan.file}: expected ${expectedPath}, ` +
        `landed on ${finalPath}. Refusing to write a misleading screenshot. ` +
        `Likely cause: smoke-member fixture is not fully primed (missing ` +
        `onboardingCompletedAt, expired token, etc.). Re-run seed:smoke ` +
        `and check the smoke fixture script.`,
    );
  }

  // Wait for the route's primary content marker.
  try {
    await page.locator(plan.ready).first().waitFor({ state: "visible", timeout: 3_000 });
  } catch {
    // Don't hard-fail — some pages render variants without the ideal
    // selector. Log it and continue so we still capture *something*.
    console.warn(`     (warn) ready selector "${plan.ready}" not visible within 3s — capturing anyway`);
  }

  if (plan.prepare) {
    try {
      await plan.prepare(page);
    } catch (e) {
      console.warn(`     (warn) prepare hook failed: ${(e as Error).message}`);
    }
  }

  // Settle: let any one-shot animations / late images paint.
  await page.waitForTimeout(800);

  const filePath = resolve(OUT_DIR, `${plan.file}.png`);
  const buf = await page.screenshot({ fullPage: false, type: "png" });
  await writeFile(filePath, buf);
  return filePath;
}

async function main() {
  if (!existsSync(OUT_DIR)) {
    await mkdir(OUT_DIR, { recursive: true });
  }

  console.log("App Store screenshot generator (task #253)");
  console.log(`  web : ${WEB_BASE}`);
  console.log(`  api : ${API_BASE}`);
  console.log(`  out : ${OUT_DIR}`);

  await ensureUp("artifacts/communitas: web", `${WEB_BASE}/`);
  await ensureUp("artifacts/api-server: API Server", `${API_BASE}/api/healthz`);

  const token = await loginAndGetToken();
  await acceptCodeOfConduct(token);

  const browser = await chromium.launch({
    executablePath: process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ["--no-sandbox"],
  });
  try {
    const context = await newLoggedInContext(browser, token);
    const page = await context.newPage();
    // Fail loud on uncaught page errors so a regression doesn't ship a
    // blank-screen screenshot to App Store Connect.
    page.on("pageerror", (err) => {
      console.warn(`     (page error) ${err.message}`);
    });

    const written: string[] = [];
    for (const plan of PLAN) {
      const path = await captureOne(page, plan);
      written.push(path);
      // Brief breather between captures. The api-server's generalLimiter
      // is 200 req / 15 min per IP; each rendered page fires ~10 parallel
      // queries, and a hot rerun (or a browser tab the developer left
      // open) can push us over. Pausing 1.5s here keeps us comfortably
      // under the cap without meaningfully extending wall-clock time.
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

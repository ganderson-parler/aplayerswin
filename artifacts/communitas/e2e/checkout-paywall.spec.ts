/**
 * Regression coverage for task #238 — keep the Subscribe screen
 * (`/checkout?plan=<id>`) clean enough to use as an App Store review
 * screenshot.
 *
 * Background: Apple rejected the paywall screenshot because a red
 * "Could not load the current Code of Conduct" destructive banner was
 * rendered above the Subscribe button on first paint. The underlying
 * cause was fixed by pre-loading the Code of Conduct on mount and
 * surfacing CoC failures as an amber retry prompt next to the agreement
 * checkbox instead of dropping into the destructive errorMsg banner. We
 * never want a future change to silently re-introduce a red banner on
 * the first render of the paywall, because that costs us another App
 * Store review cycle.
 *
 * The spec exercises both the web (Stripe) and the simulated iOS
 * (NativeCheckoutForm) variants of the page since both ship in the App
 * Store screenshot path (web mode is what reviewers see on the
 * marketing site, native mode is what they see inside the iOS build).
 *
 * All API traffic is mocked at the page-route level so the test does
 * not need the api-server, the database, or live Stripe credentials.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const PLAN_ID = 4242;

// Path to the local logo PNG that the page renders in its hero. We
// fulfil the logo image at the route level (see `mockCheckoutApis`)
// so the screenshot assertions get a deterministic, offline-friendly
// pixel buffer instead of whatever the network returns.
const HERE = dirname(fileURLToPath(import.meta.url));
const LOGO_PATH = resolve(HERE, "../public/assets/lns-logo-text.png");
const LOGO_PNG = readFileSync(LOGO_PATH);

const MOCK_PLAN = {
  id: PLAN_ID,
  name: "Brotherhood",
  description: "Build the foundation. Start your transformation.",
  priceMonthly: 2900,
  priceAnnual: 29000,
  features: ["Live calls", "Brotherhood community", "Weekly drops"],
  isFeatured: true,
  isActive: true,
  appleProductIdMonthly: "com.lionsnotsheep.brotherhood.monthly",
  appleProductIdAnnual: "com.lionsnotsheep.brotherhood.annual",
  googleProductIdMonthly: "com.lionsnotsheep.brotherhood.monthly",
  googleProductIdAnnual: "com.lionsnotsheep.brotherhood.annual",
};

const MOCK_COC = {
  version: "2026.04.01",
  body: "<p>Be a lion, not a sheep.</p>",
  publishedAt: "2026-04-01T00:00:00.000Z",
};

const MOCK_TERMS = {
  version: "2026.04.01",
  body: "<p>Terms of Use.</p>",
  publishedAt: "2026-04-01T00:00:00.000Z",
};

const MOCK_PRIVACY = {
  version: "2026.04.01",
  body: "<p>Privacy Policy.</p>",
  publishedAt: "2026-04-01T00:00:00.000Z",
};

function jsonRoute(route: Route, status: number, data: unknown) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify({ data }),
  });
}

/** Stub every API call the Subscribe screen issues on first render so the
 *  test runs without an api-server and never falls through to a real
 *  network. We match by full URL pattern so it covers both the web
 *  (same-origin) and the simulated-native (`VITE_API_URL` /
 *  `members.lionsnotsheepbrotherhood.com`) base URLs. */
async function mockCheckoutApis(page: Page) {
  await page.route("**/api/billing/plans", (route) =>
    jsonRoute(route, 200, [MOCK_PLAN]),
  );
  await page.route("**/api/billing/config", (route) =>
    jsonRoute(route, 200, { connectedAccountId: null }),
  );
  // Generalized legal-document endpoints (task #247). The Subscribe
  // screen pre-fetches the current version of all three documents so
  // their version numbers can be submitted with the registration
  // payload. The shim at /api/safety/code-of-conduct is kept for
  // older mobile bundles but the web `legalApi` client targets the
  // new /api/legal/:kind path.
  await page.route("**/api/legal/coc", (route) =>
    jsonRoute(route, 200, MOCK_COC),
  );
  await page.route("**/api/legal/terms", (route) =>
    jsonRoute(route, 200, MOCK_TERMS),
  );
  await page.route("**/api/legal/privacy", (route) =>
    jsonRoute(route, 200, MOCK_PRIVACY),
  );
  await page.route("**/api/safety/code-of-conduct", (route) =>
    jsonRoute(route, 200, MOCK_COC),
  );
  // The PlatformSettings provider fires this on mount and reads the
  // brand fields off the top level of `data` (see
  // `src/hooks/use-platform-settings.tsx`). Serve a minimal payload in
  // that exact shape so the page doesn't get stuck in a loading state.
  await page.route("**/api/app/settings", (route) =>
    jsonRoute(route, 200, {
      appName: "Lions Not Sheep",
      logoUrl: "",
      primaryColor: "",
      gradientStart: "",
      gradientEnd: "",
      fontFamily: "",
      enabledSections: {},
    }),
  );
  // Stripe.js loads from js.stripe.com and isn't relevant to first paint.
  // Block it so the test doesn't hang waiting on the real CDN if the
  // sandbox has no internet.
  await page.route("https://js.stripe.com/**", (route) => route.abort());
  // Serve the hero logo from a local PNG. In web mode the page asks for
  // `/assets/lns-logo-text.png` (same origin, served by Vite). In
  // simulated-iOS mode it asks for the production members domain
  // (`https://members.lionsnotsheepbrotherhood.com/assets/...`) which
  // would otherwise hit the real network. The wildcard pattern matches
  // both. Serving the same bytes in both cases keeps the pixel-diff
  // baselines stable regardless of network conditions, AND if a future
  // refactor accidentally drops the <img> entirely the screenshot will
  // catch the missing hero — which is exactly the App Store rejection
  // class this regression test is here to prevent.
  await page.route("**/assets/lns-logo-text.png", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: LOGO_PNG,
    }),
  );
}

/** Suppress the Vite dev `runtime-error-plugin` overlay for the
 *  expected, mocked-out failures this spec deliberately introduces, so
 *  the pixel-diff screenshot doesn't capture a runtime-error modal.
 *  The plugin (`@replit/vite-plugin-runtime-error-modal`) attaches
 *  global `error` / `unhandledrejection` listeners that pipe errors
 *  back through HMR to render an overlay. We register our own listeners
 *  FIRST with `capture: true` and `stopImmediatePropagation()`, but
 *  ONLY for events whose message/reason matches a known-expected
 *  pattern. Anything else (a real bug introduced by a future refactor,
 *  an unexpected throw, etc.) still propagates to the overlay so the
 *  next failed snapshot has a visible reason inside the captured PNG. */
async function suppressViteErrorOverlay(page: Page) {
  await page.addInitScript(() => {
    // Known-expected first-paint failures inside this spec:
    //   - "Failed to load Stripe.js" — `mockCheckoutApis` aborts
    //     `https://js.stripe.com/**` because we don't want to hit the
    //     real CDN; loadStripe() rejects with this message.
    //   - "<Plugin> plugin is not implemented on ios" — the Capacitor
    //     `CapacitorCustomPlatform` shim used to simulate iOS in
    //     headless Chromium has no native bridge, so any plugin (e.g.
    //     `Keyboard`, `StatusBar`) called on first paint throws this.
    //     These are inherent to the test setup, not regressions.
    const isExpected = (text: unknown) =>
      typeof text === "string" &&
      (/stripe/i.test(text) || /plugin is not implemented/i.test(text));

    window.addEventListener(
      "error",
      (evt) => {
        if (isExpected(evt.message) || isExpected(evt.error?.message)) {
          evt.stopImmediatePropagation();
        }
      },
      true,
    );
    window.addEventListener(
      "unhandledrejection",
      (evt) => {
        const reason = evt.reason as { message?: unknown } | string | null | undefined;
        const message = typeof reason === "string" ? reason : reason?.message;
        if (isExpected(message)) {
          evt.stopImmediatePropagation();
          evt.preventDefault();
        }
      },
      true,
    );
  });
}

/** Wait for fonts to load and any first-paint animations to settle so
 *  the screenshot is byte-stable. We rely on the `animations: "disabled"`
 *  default on `toHaveScreenshot()` to freeze CSS animations, but we
 *  still need to make sure web fonts have rendered before we capture.
 *  Native-mode specs use `skipBrandIntro()` to opt out of the
 *  AnimatedIntro brand splash entirely, so we no longer need to wait
 *  for it to detach here. */
async function waitForStableFirstPaint(page: Page) {
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
  });
}

/** Tell the app to skip the AnimatedIntro brand splash. Reads
 *  `window.__SKIP_INTRO__` at boot in `src/components/intro/intro-state.ts`,
 *  so this MUST be installed via `addInitScript` before `page.goto`.
 *  Native-mode e2e tests (simulated iOS / Android) should call this so
 *  they don't sit through ~2.6s of brand animation per run. */
async function skipBrandIntro(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __SKIP_INTRO__: boolean }).__SKIP_INTRO__ = true;
  });
}

/** Locator for any "destructive / red" banner on the screen. We
 *  deliberately match the destructive-styled errorMsg banner and any
 *  historic destructive copy that would block an App Store
 *  screenshot. The amber retry banner was removed (task #247) — the
 *  bundled-fallback variant of `legalApi.getWithFallback` means there
 *  is no longer a failure mode where the page renders but the
 *  agreement checkbox is unusable. */
function destructiveBanners(page: Page) {
  return page.locator(
    [
      // The errorMsg banner in CheckoutForm + NativeCheckoutForm.
      'div[role="alert"].text-destructive',
      // Defensive: any role=alert containing the historic CoC error copy.
      'div[role="alert"]:has-text("Could not load the current Code of Conduct")',
      'div[role="alert"]:has-text("couldn\'t load the current Code of Conduct")',
    ].join(", "),
  );
}

test.describe("Subscribe screen — App Store review screenshot regression", () => {
  test.beforeEach(async ({ page }) => {
    await suppressViteErrorOverlay(page);
    await mockCheckoutApis(page);
  });

  test("web mode renders the Stripe paywall without a destructive banner", async ({ page }) => {
    // Pin the viewport so the pixel-diff snapshot is reproducible across
    // local dev (where Playwright might inherit the host window size)
    // and CI (Ubuntu runner). 1280x720 is the same default the
    // `Desktop Chrome` device descriptor uses.
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.goto(`/checkout?plan=${PLAN_ID}`);

    // The Subscribe button is the canonical "page is interactive"
    // signal in web mode. Wait on it first so we don't race the form
    // mount.
    const subscribeBtn = page.getByRole("button", { name: /Become a Lion/i });
    await expect(subscribeBtn).toBeVisible();

    // Exact button copy keeps the App Store screenshot consistent.
    await expect(subscribeBtn).toHaveText(/Become a Lion\s+—\s+\$29\/mo/);

    // The whole point of this regression test: nothing red on first
    // paint of the paywall.
    await expect(destructiveBanners(page)).toHaveCount(0);

    // Pixel-diff the first viewport against the committed baseline. This
    // catches silent visual regressions that the targeted assertions
    // above miss — e.g. a hero image going missing, the price text
    // overflowing the value sidebar, the agreement checkbox being
    // clipped, or a future restyle that crashes the layout above the
    // fold. Refresh with `pnpm --filter @workspace/communitas run e2e
    // -- --update-snapshots` after intentional design changes.
    await waitForStableFirstPaint(page);
    await expect(page).toHaveScreenshot("paywall-web.png", {
      fullPage: false,
    });
  });

  test("simulated iOS mode renders cleanly and enables the agreement checkbox", async ({ page }) => {
    // Capacitor's getPlatform() picks `CapacitorCustomPlatform.name`
    // when present, which lets us flip the page into its native
    // (NativeCheckoutForm) branch without running the real Capacitor
    // bridge. Must run via addInitScript so it lands BEFORE
    // capacitor.ts evaluates `Capacitor.getPlatform()` at module load.
    await page.addInitScript(() => {
      (window as unknown as { CapacitorCustomPlatform: { name: string } }).CapacitorCustomPlatform = {
        name: "ios",
      };
    });

    // Skip the ~2.6s AnimatedIntro brand splash that mounts on
    // `isNativePlatform === true`. The splash is not what this spec is
    // exercising, and waiting for it to detach added meaningful
    // wall-clock time to every run. See
    // `src/components/intro/intro-state.ts` for the escape hatch.
    await skipBrandIntro(page);

    // Use an iPhone-sized viewport so the pixel-diff snapshot reflects
    // what an App Store reviewer actually sees inside the iOS build.
    // 390x844 matches the iPhone 14 / 15 portrait viewport that the
    // App Store screenshot is captured on.
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto(`/checkout?plan=${PLAN_ID}`);

    const subscribeBtn = page.getByRole("button", { name: /Subscribe\s+—/ });
    await expect(subscribeBtn).toBeVisible();

    // Native uses store-managed copy ("Subscribe — $29/mo"), unlike the
    // web ("Become a Lion") copy. Locking this avoids accidentally
    // shipping the wrong label in the App Store screenshot.
    await expect(subscribeBtn).toHaveText(/Subscribe\s+—\s+\$29\/mo/);

    // The "Subscribe via App Store" header must be present so the
    // paywall communicates Apple-managed billing per App Review 3.1.1.
    await expect(page.getByText(/Subscribe via App Store/i)).toBeVisible();

    // Once the legal documents have loaded, the agreement checkbox
    // must be enabled. It starts disabled until the bundled-fallback
    // legal fetches resolve and the version state is populated.
    const checkbox = page.getByTestId("checkbox-agree-terms");
    await expect(checkbox).toBeVisible();
    await expect(checkbox).toBeEnabled();

    // No red errorMsg banner and no historic "Could not load the
    // current Code of Conduct" copy.
    await expect(destructiveBanners(page)).toHaveCount(0);

    // Pixel-diff the first viewport (above-the-fold) of the simulated
    // iOS paywall. Same intent as the web baseline above: catch silent
    // layout regressions — overflowing price, clipped checkbox,
    // missing logo — before the App Store does.
    await waitForStableFirstPaint(page);
    await expect(page).toHaveScreenshot("paywall-ios.png", {
      fullPage: false,
    });
  });
});

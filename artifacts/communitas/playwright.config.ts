import { defineConfig, devices } from "@playwright/test";

const PORT = process.env.E2E_PORT || process.env.PORT || "5173";
const HOST = process.env.E2E_HOST || "127.0.0.1";
const BASE_URL = process.env.E2E_BASE_URL || `http://${HOST}:${PORT}`;
const REUSE_SERVER = process.env.E2E_REUSE_SERVER === "1";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
    // Pixel-diff config for the App Store paywall screenshot regression
    // (task #242). `toHaveScreenshot()` runs in `checkout-paywall.spec.ts`
    // against committed baselines under `e2e/__snapshots__/`. The
    // `maxDiffPixelRatio` budget tolerates small font/antialiasing
    // differences across machines (Linux dev box vs CI Ubuntu runner)
    // while still catching real regressions like a missing hero image,
    // overflowing price text, or a clipped agreement checkbox.
    toHaveScreenshot: {
      animations: "disabled",
      caret: "hide",
      scale: "css",
      maxDiffPixelRatio: 0.02,
      threshold: 0.2,
    },
  },
  // Keep all visual baselines in one place so they're easy to find,
  // review in PRs, and refresh with `pnpm run e2e -- --update-snapshots`.
  snapshotPathTemplate: "{testDir}/__snapshots__/{testFilePath}/{arg}{ext}",
  reporter: process.env.CI
    ? [["github"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    permissions: ["microphone", "clipboard-read", "clipboard-write"],
    launchOptions: {
      // On Replit, Nix provides a pre-built Chromium with all the right
      // shared libraries already on `LD_LIBRARY_PATH`, exposed via
      // `REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE`. The Playwright-bundled
      // chrome-headless-shell crashes on this distro because libgbm /
      // libglib aren't on the loader path. Honour the env var when it's
      // set so local snapshot generation works without a custom
      // `replit.nix`. CI keeps using the bundled browser as before.
      executablePath: process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      // Fake a microphone with synthetic audio so the VoiceRecorder can
      // call getUserMedia() in headless Chromium without a real mic.
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
      ],
    },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: REUSE_SERVER
    ? undefined
    : {
        // Boots the same `vite` dev server the Replit `web` workflow uses.
        // We assume the api-server workflow is already running (started by
        // CI's `pnpm --filter @workspace/api-server run dev` step) and that
        // the smoke fixtures have been seeded.
        command: "pnpm run dev",
        url: BASE_URL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: {
          // The checkout/paywall regression spec (checkout-paywall.spec.ts)
          // needs Stripe to be "configured" so the page renders the form
          // instead of the "Payment Not Available" fallback. We never
          // actually call out to Stripe — js.stripe.com is blocked at the
          // route level inside the spec — so a dummy publishable key is
          // enough to unblock first paint of the Subscribe form.
          VITE_STRIPE_PUBLISHABLE_KEY:
            process.env.VITE_STRIPE_PUBLISHABLE_KEY || "pk_test_paywall_e2e_dummy",
        },
      },
});

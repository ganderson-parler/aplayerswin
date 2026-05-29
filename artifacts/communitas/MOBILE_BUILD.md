# iOS / Mac Build

## Required: VITE_API_URL is baked in at compile time

`VITE_API_URL` is a **build-time** environment variable. It is embedded into the JavaScript bundle when `build:mobile` runs, and `getApiBaseUrl()` on native iOS reads it to know which server to call. **Web is unaffected** — it uses `window.location.origin` at runtime. iOS uses only the compiled-in value.

The `build:mobile` script already defaults this to `https://den.lionsnotsheepden.com`:

```bash
# Default — points at production (correct for App Store / TestFlight builds)
pnpm --filter @workspace/communitas run cap:sync
```

If you need to point a test build at a different server (staging, dev preview, etc.), override it explicitly:

```bash
# Override for a staging / dev server
VITE_API_URL=https://your-dev-url.replit.dev pnpm --filter @workspace/communitas run cap:sync
```

**Important:** Any time the API URL changes, you must rebuild the bundle (`cap:sync`) and reinstall the app on the device. There is no runtime way to change the URL after the bundle is compiled.

---

## RevenueCat IAP — Environment Variables (baked in at build time)

Like `VITE_API_URL`, the RevenueCat public SDK keys are **build-time** variables baked into the JS bundle by Vite. They are not runtime-configurable.

| Variable | Platform |
|---|---|
| `VITE_REVENUECAT_IOS_API_KEY` | iOS native builds |
| `VITE_REVENUECAT_ANDROID_API_KEY` | Android native builds |
| `VITE_REVENUECAT_TEST_API_KEY` | Web/browser fallback only — never used in native builds |

These must be set in Replit Secrets before running `cap:release:ios` or `cap:sync`. The same public key works for both Apple Sandbox (TestFlight) and App Store production — do not use different keys for environments. RevenueCat detects the receipt environment automatically.

The `REVENUECAT_SECRET_API_KEY` and `REVENUECAT_PROJECT_ID` are **server-side only** (used by the API server, never baked into the mobile bundle).

For full IAP implementation details, gotchas, and the 10-step purchase flow, see `docs/08-INTEGRATION_PLAYBOOK.md` → "RevenueCat IAP".

---

## One-shot build for Xcode / TestFlight

From the repo root, on a Mac with Xcode installed:

```bash
pnpm --filter @workspace/communitas run cap:sync
```

That runs `build:mobile` (which sets `VITE_API_URL`, `VITE_COMMIT_SHA`, and other build-time vars) then runs `npx cap sync` to push the web bundle into the iOS and Android Capacitor projects.

After the sync, open Xcode. This project uses Swift Package Manager (the `CapApp-SPM` folder), **not** CocoaPods, so there is no `.xcworkspace` — open the `.xcodeproj` directly:

```bash
cd artifacts/communitas/ios/App && open App.xcodeproj
```

Or, equivalent and pnpm-aware:

```bash
pnpm --filter @workspace/communitas run cap:open:ios
```

The first launch takes 30–60 seconds while Xcode resolves the Swift Package Manager dependencies (Capacitor core, CapApp-SPM, plugin packages). Wait for the activity indicator in the top bar to stop before clicking Build or Archive.

Bump `CURRENT_PROJECT_VERSION` (the build number) in both the Debug and Release configurations of the App target before archiving for TestFlight.

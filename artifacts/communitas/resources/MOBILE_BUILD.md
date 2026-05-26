# Lions Not Sheep — Mobile Build Guide

## Prerequisites

- **macOS** with Xcode installed (for iOS builds)
- **Android Studio** with SDK (for Android builds)
- **Node.js** and **pnpm** installed locally

## Initial Setup (One-Time)

### 1. Clone the repo and install dependencies

```bash
pnpm install
```

### 2. Add native platforms

```bash
cd artifacts/communitas
pnpm run cap:add:ios
pnpm run cap:add:android
```

### 3. Configure Push Notifications

**Android (FCM):**
1. Create a Firebase project at https://console.firebase.google.com
2. Add an Android app with package name `com.lionsnotsheep.brotherhood`
3. Download `google-services.json` → place in `android/app/`
4. Set `FIREBASE_SERVICE_ACCOUNT` env var on API server with Firebase Admin SDK JSON

**iOS (APNs):**
1. In Apple Developer portal → Keys, create an APNs Auth Key (.p8)
2. Note the Key ID and your Team ID
3. Set these env vars on the API server:
   - `APNS_KEY` — Base64-encoded contents of the .p8 file
   - `APNS_KEY_ID` — The Key ID from Apple
   - `APNS_TEAM_ID` — Your Apple Developer Team ID
   - `APNS_PRODUCTION` — Set to `true` for App Store / TestFlight builds; omit for development

iOS uses direct APNs delivery (HTTP/2). Android uses FCM via Firebase Admin SDK.
The `@capacitor/push-notifications` plugin returns APNs device tokens on iOS and FCM tokens on Android — the server handles each platform's token type with the correct transport.

### 4. Configure RevenueCat In-App Purchases

The iOS and Android IAP flows use the RevenueCat Capacitor SDK (`@revenuecat/purchases-capacitor`). `cordova-plugin-purchase` has been fully removed.

**Before archiving a build you must:**

1. **Verify the RevenueCat project is configured** — ensure the `proj0d4a625a` project in your RevenueCat dashboard has the correct iOS App ID (`app06cee33000`) and the `com.lionsnotsheep.den.membership.monthly` product is attached to the `membership` entitlement.

2. **Set the VITE_ env vars** — the Replit secrets `VITE_REVENUECAT_IOS_API_KEY`, `VITE_REVENUECAT_ANDROID_API_KEY`, and `VITE_REVENUECAT_TEST_API_KEY` are already set. They are baked into the JS bundle at build time by `cap:sync`.

3. **Run `cap:sync` before archiving** — this pulls the `PurchasesCapacitor` CocoaPod and rebuilds the web bundle with the correct API keys.

**How the SDK is initialized:**
- On every app launch, `initRevenueCat()` is called in `App.tsx` via `<RcSetup />`.
- After login, `initRevenueCat(userId)` is called again to identify the customer — this calls `Purchases.logIn(String(userId))`, which must match the `rcAppUserId()` on the server.
- The purchase flow (`checkout.tsx`) calls `Purchases.getOfferings()` → `Purchases.purchasePackage()` → `POST /api/billing/iap/revenuecat/verify` to activate the subscription.
- Restore purchases (`iap-restore.ts`) calls `Purchases.restorePurchases()` → verifies with the backend if a membership entitlement is active.

**Webhook (server-side events):**
RevenueCat sends renewal / cancellation / expiration events to:
```
https://den.lionsnotsheepden.com/api/billing/iap/revenuecat/webhook
```
with `Authorization: Bearer <REVENUECAT_WEBHOOK_SECRET>`. Configure this URL in RevenueCat dashboard → Project Settings → Webhooks.

### 5. Configure Biometric Authentication

**iOS (Face ID / Touch ID):**

After running `cap:add:ios`, add the Face ID usage description to `ios/App/App/Info.plist`:

```xml
<key>NSFaceIDUsageDescription</key>
<string>Use Face ID to sign in to your account quickly and securely.</string>
```

Touch ID works automatically on supported devices — no additional configuration needed.

**Android (Fingerprint / Face):**

After running `cap:add:android`, add the biometric permission to `android/app/src/main/AndroidManifest.xml`:

```xml
<uses-permission android:name="android.permission.USE_BIOMETRIC" />
```

The `@capgo/capacitor-native-biometric` plugin (Capacitor 8 compatible) handles the secure credential storage (iOS Keychain / Android Keystore) and biometric verification prompt automatically.

### 5. Generate App Icons and Splash Screens

`@capacitor/assets` is installed as a dev dependency in `artifacts/communitas`. To regenerate every iOS and Android icon/splash variant from the two source images in this directory, run:

```bash
pnpm --filter @workspace/communitas run cap:assets
```

That script wraps `npx @capacitor/assets generate` with the correct dark background color (`#111111`) for both light and dark appearances. It writes:

- `ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png` (+ matching `Contents.json`)
- `ios/App/App/Assets.xcassets/Splash.imageset/Default@{1,2,3}x~universal~anyany{,-dark}.png` (+ matching `Contents.json`)
- `android/app/src/main/res/mipmap-*/ic_launcher*.png` and `drawable*/splash.png`

`LaunchScreen.storyboard` references the `Splash` imageset by name, so it picks up the new contents automatically — no storyboard edits needed.

**After regenerating, delete any leftover default Capacitor files** in `Splash.imageset/` (e.g. `splash-2732x2732*.png`). The generator does not remove old, unreferenced files, and they will bloat the app bundle.

Source files (already included in this directory):
- `icon.png` — **1024×1024** app icon. Should fill the canvas (no transparent border) — iOS rounds the corners automatically.
- `splash.png` — **2732×2732** splash screen. Should be self-contained — its own background fills the screen, with the logo centered in the safe area (the inner ~1000×1000 region is what's visible on most phones).

Re-run `cap:assets` any time the brand artwork changes (e.g. for The Den re-skin: drop the new `icon.png` + `splash.png` into `resources/` and run the script).

#### Static splash design notes

`resources/splash.png` is a 2732×2732 dark canvas (`#111111` with a subtle radial vignette and a soft red center glow) with the LIONS NOT SHEEP / THE BROTHERHOOD wordmark in white, sized to fit inside the iPhone "safe area" (the central ~1100px × 1100px region that survives the universal-anyany crop on portrait devices). Keep the wordmark inside that safe square — anything wider than ~1200px will be clipped on iPhone in portrait. The previous splash is preserved as `resources/splash.previous.png` for reference.

#### Animated cold-launch intro

In addition to the static native splash, the app plays a short (~2.2s) animated React intro on cold launch only (native platform only). It:
- Renders `src/components/intro/AnimatedIntro.tsx` (code-split via `React.lazy`) as a full-screen overlay above the app
- Hides the Capacitor native splash on its first paint, so the user sees a continuous wordmark from native splash → animated intro → app, with no flash of black
- Uses transform/opacity-only animations (60fps on older iPhones)
- Respects `prefers-reduced-motion` (shorter, opacity-only fade)
- Plays once per app process via a module-level flag in `src/components/intro/intro-state.ts` — does **not** play again on tab switches, foreground/background cycles, or in-app navigation

To swap the wordmark for a different brand, replace `src/assets/intro-wordmark.png` (white-on-transparent PNG, any size; the component sizes it via CSS).

> **Note on `sharp`:** `@capacitor/assets` depends on `sharp` for image processing. The repo pins `sharp@^0.33.x` via a pnpm override in the root `package.json` because the older sharp 0.32 (which `@capacitor/assets` 3.x ships with by default) requires a build-script download that pnpm 10 silently skips. The override is required — do not remove it.

## Mac Developer Setup & Troubleshooting

This section captures hard-won lessons from getting the first iOS Archive working on macOS. Follow it for any new Mac contributor or when cloning this repo for a second app (e.g. The Den).

### Required Versions
- **Node 22 LTS** via nvm — `nvm install 22 && nvm use 22`. Capacitor 8 needs Node 22+. Node 25 breaks Rollup; Node 20 is too old.
- **pnpm 10.x** — `npm i -g pnpm`
- **Xcode 15+** with Command Line Tools
- macOS Sonoma or newer

### First-Time Clone Flow
```bash
git clone <repo>
cd <repo>
pnpm install
VITE_API_URL=https://den.lionsnotsheepden.com pnpm --filter @workspace/communitas run cap:sync
pnpm --filter @workspace/communitas exec cap open ios
```

> **`VITE_API_URL` is required** for every mobile build. It is baked into the JS bundle at build time. If you forget it, the app falls back to a default and may hit the wrong host. Always prefix `cap:sync` with this env var.

In Xcode: select your Apple Developer Team in Signing & Capabilities → set destination to "Any iOS Device (arm64)" → File → Packages → Reset Package Caches → Product → Archive.

### Why pnpm + native binaries gets weird (and how we fixed it)

Vite, Rollup, esbuild, lightningcss, and `@tailwindcss/oxide` all ship platform-specific native binaries as **optional dependencies**. pnpm 10 has a known bug where it inconsistently honors `.npmrc` `supported-architectures` settings, leading to errors like:

- `Cannot find module @rollup/rollup-darwin-arm64`
- `Cannot find module '../lightningcss.darwin-arm64.node'`
- `Cannot find native binding` (tailwindcss/oxide)
- `Host version "0.27.3" does not match binary version "0.27.7"` (esbuild — needs **exact** version match)

**The fix in this repo:** root `package.json` lists every needed binary explicitly under `optionalDependencies`. The lockfile then reliably installs them on every clone, on every platform. If a build adds a new native-binary package, add its `darwin-arm64`, `darwin-x64`, `linux-x64-gnu`, and `linux-arm64-gnu` variants to the same block — and **pin esbuild binaries to the exact version** of the host esbuild package (check `pnpm-lock.yaml` for the exact version).

### SPM Package Resolution Errors in Xcode

If Archive fails with **"Missing package product 'CapApp-SPM'"** or **"Package resolution errors must be fixed"**, run this from terminal first to get the real error (Xcode hides it):

```bash
cd artifacts/communitas/ios/App
xcodebuild -resolvePackageDependencies -scheme App
```

Common root causes and fixes:

1. **`Failed to resolve dependencies ... 'capacitor-swift-pm' 7.0.0..<8.0.0 ... 8.3.0..<9.0.0`** — A Capacitor plugin is on the wrong major. All plugins must match the Capacitor major (currently 8). Bump the offending plugin in `artifacts/communitas/package.json`. We hit this with `@capawesome/capacitor-file-picker@7.x` → bumped to `^8.0.0`.

2. **RevenueCat `PurchasesCapacitor` pod missing after sync** — `cap sync` pulls the `PurchasesCapacitor` pod from the `.podspec` bundled with `@revenuecat/purchases-capacitor`. If SPM or Xcode can't find it, re-run `pnpm --filter @workspace/communitas run cap:sync` and then do `File → Packages → Reset Package Caches` in Xcode before archiving. The `cordova-plugin-purchase` dependency has been fully removed; any stale `CordovaPluginPurchase` references in the Xcode project should be cleaned by a fresh `cap sync`.

3. **Stale Xcode SPM cache** after fixing other issues:
   ```bash
   rm -rf ~/Library/Developer/Xcode/DerivedData
   rm -rf ~/Library/Caches/org.swift.swiftpm
   rm -rf ~/Library/org.swift.swiftpm
   rm -rf artifacts/communitas/ios/App/.swiftpm
   ```
   Then in Xcode: File → Packages → Reset Package Caches → Product → Clean Build Folder → Archive.

### If you accidentally run `pnpm add` on your Mac

`git pull` will then abort with "Your local changes would be overwritten." Discard your local lockfile/package.json changes and re-pull:
```bash
git checkout -- package.json pnpm-lock.yaml
git pull
pnpm install
```

The repo's lockfile is the source of truth. Local `pnpm add` for native binaries is no longer needed — they're declared in root `package.json`.

## Building

### Build the web app and sync to native projects

```bash
pnpm run cap:sync
```

### Open in IDE

```bash
# iOS
pnpm run cap:open:ios

# Android
pnpm run cap:open:android
```

### iOS Release Build — one-command pre-archive step

After pushing your changes to GitHub (`git push origin main`), run this on your Mac:

```bash
pnpm --filter @workspace/communitas run cap:release:ios
```

That single command:
1. **Validates git is current** — checks for uncommitted changes and confirms the local branch matches `origin`. Exits immediately (writes nothing) if anything is stale.
2. **Bumps the Xcode build number** — runs `cap:bump:ios` to atomically increment `CURRENT_PROJECT_VERSION` in both the Debug and Release configs and prepend a row to the version history table below.
3. **Syncs the web bundle** — runs `cap:sync` (with `VITE_API_URL` defaulting to production) to build the JS bundle and push it into the native iOS project.

**The build number increment is your staleness signal.** When you open Xcode after this script, the build number in the project settings should reflect the new value. If it doesn't, the sync didn't apply — debug before archiving.

After the script finishes:

1. Open Xcode: `pnpm --filter @workspace/communitas run cap:open:ios`
2. Select **Any iOS Device (arm64)** as the destination
3. Confirm the build number incremented
4. **Product → Archive → Distribute App → App Store Connect → Upload**

### iOS version history

`MARKETING_VERSION` (the user-facing 1.0) and `CURRENT_PROJECT_VERSION` (the
build number) live in `ios/App/App.xcodeproj/project.pbxproj` under both the
Debug and Release configs. Apple requires the build number to strictly
increase with each upload to App Store Connect, even within the same marketing
version. Bump it any time you re-archive after a code change — including
asset-only changes like the App Icon.

| Marketing | Build | Date       | Notes                                                                 |
|-----------|-------|------------|-----------------------------------------------------------------------|
| 1.0       | 22    | 2026-05-25 | TODO: describe this build                                             |
| 1.0       | 19    | 2026-05-25 | TODO: describe this build                                             |
| 1.0       | 18    | 2026-05-25 | TODO: describe this build                                             |
| 1.0       | 17    | 2026-05-25 | TODO: describe this build                                             |
| 1.0       | 16    | 2026-05-25 | TODO: describe this build                                             |
| 1.0       | 15    | 2026-05-25 | TODO: describe this build                                             |
| 1.0       | 14    | 2026-05-25 | TODO: describe this build                                             |
| 1.0       | 13    | 2026-05-25 | TODO: describe this build                                             |
| 1.0       | 12    | 2026-05-25 | TODO: describe this build                                             |
| 1.0       | 11    | 2026-05-25 | TODO: describe this build                                             |
| 1.0       | 10    | 2026-05-25 | TODO: describe this build                                             |
| 1.0       | 9     | 2026-05-24 | TODO: describe this build                                             |
| 1.0       | 8     | 2026-05-24 | TODO: describe this build                                             |
| 1.0       | 5     | 2026-05-23 | TODO: describe this build                                             |
| 1.0       | 4     | 2026-05-23 | Biometric auto-login suppressed after voluntary logout; admin redirect cleanup; image cropping fixes. |
| 1.0       | 3     | 2026-05-23 | TODO: describe this build                                             |
| 1.0       | 2     | 2026-05-23 | TODO: describe this build                                             |
| 1.0       | 1     | 2026-05-23 | Initial App Store Connect upload (Den — fresh build sequence).        |

To bump, run the one-command script:

```bash
pnpm --filter @workspace/communitas run cap:bump:ios
```

It reads the current `CURRENT_PROJECT_VERSION` from `project.pbxproj`,
increments both the Debug and Release configs by 1 atomically (refusing
to run if the two configs disagree), and prepends a new row to the table
above with today's date and a `TODO: describe this build` placeholder.
Replace the placeholder with a real note before committing, then
`cap:sync` → `cap open ios` → Archive → Upload as usual.

If you ever need to do it by hand (e.g. on a machine without Node), the
equivalent raw edit is:

```bash
# From repo root, e.g. 44 → 45 — edit BOTH the Debug and Release lines:
sed -i '' 's/CURRENT_PROJECT_VERSION = 44;/CURRENT_PROJECT_VERSION = 45;/g' \
  artifacts/communitas/ios/App/App.xcodeproj/project.pbxproj
```

(Drop the `''` after `-i` on Linux.) Then re-archive in Xcode and add a
row to the table above by hand. Prefer the script — the manual flow is
the foot-gun the script exists to remove.

#### Re-archive to refresh the App Store Connect icon

App Store Connect pulls the marketing icon from the IPA of the most recently
processed build. If the icon you see in App Store Connect is stale (or
missing), the fix is **not** to re-upload the icon file by itself — you
have to bump the build number, archive, and upload a fresh IPA so the new
icon gets baked into it.

On your Mac, in this order:

```bash
# 1. From repo root, sync the latest web bundle into ios/App/.
#    (Equivalent to `npx cap sync ios` run from artifacts/communitas/.)
VITE_API_URL=https://den.lionsnotsheepden.com \
  pnpm --filter @workspace/communitas run cap:sync

# 2. Open the Xcode project.
#    (Equivalent to `npx cap open ios` run from artifacts/communitas/.)
pnpm --filter @workspace/communitas exec cap open ios
```

In Xcode:

1. Select **Any iOS Device (arm64)** as the destination (top bar).
2. **Product → Archive** (takes 1–3 minutes).
3. When the Organizer opens, pick the new archive → **Distribute App** →
   **App Store Connect** → **Upload** → use automatic signing → Upload.
4. Wait ~10 minutes. App Store Connect processes the IPA, extracts the
   marketing icon, and the new icon then appears under
   **App Store Connect → My Apps → Lions Not Sheep Brotherhood →
   1.0 Prepare for Submission → App Information** and on the build row
   under **TestFlight → iOS Builds**.

> **Where to look — `developer.apple.com` vs `appstoreconnect.apple.com`:**
> the icon never appears on `developer.apple.com` (that portal is for
> certificates, identifiers, and provisioning profiles only — it shows
> the bundle id but no artwork). The marketing icon lives on
> `appstoreconnect.apple.com → My Apps → Lions Not Sheep Brotherhood`.
> If you're checking the wrong portal you'll think the icon never made
> it; it did.

If the icon is still missing 30 minutes after upload, check the build's
**Activity** tab on App Store Connect for processing errors (most
commonly: the icon PNG had an alpha channel, which is rejected silently
on older Xcode versions). The icon at
`ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png` is
already verified 1024×1024, 8-bit RGB, no alpha — leave it alone unless
you're rebranding.

### Pre-TestFlight Smoke Test

Before every TestFlight upload, run the scripted iOS simulator smoke loop. It catches WebView-only regressions (safe-area, 100dvh, freezes, blank screens) that web e2e in the dev preview cannot — exactly the class of bug that produced the DM black-screen issue Greg had to find by hand.

**One-time setup (Mac):**

```bash
# Install Maestro (https://maestro.mobile.dev)
curl -Ls "https://get.maestro.mobile.dev" | bash
# Make sure ~/.maestro/bin is on your PATH (the installer prints the snippet)
maestro --version
```

**Run it:**

```bash
pnpm --filter @workspace/communitas run cap:smoke:ios
```

That single command:
1. Boots an iPhone simulator (default `iPhone 15` — override with `SIMULATOR="iPhone 15 Pro"`).
2. Builds the web bundle with `VITE_API_URL` (default: `http://localhost:5000` — override with `API_URL=...` to point at a staging API). The script refuses to seed against production unless `SMOKE_ALLOW_PROD=1` is set, on top of the seed script's own non-production guards.
3. Compiles the iOS app for the simulator with `xcodebuild` and installs the `.app`.
4. Runs `pnpm --filter @workspace/db run seed:smoke` against `$DATABASE_URL` to upsert dedicated **smoke-only** fixtures. The seed only ever writes to `*@lionsnotsheep.test` accounts (RFC 2606 reserved TLD — never collides with real users) and refuses to run unless `NODE_ENV != "production"` and `ALLOW_SMOKE_SEED=1` are both set (the runner script sets both for you).
5. Drives the Maestro flow at `artifacts/communitas/maestro/smoke.yaml`, which:
   - Logs in as `smoke-member@lionsnotsheep.test` / `smoke!member!2026`
   - Taps every bottom tab: Home → Map → Directory (via More) → Messages
   - Asserts each destination renders content (no blank WebView, no error overlay)
   - Opens the seeded DM with "Smoke Admin", types `smoke test ping`, sends it, and confirms it appears in the thread
   - Visits Profile via the More sheet and exits cleanly

If any step fails — blank screen, frozen WebView, missing tab, message that never sends — Maestro prints the failing step and a screenshot path under `~/.maestro/tests/`. Fix it before archiving.

**Required env vars:**

- `DATABASE_URL` — the same Postgres URL the api-server at `$API_URL` is reading. The smoke script runs `pnpm --filter @workspace/db run seed:smoke` against it to upsert the smoke-only fixtures. The runner sets `NODE_ENV=development` and `ALLOW_SMOKE_SEED=1` for the seed step itself.

**Useful flags:**

- `SKIP_BUILD=1 pnpm --filter @workspace/communitas run cap:smoke:ios` — reuse the last compiled `.app` (re-runs only the Maestro flow; ~10s instead of a full minute).
- `SKIP_SEED=1 ...` — skip the seed step (use when the smoke fixtures are already present in your DB, or when running against a DB you don't want to write to at all).
- `SIMULATOR="iPhone 15 Pro" ...` — pick a different simulator device.
- `API_URL=https://staging.example.com ...` — point at a staging api-server. The runner refuses to point at the production host unless `SMOKE_ALLOW_PROD=1` is also set, and the seed script itself refuses to run with `NODE_ENV=production`.

**CI: GitHub Action (`.github/workflows/ios-smoke.yml`).** The smoke loop runs automatically on `macos-latest` for every push and PR to the `ios-build` branch that touches `artifacts/communitas/ios/**`, `artifacts/communitas/src/**`, the Maestro flow, the smoke runner, the api-server, or the db package. The job:

1. Installs Node 22 + pnpm 10 and runs `pnpm install --frozen-lockfile` (with the pnpm store cached across runs).
2. Installs PostgreSQL 16 via Homebrew, creates a throwaway `communitas_smoke` database, and runs `pnpm --filter @workspace/db run migrate` against it.
3. Installs the Maestro CLI from `https://get.maestro.mobile.dev`.
4. Boots the `iPhone 15` simulator with `xcrun simctl`.
5. Builds and starts the api-server in the background on `http://localhost:5000`, pointed at the smoke database.
6. Runs `pnpm --filter @workspace/communitas run cap:smoke:ios` — same one-command flow developers run on their Macs.
7. On failure, uploads `~/.maestro/tests/` (Maestro screenshots + logs), a final simulator screenshot, and the api-server log as a build artifact named `ios-smoke-failure-<run-id>` (retained 14 days).

To make the job a hard merge gate, add **Settings → Branches → Branch protection rules** for `ios-build` and require the `iPhone simulator smoke` check to pass before merging. The status badge for the workflow is:

```markdown
![iOS Smoke](https://github.com/<org>/<repo>/actions/workflows/ios-smoke.yml/badge.svg?branch=ios-build)
```

**Smoke-only fixtures the flow depends on** (see `lib/db/src/seed-smoke-fixtures.ts`):
- Admin: `smoke-admin@lionsnotsheep.test` / `smoke!admin!2026` (Smoke Admin)
- Member: `smoke-member@lionsnotsheep.test` / `smoke!member!2026` (Smoke Member)
- A DM between them, identified by id `smoke_dm_admin_member`, opened in the flow by tapping the participant name "Smoke Admin" (stable across runs even after the smoke message updates the preview).

These accounts are intentionally separate from the real `admin@lionsnotsheep.com` / `sarah@example.com` accounts so the smoke seed cannot mutate real user data. If you change the bottom-tab labels, the login form, or the smoke display name, update `artifacts/communitas/maestro/smoke.yaml` to match.

### Android Release Build

1. **Run the Android smoke test first** (see "Pre-Play-Store Smoke Test" below). Same rule as iOS: don't skip it. WebView-only regressions can show up on Android too, and Android's WebView (Chromium) can fail differently from iOS WKWebView.
2. Open Android Studio via `cap:open:android`
3. Build → Generate Signed Bundle / APK
4. Choose Android App Bundle (.aab) for Play Store
5. Sign with your upload keystore

### Pre-Play-Store Smoke Test

The Android equivalent of the iOS smoke loop, run before every Play Store internal-testing upload. Same Maestro flow (`maestro/smoke.yaml` is cross-platform), targeting an Android emulator instead of an iPhone simulator.

**One-time setup:**

```bash
# Install Maestro (same CLI as iOS — already installed if you've run the iOS smoke)
curl -Ls "https://get.maestro.mobile.dev" | bash
maestro --version

# Make sure the Android SDK is set up:
#   - $ANDROID_HOME (or $ANDROID_SDK_ROOT) points at the SDK
#   - $ANDROID_HOME/platform-tools and $ANDROID_HOME/emulator are on PATH
#   - At least one AVD exists (Android Studio → Tools → Device Manager)
```

**Run it:**

```bash
pnpm --filter @workspace/communitas run cap:smoke:android
```

That single command:
1. Boots an Android emulator (default: the first AVD reported by `emulator -list-avds` — override with `EMULATOR="Pixel_7_API_34"`).
2. Builds the web bundle with `VITE_API_URL` (default: `http://10.0.2.2:5000` — `10.0.2.2` is the emulator's special alias for the host machine's `localhost`. Override with `API_URL=...` to point at staging). Same production guard as the iOS runner.
3. Runs `./gradlew :app:assembleDebug` to produce `android/app/build/outputs/apk/debug/app-debug.apk`, then installs it onto the emulator.
4. Runs the same `pnpm --filter @workspace/db run seed:smoke` against `$DATABASE_URL` to upsert the `*@lionsnotsheep.test` smoke fixtures (same accounts, same DM, same guardrails as iOS).
5. Drives the same Maestro flow at `artifacts/communitas/maestro/smoke.yaml` — login, every bottom tab, send a DM message, visit Profile.

If anything fails, Maestro prints the failing step and a screenshot path under `~/.maestro/tests/`. Fix it before uploading to Play Console.

**Useful flags** (mirror the iOS runner):

- `SKIP_BUILD=1 pnpm --filter @workspace/communitas run cap:smoke:android` — reuse the last APK and re-run only the Maestro flow.
- `SKIP_SEED=1 ...` — skip the seed step.
- `SKIP_EMULATOR=1 ...` — don't boot a new emulator; use whichever device adb already sees (handy when you've already got one warm, or when running against a physical device over USB).
- `EMULATOR="Pixel_7_API_34" ...` — pick a specific AVD.
- `API_URL=https://staging.example.com ...` — point at a staging api-server. Same production refusal as iOS unless `SMOKE_ALLOW_PROD=1`.

**Required env vars:** same as iOS — `DATABASE_URL` for the seed step.

**Optional: GitHub Action.** Wire `pnpm --filter @workspace/communitas run cap:smoke:android` into a `ubuntu-latest` job that uses `reactivecircus/android-emulator-runner` (or equivalent) to boot an AVD in CI, gating every push that bumps the Android version on a green smoke run. Mirrors the iOS GitHub Action suggestion above.

## Deep Linking

### iOS (Universal Links)

1. Add an Associated Domains capability: `applinks:lionsnotsheep.com`
2. Host `apple-app-site-association` at `https://lionsnotsheep.com/.well-known/apple-app-site-association`

### Android (App Links)

1. Android App Links are configured in the Capacitor config
2. Host `assetlinks.json` at `https://lionsnotsheep.com/.well-known/assetlinks.json`

## In-App Purchases

The app uses `cordova-plugin-purchase` for native StoreKit (iOS) and Play Billing (Android) integration.

### Setup

1. Install the Cordova plugin into the native projects:
```bash
npx cap sync
```

2. The plugin registers globally as `window.CdvPurchase` at runtime.

3. Configure product IDs in the admin billing panel (Admin → Billing → Edit Plan → In-App Purchase IDs):
   - **Apple Monthly/Annual**: Use your App Store Connect subscription product IDs (e.g., `com.lionsnotsheep.brotherhood.monthly`)
   - **Google Monthly/Annual**: Use your Google Play Console subscription product IDs (e.g., `brotherhood_monthly`)

### Server-Side Verification

Set the following environment variables on the API server:

**Apple (App Store Server API v2):**
- `APPLE_KEY_ID` — API key ID from App Store Connect → Keys → In-App Purchase
- `APPLE_ISSUER_ID` — Issuer ID from App Store Connect → Keys
- `APPLE_PRIVATE_KEY` — The .p8 private key content (PEM format)
- `APPLE_BUNDLE_ID` — iOS app bundle identifier (e.g., `com.lionsnotsheep.brotherhood`)
- `APPLE_IAP_ENVIRONMENT` — Set to `sandbox` for testing, omit for production

**Google Play (Android Publisher API v3):**
- `GOOGLE_SERVICE_ACCOUNT_KEY` — JSON string of Google Cloud service account with `androidpublisher` scope
- `GOOGLE_PLAY_PACKAGE_NAME` — Android package name (e.g., `com.lionsnotsheep.brotherhood`)

## Environment Variables

For the mobile build, **always set `VITE_API_URL`** to your production API URL. It gets baked into the JS bundle at build time:

```bash
VITE_API_URL=https://den.lionsnotsheepden.com pnpm --filter @workspace/communitas run cap:sync
```

The hardcoded fallback in `src/lib/capacitor.ts` is `https://den.lionsnotsheepden.com` — do not rely on it; pass the env var explicitly so The Den (and any other deployment) builds correctly.

## Status Bar

The app is configured for dark status bar styling matching the LNS brand colors (light text on dark background). This is set in `capacitor.config.ts`.

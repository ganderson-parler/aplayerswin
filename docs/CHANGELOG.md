# Changelog — Lions Not Sheep Den

All notable changes to this project are documented here. Entries are ordered newest-first.

---

## 2026-05-29 — Build 34: Full "Lions Den" Branding Sweep (API Server)

### Summary

Replaced every remaining "Lions Not Sheep Brotherhood" reference across the API server with "Lions Den" branding.

### Files Changed
- `artifacts/api-server/src/services/email.ts` — EMAIL_FROM default, email header (gradient, title, subtitle), footer, and all 6 email function bodies + subjects (invite, verify, password reset, payment failed, 4 moderation action types)
- `artifacts/api-server/src/index.ts` — Code of Conduct, Terms of Use, and Privacy Policy seed documents
- `artifacts/api-server/src/services/ai.ts` — AI content assistant and content moderation system prompts
- `artifacts/api-server/src/services/agent-feed.ts` — digest, welcome, and FAQ agent prompts
- `artifacts/api-server/src/routes/streaming.ts` — hardcoded fallback app URL and webhook status URL
- `artifacts/api-server/src/routes/email-admin.ts` — code comment example email address

### Details
- Email header gradient updated from Brotherhood blue (`#1a1a2e`/`#16213e`) to Den warm dark (`#1a1a1a`/`#2a1f0a`)
- Header now reads **LIONS DEN** / *LIONS NOT SHEEP* sub-brand (was LIONS NOT SHEEP / BROTHERHOOD)
- Footer updated to "Lions Den • Lions Not Sheep"
- All 6 transactional email subjects no longer include "Brotherhood"
- Legal doc seed bodies (COC/Terms/Privacy) reference "Lions Den" and "Lions Den Council"
- Hardcoded fallback URL corrected from `members.lionsnotsheepbrotherhood.com` → `den.lionsnotsheepden.com`

---

## 2026-05-29 — Build 33: Post-Purchase Overlay + Annual Toggle Fix

### Summary

Two UX fixes before App Store Review submission.

**1. Post-purchase full-screen processing overlay** — After tapping Subscribe, a `fixed inset-0 z-[100]` overlay now covers the entire screen for the full duration of the purchase flow. Previously the checkout form remained visible during the async steps that follow the Apple payment sheet (account creation, RC logIn, membership verify), which was jarring — users saw their own name/email fields again immediately after completing payment.

The overlay renders when `submitting === true` and shows cycling status messages:
- `"Connecting to App Store…"` — RC SDK ready check
- `"Opening App Store checkout…"` — before the native payment sheet
- (Apple sheet is native UI, appears on top of the overlay)
- `"Creating your account…"` — POST /api/auth/register (new users only)
- `"Linking your account…"` — RC logIn aliasing anonymous → identified customer
- `"Verifying your membership…"` — POST /billing/iap/revenuecat/verify

On cancellation or error, `submitting` flips false, the overlay disappears, and the error shows cleanly in the form.

**2. Annual toggle hidden when no annual plan** — The Monthly/Annual interval toggle on `/app/billing` is now conditionally rendered: only shown when `plans.some(p => p.priceAnnual > 0)`. Without this fix, the toggle always rendered and showed `$0.00/year` as a tappable annual option when no annual plan was configured. The plan price computation also falls back to `priceMonthly` when `priceAnnual === 0`, even if the interval state somehow ends up as `"annual"`.

### Files Changed
- `artifacts/communitas/src/pages/checkout.tsx` — full-screen overlay when `submitting`, `setStatusMsg` calls added at RC logIn (step 8) and verify (step 9)
- `artifacts/communitas/src/pages/app/billing.tsx` — conditional annual toggle, price fallback for `priceAnnual === 0`

---

## 2026-05-28 — RevenueCat IAP: Complete End-to-End Purchase Flow (Builds 28–32)

### Summary

Replaced `cordova-plugin-purchase` (direct StoreKit/Google Play receipt validation) with **RevenueCat** as the subscription management layer for iOS native purchases. RC sits between the device stores and the backend: the RC Capacitor SDK handles the native payment sheet and receipt validation; the server verifies the resulting entitlement via RC's REST API rather than calling Apple directly.

This took six TestFlight builds (28–32) and several days to get right due to iOS-specific WKWebView constraints that are not documented by RevenueCat. All root causes and their fixes are documented in detail below and in `docs/08-INTEGRATION_PLAYBOOK.md` under "RevenueCat IAP". **Read that section before touching any IAP code.**

#### Verified End-to-End (Build 32)

Confirmed with a real Apple Sandbox purchase: Simulator (iPad A16, iOS 18.6) + TestFlight hardware. Test account Greg40@gregwanderson.com completed a full purchase → landed on /onboarding → appears in admin portal as `Active`, `source=revenuecat`, `plan=The Lions Den Monthly`, `renewsAt=2026-06-28`.

#### SDK Versions

| Package | Version |
|---|---|
| `@revenuecat/purchases-capacitor` | 13.1.2 |
| RevenueCat Purchases SDK | 5.73.0 |
| `@capacitor/core` | 8.x |

---

#### Root Causes Found and Fixed (chronological)

**Builds 28–29 — WKWebView microtask hang (the hardest bug)**

`await import("@revenuecat/purchases-capacitor")` called from within a touch-event handler chain on iOS 18.x (WKWebView) caused the microtask queue to hang indefinitely. The dynamic import Promise never resolved — `getPurchases()` blocked forever, the Apple sheet never opened, the app appeared frozen.

This is a well-known WKWebView constraint: the JS microtask queue can be suspended while a touch event is being processed, and a `Promise` that would normally resolve can be deferred until the entire call stack unwinds. If you `await` anything in a touch handler, including native module imports, you risk this hang.

**Fix**: Cache the `Purchases` class synchronously in module-level `_purchases` during `initRevenueCat()` (called at app startup by the `RcSetup` component). At purchase time, `getPurchasesSync()` returns the cached reference with zero `await`. The touch handler chain never awaits a dynamic import.

---

**Build 30 — Missing auth token before verify (401 on verify endpoint)**

After a new-user purchase, `POST /billing/iap/revenuecat/verify` returned 401. The user account had been created (step D) and the JWT was in `userToken`, but `billingApi.request()` was not sending the Authorization header.

Root cause: calling `login(userToken)` (React auth context setter) **before** `verifyRevenueCatIap()` triggered a React re-render → `RcSetup` component mount → `initRevenueCat()` re-entrant call. This race completed before React context propagated the new token into `billingApi`'s closure — the token was never in localStorage when `verifyRevenueCatIap()` ran.

**Fix**: Write `localStorage.setItem("lns_auth_token", userToken)` directly (synchronous, no React side-effects) before calling verify. `billingApi.request()` reads from `localStorage`. Call `login(userToken)` only **after** verify completes.

---

**Build 30–31 — API server 404 on verify endpoint**

The verify endpoint `POST /billing/iap/revenuecat/verify` returned a 404 HTML page (from the Replit/Nginx proxy). The old `billingApi.request()` called `.json()` directly on the response — parsing HTML as JSON threw a confusing SyntaxError that completely masked the real problem.

Root causes:
1. The API server artifact had **not been redeployed** after billing.ts changes were committed. The mobile app's `VITE_API_URL` is baked in at build time pointing to the production URL — it always hits the deployed server, not the local dev workflow. Any billing.ts change requires a Publish/Deploy of the API server before mobile testing.
2. `billingApi.request()` was fragile against non-JSON responses.

**Fixes**:
- `billingApi.request()` now reads the response body as `.text()` first, then `JSON.parse()` in a `try/catch`. On parse failure it logs the raw text (up to 300 chars) and the status code before throwing a useful error.
- Redeployed the API server after every billing.ts change.

---

**Build 31 — Wrong RC REST API endpoint (silent entitlement failure)**

The server called `GET /v2/projects/{id}/customers/{appUserId}`. This endpoint returns the customer record but does **NOT** embed active entitlements. It returned HTTP 200 with no entitlement data, causing every verify call to fail with "membership entitlement is not active" — silently, with no RC-side error.

**Fix**: Use `GET /v2/projects/{id}/customers/{appUserId}/active_entitlements`. Response shape: `{ items: [{ expires_at: number|null, product_identifier: string, ... }] }`. Active = `expires_at == null || expires_at > Date.now()`.

---

**Build 32 — All fixes combined, full end-to-end verified**

Complete 10-step flow working:
1. `getPurchasesSync()` → cached Purchases reference, zero await ✓
2. `getProducts(["com.lionsnotsheep.den.membership.monthly"])` with 12 s timeout ✓
3. `purchaseStoreProduct()` → Apple sheet → payment confirmed ✓
4. `entitlements.active["membership"]` truthy in RC SDK response ✓
5. `POST /api/auth/register` → user created, JWT in localStorage ✓
6. `initRevenueCat(String(userId))` → RC logIn aliases anonymous → identified ✓
7. `POST /billing/iap/revenuecat/verify` → RC REST API → subscription synced to DB ✓
8. `login(token)` → React auth state updated ✓
9. Navigate to `/onboarding` ✓

---

#### New Module: `artifacts/communitas/src/lib/revenuecat.ts`

| Export | Purpose |
|---|---|
| `initRevenueCat(userId?)` | Configures RC SDK once (singleton `configurePromise`); calls `Purchases.logIn()` if userId provided |
| `getPurchasesSync()` | Returns cached `_purchases` reference — no await, safe in touch handlers |
| `getPurchases()` | Async version for non-touch contexts |
| `hasActiveEntitlement()` | Checks `membership` entitlement client-side (fast local gate) |
| `RC_ENTITLEMENT` | `"membership"` — the entitlement identifier; must match RC Dashboard exactly |

Key architecture decisions:
- **`_purchases` module-level cache** — populated synchronously during `initRevenueCat()`, retrieved with `getPurchasesSync()`. Avoids the WKWebView microtask hang.
- **`configurePromise` singleton** — `Purchases.configure()` is called exactly once. All concurrent `initRevenueCat()` callers await the same Promise.
- **`sdkPromise` singleton** — The dynamic `import()` is cached after the first call. Prevents multiple WKWebView import attempts.
- **`getRcApiKey()`** — Returns the correct public key per platform. Same key for sandbox and production; RC detects the receipt environment automatically.

#### Server Endpoints

**`POST /billing/iap/revenuecat/verify`** (requires JWT auth)
- Derives `appUserId = String(userId)` from the authenticated JWT — never from the client body
- Calls `GET /v2/projects/{projectId}/customers/{appUserId}/active_entitlements`
- Looks up plan by `appleProductIdMonthly` / `appleProductIdAnnual` on `subscription_plans`
- Calls `syncSubscription()`, `assignPurchaseRoles()`, `invalidateSubscriptionGateCache()`

**`POST /billing/iap/revenuecat/webhook`** (no auth middleware — Bearer token auth)
- Authenticated via `Authorization: Bearer <REVENUECAT_WEBHOOK_SECRET>` header
- Events: `INITIAL_PURCHASE`, `RENEWAL`, `UNCANCELLATION` → active; `CANCELLATION(UNSUBSCRIBE)` → pending cancel; `CANCELLATION(other)`, `EXPIRATION` → expired; `BILLING_ISSUE` → billing retry
- Only mutates rows with `source = 'revenuecat'` — Stripe rows never touched

**`GET /admin/iap/health`** — RC connectivity check, recent webhook events, 30-day totals by platform

#### New Environment Variables

| Variable | Purpose |
|---|---|
| `VITE_REVENUECAT_IOS_API_KEY` | Public SDK key — iOS builds (same for sandbox + production) |
| `VITE_REVENUECAT_ANDROID_API_KEY` | Public SDK key — Android builds |
| `VITE_REVENUECAT_TEST_API_KEY` | Public SDK key — web/browser fallback only |
| `REVENUECAT_SECRET_API_KEY` | Server-side secret key (`sk_...`) — never in client bundle |
| `REVENUECAT_PROJECT_ID` | RC project ID (RC Dashboard → Project Settings → Project ID) |
| `REVENUECAT_WEBHOOK_SECRET` | Bearer token for RC webhook authentication |

#### RC Dashboard One-Time Setup
1. Create project → copy Project ID → `REVENUECAT_PROJECT_ID`
2. Apps → Add iOS app with bundle ID `com.lionsnotsheep.den`
3. Products → Add `com.lionsnotsheep.den.membership.monthly` (must match App Store Connect exactly)
4. Entitlements → Create `membership` → attach the product
5. Copy secret key (`sk_...`) → `REVENUECAT_SECRET_API_KEY`
6. Copy iOS public key → `VITE_REVENUECAT_IOS_API_KEY`
7. Project Settings → Webhooks → Add endpoint: URL = `https://den.lionsnotsheepden.com/api/billing/iap/revenuecat/webhook`, header `Authorization: Bearer <REVENUECAT_WEBHOOK_SECRET>`

#### Database Configuration
Admin → Plans → edit plan → set `appleProductIdMonthly = 'com.lionsnotsheep.den.membership.monthly'`. The verify endpoint matches the purchased product identifier to an internal plan via this field.

### Files Changed
- `artifacts/communitas/src/lib/revenuecat.ts` — new RC client module
- `artifacts/communitas/src/pages/checkout.tsx` — complete 10-step IAP flow, purchase-then-register ordering, auth token sequencing
- `artifacts/communitas/src/pages/app/billing.tsx` — iOS checkout routing (`forceIosPaywall=1`), comped/admin account state
- `artifacts/api-server/src/routes/billing.ts` — verify + webhook endpoints, admin health check
- `artifacts/communitas/src/lib/billing-api.ts` — `verifyRevenueCatIap()`, hardened `request()` (text-first JSON parsing)
- `docs/08-INTEGRATION_PLAYBOOK.md` — full RC section (replaces obsolete direct Apple/Google IAP docs)

---

## 2026-05-22 — LNS-Den Fork Setup: Branding, Logo, Object Storage

### Summary

Initial community-specific setup for the LNS-Den fork of the LNS-Brotherhood platform.

**1. Community name** — Set `app_settings.app_name = 'Lions Not Sheep Den'` directly in the database. Cleared stale `logo_url` (null) so the app falls back to the static file asset.

**2. Logo asset pipeline** — The source logo (`lns-logo-text_1779477667055.png`) is white text on a black background. Processed with ImageMagick to produce a white-on-transparent PNG:
```bash
magick <src> -fuzz 15% -transparent black -trim +repage -resize 800x <dst>
```
- `-fuzz 15%` — tolerates near-black anti-aliasing pixels
- `-transparent black` — removes the black background
- `-trim +repage` — removes transparent border padding (800×250 → 800×120 tight crop)
- `-resize 800x` — constrains max width while preserving aspect ratio
Output written to `artifacts/communitas/public/assets/lns-logo-text.png`.

**3. CSS filter removal** — Removed `filter: invert(1) brightness(2)` from all 12 logo `<img>` tag occurrences across 7 files (AdminShell, AppShell, AuthHeader, MobileAppBanner, checkout, onboarding, admin/settings). The filter was a Brotherhood workaround for a dark-on-light logo and must not exist in the Den repo where the logo is already white-on-transparent.

**4. Logo sizing** — Switched all sidebar logos from height-based (`h-8`) to width-based sizing (`w-full max-w-[180px] h-auto`) so the logo fills the sidebar real estate proportionally regardless of the trimmed file dimensions. Added `self-start` on the AppShell expanded sidebar logo to prevent flex-col from stretching it to full height. Mobile header uses `h-7 w-auto max-w-[160px]`.

**5. Object storage** — Removed stale placeholder `DEFAULT_OBJECT_STORAGE_BUCKET_ID = "x"` and related secrets. Ran `setupObjectStorage()` to provision a real Replit-managed GCS bucket. API server confirmed `[active] Object Storage` on restart.

### Files Changed
- `artifacts/communitas/public/assets/lns-logo-text.png` — regenerated from source
- `artifacts/communitas/src/components/layout/AppShell.tsx` — logo sizing + self-start
- `artifacts/communitas/src/components/layout/AdminShell.tsx` — logo sizing (desktop + mobile drawer)
- `artifacts/communitas/src/components/auth/AuthHeader.tsx` — filter removed
- `artifacts/communitas/src/components/layout/MobileAppBanner.tsx` — filter removed
- `artifacts/communitas/src/pages/checkout.tsx` — filter removed
- `artifacts/communitas/src/pages/onboarding.tsx` — filter removed
- `artifacts/communitas/src/pages/admin/settings.tsx` — filter removed
- Database: `app_settings.app_name = 'Lions Not Sheep Den'`, `logo_url = NULL`

---

## 2026-05-08 — iOS Paywall Fix: Comped Accounts + StoreKit Routing

### Summary
Two fixes required to re-submit to App Store Review after withdrawal (Apple guideline 3.1.1):

1. **Comped/admin accounts** — `/app/billing` (the Membership page) now detects complimentary access via three sources in priority order: `user.complimentaryAccess` flag from `/auth/me`, `user.role === 'admin'`, or `entitlements.source === 'complimentary'` with a non-expired `expiresAt`. When any source is true and no paid subscription exists, the page renders a "Complimentary Access" card (crown icon + "Your account has been granted full access. No subscription is required.") and hides the "No active subscription" banner and the entire "Available Plans" section. The Apple reviewer demo account (comped) will now see this state, not a Stripe paywall.

2. **iOS checkout routing** — `handleCheckout(planId)` on the billing page now short-circuits to `/checkout?forceIosPaywall=1&planId={planId}&interval={interval}` when `isIosNative` is true, routing through the existing StoreKit/IAP native checkout form instead of calling `billingApi.checkout()` (which returns a Stripe URL). The Stripe path is unchanged for web users.

### Files Changed
- `artifacts/communitas/src/pages/app/billing.tsx`

---

## 2026-05-08 — 100ms Webhook Auth: Authorization Bearer Token (not HMAC)

### Summary
Discovered and corrected the 100ms webhook authentication mechanism. The server authenticates inbound webhook calls via a plain bearer token on the `Authorization` header — **not** HMAC SHA-256 on `x-100ms-signature` as the previous docs stated.

**How it actually works:** The 100ms dashboard sends a custom `Authorization: Bearer <token>` header with every webhook delivery. The server strips the `Bearer ` prefix and compares the remainder against `HMS_WEBHOOK_SECRET`. A mismatch returns 401.

**Dashboard configuration:** 100ms Dashboard → Developer → Webhooks → Webhook Headers → add `Authorization` = `Bearer <HMS_WEBHOOK_SECRET>`.

**Root cause of 401s:** Most webhook 401s were caused by the Replit Secrets/Configuration conflict: when `HMS_WEBHOOK_SECRET` exists in both Replit Secrets and the Configuration/env vars panel, the Configuration value wins — and if that value is a placeholder like `dev-webhook-secret`, every webhook call fails auth silently. Fix: remove the key from Configuration; the Secret applies automatically. Secondary cause: missing `Bearer ` prefix in the dashboard header value.

Updated `docs/08-INTEGRATION_PLAYBOOK.md` to correct the HMAC references throughout the 100ms section. The corresponding gotcha is also documented in `replit.md`.

### Files Changed
- `docs/08-INTEGRATION_PLAYBOOK.md` — corrected webhook auth description, setup step 6, `hmsSecret` table entry; added "Webhook Authentication" subsection with 401 troubleshooting

---

## 2026-05-08 — App Store Marketing Screenshots + iOS Build Workflow Docs

### Summary

**App Store Screenshots**: New overlay compositor script (`scripts/overlay-appstore-screenshots.ts`) reads the 6 Playwright-captured 1290×2796 raw screenshots from `app-store-assets/screenshots/` and composites each with a branded dark header: a 1px red accent bar, "LIONS NOT SHEEP BROTHERHOOD" wordmark, a per-screen headline, and 2-line subtext. Output written to `app-store-assets/screenshots-marketing/` (6 PNG files). Runs via `pnpm ts-node scripts/overlay-appstore-screenshots.ts` from the communitas directory. Uses `canvas` (node-canvas) for pixel-accurate composition.

**iOS Build Workflow**: Documented the 6-step iOS TestFlight build process in `replit.md` to prevent the recurring git merge conflicts on `project.pbxproj` and `MOBILE_BUILD.md` caused by build-number divergence between Replit and the Mac. The workflow requires: (1) push from Replit shell, (2) `git pull --rebase` on Mac, (3) `cap:release:ios` on Mac, (4) Xcode archive + upload, (5) push from Mac, (6) `git pull` in Replit.

**iPhone-only target**: Changed `TARGETED_DEVICE_FAMILY` from `"1,2"` to `"1"` in Xcode to remove the iPad screenshot requirement for the App Store submission.

### Files Changed
- `artifacts/communitas/scripts/overlay-appstore-screenshots.ts` (new)
- `artifacts/communitas/app-store-assets/screenshots-marketing/` (6 PNG files, new)
- `artifacts/communitas/ios/App/App.xcodeproj/project.pbxproj` — TARGETED_DEVICE_FAMILY = "1"
- `replit.md` — iOS TestFlight build workflow section

---

## 2026-05-06 — Video Composer Preview, Upload Progress Bars, Touch-Aware Player Controls

### Summary
Three interconnected improvements to the video creation and playback experience:

1. **Video composer preview** — Before uploading, authors see an inline preview of the selected video file (using `URL.createObjectURL`) inside the composer. This avoids accidentally uploading the wrong clip and gives immediate feedback before the lengthy upload begins.

2. **Upload progress bars** — File and video uploaders now show a live progress bar during upload, populated via `XMLHttpRequest` `progress` events on the presigned PUT to R2. Previously the upload appeared to hang at 0% until completion.

3. **Touch-aware player controls** — The web video player (`VideoPlayer.tsx`) now shows/hides controls on tap (mobile) vs. hover (desktop). On touch devices, a tap shows the overlay for 3 seconds then auto-hides; a second tap on the overlay toggles play/pause. Resolves the issue where controls were permanently visible on mobile and overlapped the video.

### Files Changed
- `artifacts/communitas/src/components/upload/FileUploader.tsx`
- `artifacts/communitas/src/components/upload/VideoUploader.tsx`
- `artifacts/communitas/src/components/lesson/VideoPlayer.tsx`
- `artifacts/communitas/src/components/feed/CreatePostForm.tsx`

---

## 2026-05-06 — Native Video Player UX: Retry, Buffering Spinner, Loading Shimmer (Tasks #27–29)

### Summary
Three quality-of-life improvements to video playback on native iOS:

1. **Task #27 — Native player error message**: When `@capgo/capacitor-video-player` fails to open (e.g., unsupported codec, network error), the component now shows a descriptive error card with the error message and a "Try in browser" fallback link instead of silently failing.

2. **Task #28 — Buffering spinner overlay**: A spinner overlay appears whenever the HTML5 video element enters a `waiting`/stalled state and disappears on `playing`. Prevents users from thinking playback has frozen when the network is slow.

3. **Task #29 — Loading shimmer on video cards**: Feed cards with a `recording` or `lesson` type that haven't yet loaded their metadata (thumbnail URL, duration) render an animated shimmer skeleton instead of a blank card. The shimmer resolves as soon as the card data is available.

### Files Changed
- `artifacts/communitas/src/components/lesson/VideoPlayer.tsx`
- `artifacts/communitas/src/components/feed/ContentCard.tsx`
- `artifacts/communitas/src/components/feed/AdaptiveMedia.tsx`

---

## 2026-05-05 — Admin Role Badge Fixes (Tasks #20–21)

### Summary

1. **Task #20 — Link Admin role badge to real admin access**: The admin-role badge in the member directory and profile views was previously a visual-only label. It now reflects the actual `user.role === 'admin'` system role rather than a custom `member_roles` entry, ensuring it appears if and only if the user is a true platform admin.

2. **Task #21 — Demote admin on badge removal**: Removing the admin role badge from a member in the admin panel now also clears the `users.role` field back to `'member'`, regardless of how the admin role was originally granted (manual assignment, API, or purchase). Previously, removing the badge row left the system role elevated, keeping the user's admin capabilities intact.

### Files Changed
- `artifacts/communitas/src/pages/admin/member-detail.tsx`
- `artifacts/api-server/src/routes/roles.ts`

---

## 2026-05-05 — Conversation List Avatar Refresh (Task #23)

### Summary
Profile photos in the conversation list were going stale after extended sessions because the signed object-storage URLs (1-hour TTL) embedded in the initial load expired without refresh. The conversation list now re-fetches participant avatar URLs on focus/visibility-change events and invalidates the TanStack Query cache on the `SUBSCRIPTION_ACCESS_QUERY_KEY` so the list remains visually accurate in long-running sessions.

### Files Changed
- `artifacts/communitas/src/components/messaging/ConversationList.tsx`
- `artifacts/communitas/src/components/messaging/ConversationItem.tsx`

---

## 2026-05-05 — Media Session Persistence: Feed Images + Messaging/Profile Media (Tasks #17–18)

### Summary
Two related fixes for media expiring during long-open sessions:

1. **Task #17 — Feed image refresh**: Feed cards with signed object-storage image URLs were showing broken images after the 1-hour signed-URL TTL expired if the user left the tab open. `AdaptiveMedia` now intercepts `onError` on `<img>` elements, detects whether the URL is a private storage path, and re-fetches a fresh signed URL via `getAuthenticatedMediaUrl()` before retrying. A "Tap to retry" prompt is shown during the brief re-fetch window.

2. **Task #18 — Messaging and profile media**: The same signed-URL expiry problem affected message attachments (images, voice notes) and profile avatar URLs in the messaging surface. `MediaMessage` and `VoicePlayer` apply the same `onError` → re-sign → retry pattern. Profile avatar URLs in `MessageBubble` and `ConversationItem` are refreshed on visibility change.

### Files Changed
- `artifacts/communitas/src/components/feed/AdaptiveMedia.tsx`
- `artifacts/communitas/src/components/messaging/MediaMessage.tsx`
- `artifacts/communitas/src/components/messaging/VoicePlayer.tsx`
- `artifacts/communitas/src/components/messaging/MessageBubble.tsx`
- `artifacts/communitas/src/components/messaging/ConversationItem.tsx`

---

## 2026-05-03 — App Review reviewer-credentials block + Option A subscription walkthrough

Two doc-only updates to `artifacts/communitas/docs/APP_REVIEW.md` for the
upcoming App Store submission:

1. **§1 Reviewer credentials** — Added a copy-pasteable block for the
   App Store Connect *App Review Information → Sign-In Required* fields,
   plus an operator-facing note that explains why the seeded smoke
   fixtures (`smoke-member@lionsnotsheep.test`, `smoke-admin@lionsnotsheep.test`
   from `lib/db/src/seed-smoke-fixtures.ts`) are unusable for a real
   submission (gated to `NODE_ENV != production`, RFC 2606 `.test` TLD)
   and how to provision a real production reviewer account before each
   submission.
2. **§10 Subscriptions & Restore Purchases** — Replaced the previous
   "the demo account must already have an active sandbox subscription"
   warning with the Option A walkthrough: reviewer taps Subscribe →
   StoreKit charges $0.00 in sandbox → Membership screen populates →
   Restore Purchases is verified by reinstall. Matches what Apple
   reviewers actually do and removes the manual sandbox-purchase
   provisioning step from our pre-submission checklist.

No code changes; `typecheck-web` + `typecheck-mockup` unchanged from the
prior task.

### Files Changed
- `artifacts/communitas/docs/APP_REVIEW.md`

---

## 2026-05-03 — iOS Restore Purchases + IAP-Compliant Paywall Screenshot (Task #272)

### Summary
Apple App Review (Guidelines 3.1.1 + 3.1.2) requires every auto-renewing iOS in-app subscription to (a) expose a functional **Restore Purchases** button on the paywall AND on the account/billing surface, and (b) ship a still PNG of the in-app paywall — uploaded into each IAP product's *Review Information → Screenshot* slot in App Store Connect — that shows the plan name, price, billing period, the standard auto-renewal disclosure language, the Restore Purchases button, and functional Terms / Privacy links. The repo had neither the button nor the screenshot.

1. **`src/lib/iap-restore.ts` (new)** — `restoreIapPurchases(plans)` helper. Registers every Apple/Google product the backend exposes (read from `billingApi.listPlans()`), drives `cordova-plugin-purchase`'s `store.restorePurchases()` flow, and forwards each `approved` receipt to the existing `POST /api/billing/iap/apple/verify` (or Google equivalent) endpoint to re-link the StoreKit / Play Billing entitlement to the Lions Not Sheep account. No-ops cleanly on web — returns `{ unavailable: true }` so the screenshot capture script can render the button without crashing.
2. **`src/pages/checkout.tsx → NativeCheckoutForm`** — Below the Subscribe button: plan-name + price-period summary, **Restore Purchases** button (`data-testid="button-restore-purchases-checkout"`), full Apple-style auto-renewal disclosure paragraph, Terms / Privacy links. New `forceIos?: boolean` prop on the form + new `?forceIosPaywall=1` query param on `CheckoutPage` flips an `effectiveIsIOS` boolean so the page renders the App Store variant in any browser — used solely by the screenshot capture script. Subscribe still refuses without `CdvPurchase`, so the escape hatch is harmless if a user pastes the URL by hand.
3. **`src/pages/app/billing.tsx`** — `Restore Purchases` button (`data-testid="button-restore-purchases-billing"`) added to the page header, gated to `isNativePlatform && (isIOS || isAndroid)`. Uses the toast bus + reloads the subscription card on success.
4. **`scripts/screenshots-appstore.ts`** + **`scripts/capture-06-paywall-ios.ts`** (new) — New `06-paywall-ios.png` capture step. Navigates to `/checkout?interval=annual&forceIosPaywall=1`, clicks into a plan card via the `prepare` hook, waits for the `button-restore-purchases-checkout` testid as the post-mount marker, scrolls to the bottom so the legal footer is visible in the 1290×2796 viewport, captures. The companion `capture-06-paywall-ios.ts` is a focused regenerator that bypasses the slow full re-seed when the smoke fixtures are already in place.
5. **`app-store-assets/README.md`** — New section explaining `06-paywall-ios.png`: belongs in App Store Connect → Subscriptions → (each IAP product) → Review Information → Screenshot, NOT in the app-level screenshots slot. The original `06-paywall.png` (web Stripe variant) stays in the marketing screenshots set.
6. **`docs/APP_REVIEW.md`** — New §10 "Subscriptions & Restore Purchases" documenting both Restore button locations, the server-side verify path, how a reviewer can exercise it, and the screenshot location. Added Restore row to the §11 quick-reference table.

Verification: `typecheck-web` + `typecheck-mockup` clean. The web Stripe checkout path is untouched — both `forceIos` and `useNativeForm` default to `isNativePlatform`, which is `false` in the browser.

### Files Changed
- `artifacts/communitas/src/lib/iap-restore.ts` (new)
- `artifacts/communitas/src/pages/checkout.tsx`
- `artifacts/communitas/src/pages/app/billing.tsx`
- `artifacts/communitas/scripts/screenshots-appstore.ts`
- `artifacts/communitas/app-store-assets/README.md`
- `artifacts/communitas/docs/APP_REVIEW.md`

---

## 2026-05-03 — iOS UX Polish: Sticky Back-to-Sign-in + Edge-Swipe-Back (Tasks #270, #271)

### Summary
The Capacitor iOS build is a single WKWebView with `wouter` routing — no `UINavigationController` to provide system back navigation for free. Two iOS-only improvements:

1. **Task #270 — Sticky `Sign in` header on `/checkout`**: Previously the only way back to `/auth` was a tiny "Already a member? Sign in" link buried inside the form card, well below the fold. The wordmark was hidden behind the status bar. Now a sticky `top-0` bar with a `ChevronLeft` and "Sign in" label sits at the top of both checkout render branches with `padding-top: env(safe-area-inset-top)` to clear the iOS notch. Tap calls `auth.logout()` (in case of a stale session) then `setLocation("/auth")`. The header renders **only** when `Capacitor.isNativePlatform()`, so the web Stripe checkout flow is untouched. Both buried in-form Sign-in links are gated off on native so the sticky header is the single source of truth.
2. **Task #271 — Synthesized iOS edge-swipe-back gesture**: New hook `use-ios-edge-swipe-back.ts` activates only on `isNativePlatform && isIOS`. Touch must start within 24 px of the left edge; during drag the wrapped target translates with the finger over a dim overlay (target `z-index:2`, overlay `z-index:1` so dimming only shows in the gap). Commits if dragged > 50 % of viewport OR flicked faster than 0.5 px/ms — animates out and calls `window.history.back()`. Bails on vertical-dominant moves so page scrolling still works. Suppressed on root paths (`/`, `/app`, `/admin`, `/auth`, `/auth/login`, `/onboarding`) and when `history.length <= 1`. `/checkout` is allowed. `finish`/`cleanup` are idempotent and clear fallback timers; only `transitionend` events from the target's own transform advance the gesture (bubbled child transitions ignored). `App.tsx` wraps `<AppRouter />` in a `[data-ios-edge-swipe-target]` `div` with `h-full` so `AppShell`'s `h-full` / `min-h-screen` chain still works on mobile.

No native iOS / Swift changes were needed. Verification: `typecheck-web` + `typecheck-mockup` clean; visually confirmed on TestFlight build 53.

### Files Changed
- `artifacts/communitas/src/pages/checkout.tsx` — `NativeBackToSignInHeader`, native-gated Sign-in links
- `artifacts/communitas/src/hooks/use-ios-edge-swipe-back.ts` (new) — gesture hook
- `artifacts/communitas/src/App.tsx` — `[data-ios-edge-swipe-target]` wrapper

### Notes
- The `/checkout` route is intentionally NOT in the edge-swipe suppression list — the new sticky header is one way back, the gesture is the other, and they don't conflict because the gesture commits via `history.back()` and the header navigates via `setLocation("/auth")`.
- iOS build numbers are bumped per TestFlight upload via `pnpm run cap:bump:ios`. The bump must be **committed and pushed** to git or a fresh `cap:sync` will regenerate `project.pbxproj` at the last-committed build number — easy to lose track of after a `git stash`.

---

## 2026-05-03 — Admin Cancel/Resume Member Subscription from Admin Panel (Task #268)

### Summary
Admin-side self-serve subscription controls on `/admin/members/:id` so an admin (including one logged in via the iOS app, where the Stripe Dashboard isn't a one-tap escape hatch) can cancel or resume a member's Stripe subscription without leaving the app. Mirrors the entitlement-preservation contract from Task #266: `status` stays `active`/`trialing` through the period end and only flips to `expired`/`cancelled` on the actual `customer.subscription.deleted` event.

### Backend (`artifacts/api-server/src/routes/admin.ts`)
- `POST /admin/members/:id/cancel-subscription` — admin-gated, Stripe-source only, sets `cancel_at_period_end = true` on Stripe and stamps `cancelledAt` locally.
- `POST /admin/members/:id/resume-subscription` — admin-gated, Stripe-source only, clears `cancel_at_period_end` and the local `cancelledAt` stamp.
- Both call `invalidateSubscriptionGateCache(targetUserId)` and write structured audit log lines (`adminId`, `targetUserId`, `subscriptionId`) via `req.log` so the action is traceable.
- Plumbing: `getStripeClient` and `getConnectedAccountId` were exported from `billing.ts` so `admin.ts` can reuse them without duplicating Stripe wiring.
- IAP-source rows are intentionally rejected with 400 — admins must continue to use the App Store / Play Store dashboards for those (Apple/Google own the lifecycle).

### Client (`artifacts/communitas/src/pages/admin/member-detail.tsx`)
- Inline Cancel / Resume buttons in the Subscription & Billing card, gated on `source === 'stripe'` AND `stripeSubscriptionId` present.
- Cancel state: orange "Cancel subscription" button → AlertDialog confirmation that quotes the renewal date.
- Pending-cancel state: shows "Resume subscription" only when the row is `active`/`trialing` AND the period end is still in the future, so already-expired rows don't surface a stale Resume affordance.
- IAP rows continue to expose only the existing Stripe Dashboard link (which is unchanged for non-IAP).

### OpenAPI / Codegen
- New ops `adminCancelMemberSubscription` and `adminResumeMemberSubscription` in `lib/api-spec/openapi.yaml`.
- Regenerated: `lib/api-client-react/src/generated/api.{ts,schemas.ts}`, `lib/api-zod/src/generated/{api.ts,types/...}`.

### Files Changed
- `artifacts/api-server/src/routes/admin.ts`, `artifacts/api-server/src/routes/billing.ts` (exports)
- `artifacts/communitas/src/pages/admin/member-detail.tsx`
- `lib/api-spec/openapi.yaml` + regenerated client/zod files

---

## 2026-05-02 — In-App Cancel / Resume + Manage-Billing Buttons (Task #266)

### Summary
Member-facing self-serve subscription controls on `/app/billing`'s active-subscription card (Stripe-source members only). Resolves the iOS-app dead-end where members had no in-app way to cancel: the Stripe Dashboard isn't accessible from the Capacitor wrapper.

### Backend (`artifacts/api-server/src/routes/billing.ts`)
- `POST /billing/cancel` — sets `cancel_at_period_end = true` on Stripe; auth + source + state guards (IAP-source returns 400 explaining store-only cancellation).
- `POST /billing/resume` — clears `cancel_at_period_end`.
- Optimistic local DB update so the UI reflects pending-cancel immediately; the webhook reconciles authoritatively.

### Critical Model Fix (caught in code review)
The pre-existing `customer.subscription.updated` webhook downgraded `status` to `'cancelled'` whenever `cancel_at_period_end` was true. But the subscription gate only treats `active`/`trialing` as entitled — meaning members would lose access **the moment they scheduled a cancel**, breaking the "keep access until period end" promise.

The webhook now preserves Stripe's authoritative status (`active`/`trialing`) and only stamps `cancelledAt`; status flips to `expired` only on the actual `customer.subscription.deleted` event at period end. The new `/billing/cancel` endpoint follows the same model.

UI `pendingCancel` detection updated to require entitled status + future period end so IAP refund/expiry rows that legitimately set `status="cancelled"` aren't mislabeled "cancels soon".

### Client (`artifacts/communitas/src/pages/app/billing.tsx`)
- Manage billing → opens existing Stripe Customer Portal (covers card update, invoice retry, etc).
- Cancel subscription → AlertDialog confirmation, then `POST /billing/cancel`.
- Resume subscription → `POST /billing/resume` clears the pending cancel.
- Pending-cancel state shows amber banner + "Cancels on …" date label.
- IAP members continue to see only the platform-store deep-link button.

### OpenAPI / Codegen
- New ops `cancelBillingSubscription` and `resumeBillingSubscription` in `lib/api-spec/openapi.yaml`; client + zod regenerated.

### Files Changed
- `artifacts/api-server/src/routes/billing.ts`
- `artifacts/communitas/src/lib/billing-api.ts` — `cancelSubscription` / `resumeSubscription` helpers
- `artifacts/communitas/src/pages/app/billing.tsx`
- `lib/api-spec/openapi.yaml` + regenerated client/zod files
- `lib/db/src/schema/billing.ts`

---

## 2026-05-02 — Persist Code-of-Conduct Acceptance from Web Stripe Checkout (Task #263)

### Summary
Web subscribers were re-prompted to accept the Code of Conduct on first login because the Stripe checkout form (a) had no agreement checkbox at all, and (b) the `/billing/checkout-intent` → `pending_checkouts` → `provisionUserFromPendingCheckout` pipeline never inserted `legal_document_acceptances` rows. The native (Apple IAP) path already worked correctly via `/auth/register`. This change mirrors the native pattern for web.

### Backend
- **DB**: 3 nullable columns on `pending_checkouts` — `accepted_coc_version`, `accepted_terms_version`, `accepted_privacy_version` (`lib/db/src/schema/billing.ts`).
- **Safety net**: `ensurePendingCheckoutAcceptanceColumns()` — idempotent `ADD COLUMN IF NOT EXISTS` block in `artifacts/api-server/src/index.ts`, wired into `main()` before `listen`. Verified to run cleanly on boot.
- **`POST /billing/checkout-intent`**: `checkoutIntentSchema` now accepts the 3 optional version strings; validates them via a single composite-IN query against `legal_document_versions` BEFORE Stripe customer/sub creation, then persists them onto the `pending_checkouts` row.
- **`provisionUserFromPendingCheckout`**: After user insert, inserts 3 `legal_document_acceptances` rows with `onConflictDoNothing` (relies on existing unique index on `user_id, kind, version`). Falls back to currently-published version when the pending row is null (legacy in-flight rows). IP is null at this layer (the webhook backstop has no client IP). Acceptance failures are logged but don't block provisioning; the CoC gate remains as backstop.

### Client
- `artifacts/communitas/src/lib/billing-api.ts` — 3 optional version fields on the `checkoutIntent` type.
- `artifacts/communitas/src/pages/checkout.tsx` — `agreeToTerms` checkbox + 3-version state in the web `CheckoutForm`, pre-fetched on mount via `legalApi.getWithFallback` (bundled-fallback so the checkbox is always actionable even on flaky network — same pattern as the native form). Subscribe button disabled until checked. All 3 versions sent in the `checkoutIntent` payload. Native IAP form unchanged.

### Out of Scope
- No retroactive backfill for already-charged web subscribers (one-time CoC re-prompt is acceptable).
- CoC gate logic, `/auth/register`, native IAP path, shim `/safety/code-of-conduct/*` endpoints, and dev Stripe plan syncing are all unchanged.

### Files Changed
- `lib/db/src/schema/billing.ts` — 3 new columns on `pending_checkouts`
- `artifacts/api-server/src/index.ts` — `ensurePendingCheckoutAcceptanceColumns` safety net
- `artifacts/api-server/src/routes/billing.ts` — schema, validation, provisioning
- `artifacts/communitas/src/lib/billing-api.ts`, `artifacts/communitas/src/pages/checkout.tsx`

---

## 2026-05-01 — Hard Subscription Gate + `pending_payment` Account Lifecycle (Task #259)

### Summary
A new account is no longer "free" until the subscription is paid. Registration creates the user with `signup_status = 'pending_payment'`; every member-facing data route is now wrapped in a server-side gate that returns `403 SUBSCRIPTION_REQUIRED` for non-paying / non-admin / non-comp users, and the client redirects them to `/checkout` (never paid) or `/app/billing?recover=1` (lapsed). Pending accounts that never pay within 7 days are hard-deleted by a daily sweep so the member directory stays accurate.

### Backend
- **DB**: Added `users.signup_status text NOT NULL DEFAULT 'active'` (`'active' | 'pending_payment' | 'inactive'`). Migration `008_add_signup_status.sql` is idempotent and backfills NULLs to `'active'`. A safety-net `ensureSignupStatusColumn()` runs on server startup.
- **Register handler** (`auth.ts`) now inserts `signupStatus: 'pending_payment'`. Admin-created members keep the schema default `'active'`.
- **Gate middleware** `artifacts/api-server/src/shared/subscription-gate.ts` exports `requireActiveSubscription`. Bypass: admin role, `users.complimentaryAccess`, or `user_subscriptions.status in ('active','trialing')`. Otherwise responds `403 { error: "Active subscription required", code: "SUBSCRIPTION_REQUIRED", requiresSubscription: true, subscriptionStatus, signupStatus, reason }` where `reason` is `"needs_signup"` (no subscription row at all) or `"needs_recovery"` (cancelled / past_due / etc.). 30-second in-memory TTL cache keyed by userId, invalidated by `invalidateSubscriptionGateCache(userId)` and by every `markUserSignupActive` call.
- **Routes gated**: full `feed/*` member surface (list, topics, create, edit/status/delete, comments, likes, votes, single card), `users/*` directory (`GET /users`, `/users/map`, `/users/:id`), every `messaging/*` route, the entire member-facing `streaming/*` surface (status, start, end, token, room-code, breakout peers/start/end/status/message, recordings, recordings topics, refresh-summary, playback), and `notifications/*` member endpoints (list, read, read-all, preferences, register/unregister-device). **Skipped**: `/auth/*`, `/billing/*`, `/legal/*`, `/safety/account/*`, profile self (`PATCH /users/me/*`, onboarding), every `requireRole("admin")` route.
- **First-payment flip** via `markUserSignupActive(userId)` (one-way) called from: Stripe `checkout.session.completed`, native checkout-confirm, Apple IAP verify, Google IAP verify, and admin comp-toggle ON. Each call also invalidates the gate cache for that user.
- **Admin pending endpoints** (registered BEFORE `/admin/members/:id` so `pending-count`/`pending/sweep` aren't shadowed by `parseInt(":id") = NaN → 400`):
  - `GET /admin/members/pending-count` → `{ count, sweepEligibleCount }` for the Pending Payment tab badge
  - `POST /admin/members/pending/sweep` → `{ processed }` — manual trigger
  - `DELETE /admin/members/:id/pending` — single hard-delete (409 if user has paid, been comped, or already gone)
  - The pending list itself reuses the existing list endpoint with `GET /admin/members?status=pending`
- `GET /admin/members` gains a `status=active|inactive|pending|all` filter (default `active`); `AdminMember` and `AdminMemberDetail` now expose `signupStatus`. `GET /auth/me` exposes `complimentaryAccess` (the client uses this to mirror the comp-bypass rule without waiting for `/billing/subscription`).
- **Sweep job** `artifacts/api-server/src/jobs/pending-payment-sweep.ts` — `SWEEP_DAYS = 7`, daily `setInterval` with a 90-second initial delay. Hard-deletes users where `signup_status = 'pending_payment'` AND `created_at < now() - 7 days` AND no `user_subscriptions` AND no `product_purchases` AND `complimentaryAccess = false`. Cascades `user_profiles` and `legal_document_acceptances` first. Always logs a heartbeat — including a zero-candidate line — so operators can confirm the schedule is firing.

### Client
- **`useSubscriptionAccess()`** (`artifacts/communitas/src/hooks/use-subscription-access.tsx`) — react-query-cached (`SUBSCRIPTION_ACCESS_QUERY_KEY`, 30s `staleTime`); returns `loading | allowed | needsSignup | needsRecovery` from `/auth/me` + `/billing/subscription`.
- **`<RequireActiveSubscription>`** wraps routes inside `ProtectedRoute`, BEFORE the existing `OnboardingGate`. Whitelist (querystring stripped before match): `/app/billing` and `/app/account-delete` only — logout is reachable via the recovery banner button rather than a dedicated route. `needsSignup` → `/checkout`, `needsRecovery` → `/app/billing?recover=1`.
- **`/app/account-delete`** — new dedicated page so a gated user always has a clean exit path even when they cannot/won't pay.
- **`AppShell`** — when `useIsForcedRecovery()` returns true, the shell renders a minimal layout (no sidebar / nav / dropdowns) so the recovery banner is the only thing on screen.
- **Billing page** — detects `?recover=1` and renders a forced-recovery banner ("Update payment to continue", Log out, Delete account links) and hides the plan switcher. On iOS the "Manage Subscription" button deep-links to `itms-apps://apps.apple.com/account/subscriptions` via `window.location.href` (opens the App Store app directly, no Safari hop). The iOS branch only renders when the platform is iOS, so there is no HTTPS fallback path in code; Google Play uses `https://play.google.com/store/account/subscriptions` separately.

### Files Changed
- `lib/db/migrations/008_add_signup_status.sql` (new)
- `lib/db/src/schema/users.ts` — `signupStatus` column
- `artifacts/api-server/src/index.ts` — `ensureSignupStatusColumn()`, sweep wiring + graceful shutdown
- `artifacts/api-server/src/shared/subscription-gate.ts` (new) — middleware, cache, `markUserSignupActive`
- `artifacts/api-server/src/jobs/pending-payment-sweep.ts` (new) — `runPendingPaymentSweep`, `deletePendingMember`, `countPendingMembers`, `start/stopPendingPaymentSweep`
- `artifacts/api-server/src/routes/auth.ts` — register sets `pending_payment`; checkout-confirm / IAP verify call `markUserSignupActive`; `/auth/me` returns `complimentaryAccess`
- `artifacts/api-server/src/routes/admin.ts` — `status` filter, `signupStatus` in responses, four new pending endpoints, comp-toggle flip
- `artifacts/api-server/src/routes/billing.ts` — Stripe `checkout.session.completed` calls `markUserSignupActive`
- `artifacts/api-server/src/routes/feed.ts`, `users.ts`, `messaging.ts`, `streaming.ts`, `notifications.ts` — `requireActiveSubscription` applied to member-only routes
- `lib/api-spec/openapi.yaml` — `signupStatus` on `AdminMember`/`AdminMemberDetail`, `complimentaryAccess` on `UserWithProfile`, `pending` value on admin members `status` query, four new pending endpoints
- `artifacts/communitas/src/hooks/use-subscription-access.tsx` (new)
- `artifacts/communitas/src/App.tsx` — `RequireActiveSubscription`, `SUBSCRIPTION_WHITELIST`, `/app/account-delete` route
- `artifacts/communitas/src/components/layout/AppShell.tsx` — `useIsForcedRecovery`, minimal recovery shell
- `artifacts/communitas/src/pages/app/billing.tsx` — `?recover=1` banner, hide plan switcher in forced mode, `itms-apps://` deep link
- `artifacts/communitas/src/pages/app/account-delete.tsx` (new)
- `artifacts/communitas/src/pages/admin/members.tsx` — Active / Pending Payment / Inactive tabs, "Run sweep now", per-row "Delete now"

### Notes
- The 30-second gate cache means a freshly paid user may need up to 30s before the gate sees them — acceptable trade-off vs. a per-request DB hit on every member route. The client also waits ≤30s because it shares the same TTL.
- Hard delete (not anonymise) is intentional: a pending_payment user has zero authored content by definition (the gate prevented them from posting), so there's nothing to preserve and PII removal is simpler.
- The pending-routes ordering caveat is load-bearing — moving `/admin/members/:id` above the literal pending paths would break the badge endpoint silently. There is a comment in `admin.ts` to this effect.

---

## 2026-04-23 — Admin "Regenerate AI Summary" Button on Past Streams

### Summary
Admins can now re-pull the AI summary for any past stream directly from the Past Streams page, in place. Fixes a regression from a previous abandoned attempt where clicking the button caused a full page navigation back to the homepage.

### Changes
- **Backend** — Extended `POST /api/streaming/recordings/:id/refresh-summary` with an opt-in `?force=1` (or `?force=true`) query parameter:
  - Force mode is **admin-only**; non-admin requests with the flag return `403` with no silent downgrade (so admins get a clear signal if their session has expired).
  - Force mode bypasses the existing "summary already exists" short-circuit so a stale or wrong summary can be re-pulled and overwritten.
  - Force mode uses its own **30-second** per-session cooldown, tracked in a new `adminForceRefreshCooldown` map fully independent of the existing 5-minute member auto-fallback cooldown — neither path can lock out the other (an auto-fallback can no longer block an admin for 5min, and an admin force can no longer block the auto-fallback for 30s).
  - 429 message now distinguishes the two paths ("try again in 30 seconds" vs "try again in a few minutes").
- **Frontend** — Admin-only **Regenerate** button rendered in the AI Summary panel of every Past Streams row. The panel now also renders for admins on rows with no summary yet, so the button is reachable when the 100ms summary never landed. Per-row spinner state via `Set<number>` so multiple rows can refresh in parallel. Successful refresh splices the new `summaryText` / `keyTopics` / `actionItems` into the row in place; failures surface the server message via destructive toast.
- **The original navigation bug** — Button is implemented as `<Button type="button">` with explicit `e.preventDefault()` + `e.stopPropagation()` in onClick, guaranteeing no form submission and no ancestor click handler can navigate. Verified via e2e test: URL stays on `/app/past-streams` across both clicks; second click within 30s shows the cooldown toast instead of navigating or 500-ing.
- **Auto-fallback** — Non-force callers (the existing on-page-load fallback for freshly-ended recordings) keep their original semantics: cached summaries returned, `recording_url` + `hms_session_id` required, 5-minute cooldown.

### Files Changed
- artifacts/api-server/src/routes/streaming.ts — `?force=1` parsing + admin gate, force bypass of summary-exists short-circuit, second `adminForceRefreshCooldown` map, path-specific 429 message
- artifacts/communitas/src/lib/streaming-api.ts — `refreshRecordingSummary(id, opts?: { force?: boolean })` appends `?force=1` when set; existing callers backward-compatible
- artifacts/communitas/src/pages/app/past-streams.tsx — admin-only Regenerate button (`data-testid="recording-regenerate-{id}"`), per-row regenerating state, in-place row splice on success, AI Summary panel always rendered for admins so the button is reachable on rows with no summary

### Notes
No schema changes. No webhook changes. The streaming endpoints are not currently described in `lib/api-spec/openapi.yaml`, so no orval codegen was run — see tech debt note in `docs/05-FEATURES.md`.

---

## 2026-04-21 — End-to-End iOS Push Notifications Debug + Admin Test Tool

### Summary
Multi-day debug arc that took iOS push notifications from "permission prompt never fires" all the way to "phone buzzes from production APNs". Final state: a TestFlight device receives both targeted test pushes (admin-only button) and real activity pushes (likes, comments, mentions, etc.) end-to-end via Apple's production APNs gateway.

### Root causes uncovered (in order of discovery)
1. **Capacitor proxy `.then()` probe** — `Promise.resolve(PushNotifications)` on iOS triggered the native bridge to probe `.then` on the plugin proxy, which the proxy interpreted as a method invocation and crashed the registration path. **Fix**: wrap the plugin in a plain object `{ plugin: PushNotifications }` so `Promise.resolve` doesn't see a thenable. (Earlier in the day, build 8 → 9.)
2. **`APNS_KEY` paste mangling** — the Apple `.p8` file's newlines were converted to spaces somewhere in the copy/paste path, producing `-----BEGIN PRIVATE KEY----- MIGTAg... -----END PRIVATE KEY-----` on a single line. OpenSSL refused with `ERR_OSSL_UNSUPPORTED`. **Fix**: a robust normalizer (`normalizeApnsKey`) that handles BOM, surrounding quotes, escaped `\n`, CRLF endings, double-base64, body-without-headers, **and the space-separated single-line variant**. Replaced raw `crypto.createSign` with `crypto.createPrivateKey` for clearer parse errors.
3. **`APNS_PRODUCTION` defaulted to sandbox** — server was hitting `api.sandbox.push.apple.com`, but TestFlight builds register **production** APNs tokens (App Store Connect rewrites the entitlement on upload regardless of local Xcode setting). APNs returned `400 BadDeviceToken` for every send. **Fix**: set `APNS_PRODUCTION=true` in production env so the server uses `api.push.apple.com`.
4. **Stale tokens marked inactive** — once `BadDeviceToken` was returned, the existing invalidation path (`APNS_INVALID_TOKEN_REASONS`) deactivated the row, so subsequent test sends short-circuited with "No active push tokens registered". **Fix**: re-launch the app to re-register a fresh production token after the env flip.

### Changes
- **New endpoint** `POST /api/notifications/test-self` (admin-only): sends a canned "Test push from Lions Not Sheep" notification to the calling admin's own active device tokens, intentionally bypassing the "don't notify yourself" rule used elsewhere. Returns `{ sent, failed, deviceCount }` so the UI can toast a per-device result.
- **New admin UI button** "Send Test Push" on the admin Overview page next to "Broadcast", with success/failure toasts pulled from the endpoint response.
- **Robust APNs key parsing** in `artifacts/api-server/src/shared/push.ts`:
  - `normalizeApnsKey()` accepts raw PEM, base64-encoded PEM, double-base64 (PEM-inside-base64), bare body without BEGIN/END markers, escaped `\n` literals, CRLF line endings, BOM, and surrounding quotes.
  - Switched to `crypto.createPrivateKey({ format: "pem" })` so the underlying OpenSSL error is surfaced once and clearly, rather than failing inside `Sign.sign`.
  - Warn-only logging when the normalized key still lacks `BEGIN`/`END` markers — never logs key material.
- **Startup config diagnostic** (`[apns] startup config: host=… topic=… APNS_PRODUCTION=…`) so we can verify on each deploy which APNs environment the running container will use, without exposing any secret.

### Files Changed
- artifacts/api-server/src/shared/push.ts — `normalizeApnsKey`, `createPrivateKey`, startup diagnostic, warn-only malformed-key log
- artifacts/api-server/src/routes/notifications.ts — `POST /notifications/test-self` admin endpoint
- artifacts/communitas/src/pages/admin/dashboard.tsx — "Send Test Push" button next to Broadcast, wrapped in flex container, toast on response
- artifacts/communitas/src/hooks/use-push-notifications.ts — `{ plugin: PushNotifications }` wrapper that fixed the original `.then()` proxy crash (committed earlier in the day)
- docs/04-CONTEXT.md — added `/notifications/test-self` row
- docs/05-FEATURES.md — added Admin "Send Test Push" feature row
- docs/08-INTEGRATION_PLAYBOOK.md — APNs section expanded with key-format flexibility, `APNS_PRODUCTION` semantics, TestFlight/App Store environment gotcha, BadDeviceToken troubleshooting
- replit.md — push-notifications section updated with new endpoint and the production env flag

### Production Environment Changes
- `APNS_PRODUCTION=true` set in production env (required permanently — every TestFlight + App Store install registers a production APNs token)
- `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID` re-pasted as base64 of the `.p8` file via `base64 -i AuthKey_*.p8 | pbcopy` to avoid the newline-mangling that started the debug arc

### Verification
- TestFlight build (build 9, `com.lionsnotsheep.brotherhood`) on iPhone, signed in as admin
- Tap "Send Test Push" → toast "Push sent to 1 of 1 device(s)" → phone receives "Test push from Lions Not Sheep" notification banner with badge increment
- Second account likes a post by the admin → admin's phone receives a real activity push

### Notes / Operator Cheatsheet
- **Re-pasting the .p8 key**: always use `base64 -i AuthKey_XXXXXXXXXX.p8 | pbcopy` then paste into the `APNS_KEY` secret. Avoid pasting the raw multi-line PEM directly — most editors and secret panes silently convert newlines to spaces.
- **`APNS_PRODUCTION` rule of thumb**: `true` for any environment that serves TestFlight or App Store users (so: production). `false`/unset only for an Xcode-Run dev build attached over USB.
- **`BadDeviceToken` from APNs** has only two real causes: (a) host/env mismatch (sandbox token to prod or vice versa), (b) bundle/topic mismatch. The server's `[apns] startup config` log line tells you immediately which host you're on; the device's bundle id is in Xcode → Signing & Capabilities.

---

## 2026-04-20 — Cinematic App Intro: New Static Splash + Animated React Intro (Task #89)

### Changes
- **New static native splash** (`resources/splash.png` + `splash-dark.png`, 2732×2732): white "LIONS NOT SHEEP" wordmark, 1100px wide (40.26% of canvas), centered on a `#111111` radial vignette with a soft red center glow at resting intensity. Divider and "THE BROTHERHOOD" subtitle are NOT baked into the splash — they reveal during the React intro. Previous splash preserved as `splash.previous.png`. All six iOS `Splash.imageset` variants regenerated (light + dark @1x/@2x/@3x).
- **New animated React intro** (`src/components/intro/AnimatedIntro.tsx`): ~2.2s cold-launch-only overlay. Transform + opacity animations only.
  - **Frame 0** matches the static splash: same vignette, same glow at the same resting intensity (0.32), wordmark sized at `40vmin` (the same 40.26% of the smaller viewport dimension that the splash uses — derived from the splash math via the shared `WORDMARK_VMIN` constant). Hand-off is continuous.
  - **Wordmark**: opacity 0.92 → 1.0 + scale 0.97 → 1.0 over 0.8s.
  - **Red glow pulse**: opacity 0.32 → 0.55 → 0.32 over 1.6s (always visible, just modulates).
  - **Hairline divider**: scaleX from center, delay 0.6s.
  - **"THE BROTHERHOOD" subtitle**: opacity + small `translateY`, delay 1.05s.
  - Holds, then overlay cross-fades out (~380ms).
- **Reduced-motion**: full final composition rendered at frame 0 with no internal motion; only overlay opacity 1 → 0 on exit (~280ms).
- **Auth-readiness gate**: Intro accepts a `holdForReadiness` prop bound to `useAuth().isLoading`. Even after the scripted timeline finishes, the overlay holds until auth resolves so the user never sees a flash of the loading spinner or login UI behind the intro before it dismisses. A 3s safety-net timer in `IntroOverlay` aborts and clears the overlay if the lazy intro chunk fails to load (offline cold launch, corrupt asset).
- **Manifest fix**: `public/manifest.webmanifest` icon entries had `"type": "image/png"` against `.webp` files (incorrect mime metadata). Fixed to `"image/webp"`.
- **Code-split** via `React.lazy` so the intro and its bundled wordmark asset (`src/assets/intro-wordmark.png`, white-on-transparent PNG generated from the brand wordmark) don't bloat the initial JS bundle on web.
- **Cold-launch-only gate** via module-level flag in `src/components/intro/intro-state.ts` — intro plays once per app process, never replays on tab switches, foreground/background cycles, or in-app navigation.
- **Native-only**: `IntroOverlay` is gated by `isNativePlatform`. Web/PWA never renders the intro.
- **Splash handoff**: introduced `IntroOverlay` that calls `hideSplashScreen()` on its first paint (after one rAF) so the Capacitor native splash hands off seamlessly to the animated React intro with no flash of black. `SplashController` now accepts a `deferred` prop and skips its own splash hide while the intro overlay is mounted.

### Files Changed
- artifacts/communitas/resources/splash.png + splash-dark.png (new dark vignette + white wordmark, both light and dark appearance)
- artifacts/communitas/resources/splash.previous.png (new — preserved prior version for reference)
- artifacts/communitas/ios/App/App/Assets.xcassets/Splash.imageset/Default@{1,2,3}x~universal~anyany{,-dark}.png (all six regenerated via `cap:assets`, both light and dark variants now show the new brand wordmark)
- artifacts/communitas/ios/App/App/capacitor.config.json (synced to source — `launchAutoHide:false`, `launchShowDuration:3000`)
- artifacts/communitas/src/components/intro/AnimatedIntro.tsx (new — wordmark settle + glow pulse, frame-0 parity with native static splash, reduced-motion fallback, `holdForReadiness` auth-gate)
- artifacts/communitas/src/components/intro/intro-state.ts (new — module-level "has played" flag)
- artifacts/communitas/src/assets/intro-wordmark.png (new — white-on-transparent "LIONS NOT SHEEP" wordmark; divider and subtitle are React DOM, not baked in)
- artifacts/communitas/src/lib/native-init.ts (added `{ immediate?: boolean }` option to `hideSplashScreen` so intro path bypasses the 1500ms minimum and achieves true first-paint hand-off)
- artifacts/communitas/src/App.tsx (lazy intro mount, `IntroOverlay` with auth-readiness binding + 3s lazy-load safety net, splash deferral coordination via `SplashController` `deferred` prop)
- artifacts/communitas/resources/MOBILE_BUILD.md (static splash design notes + animated intro section)

### Notes
- **Verification on device**: user runs `VITE_API_URL=https://members.lionsnotsheepbrotherhood.com pnpm --filter @workspace/communitas run cap:sync` then Archive in Xcode → Build 4 to TestFlight. New static splash should appear immediately on launch (Apple's launch image), then transition into the animated React intro for ~2.2s, then into the app.
- Android intro ships with the Android icon/splash work in follow-up #88.

---

## 2026-04-20 — iOS App Icon & Splash for TestFlight (Task #87)

### Changes
- **Replaced default Capacitor placeholder icon and splash** in the iOS asset catalogs with the real Lions Not Sheep branding (LNS lettermark icon + LIONS NOT SHEEP / THE BROTHERHOOD wordmark splash on dark vignette). Source artwork in `artifacts/communitas/resources/icon.png` (1024×1024) and `splash.png` (2732×2732) was already in place but had never been compiled into `Assets.xcassets/`.
- **Installed `@capacitor/assets@^3.0.5`** as a dev dependency in `@workspace/communitas` and added a wrapper script `pnpm --filter @workspace/communitas run cap:assets` that generates all iOS + Android icon/splash variants in a single command, with the brand background color (`#111111`) baked in for both light and dark appearances.
- **Removed leftover default Capacitor splash files** (`splash-2732x2732*.png`) from `Splash.imageset/` after regeneration so the Xcode build doesn't bundle them.
- **pnpm `sharp` override**: added `pnpm.overrides.sharp: "^0.33.5"` in root `package.json`. `@capacitor/assets` 3.x ships with `sharp@0.32.6`, which uses a build-time prebuild download that pnpm 10 silently skips — leading to "Cannot find module sharp-linux-x64.node" at runtime. Sharp 0.33+ ships per-platform binaries as proper optional deps, which pnpm resolves correctly.
- **Documentation**: rewrote the "Generate App Icons and Splash Screens" section of `MOBILE_BUILD.md` to point at the new `cap:assets` script, document the source-image requirements, note the `sharp` override, and add the cleanup step for old default files. Includes guidance for re-running on brand changes (e.g. The Den re-skin).

### Files Changed
- artifacts/communitas/package.json (`@capacitor/assets` devDep + `cap:assets` script)
- artifacts/communitas/ios/App/App/Assets.xcassets/AppIcon.appiconset/ (new icon image + Contents.json)
- artifacts/communitas/ios/App/App/Assets.xcassets/Splash.imageset/ (new Default@{1,2,3}x universal anyany variants + dark variants + Contents.json; removed old splash-2732x2732\*.png)
- artifacts/communitas/resources/MOBILE_BUILD.md
- package.json (pnpm.overrides.sharp)

### Notes
- `LaunchScreen.storyboard` references the `Splash` imageset by name and required no edits — it picks up the new images automatically.
- No `cap sync` required for icon/splash regeneration since the generator writes directly into the native iOS asset catalog.
- For verification: `npx cap open ios` → File → Packages → Reset Package Caches → Product → Archive → upload to TestFlight. Icon appears in TestFlight within minutes; on the home screen on next install.

---

## 2026-04-20 — Apple/Google IAP Renewal-Failure Handling (Task #82)

### Changes
- **Apple App Store Server-to-Server v2 webhook** at `POST /billing/iap/webhook`: JWS verification with Apple cert chain, asserts `bundleId` and `environment` (Production/Sandbox) JWT claims via `getAppleEnvironment()` (accepts `APPLE_IAP_ENV` or `APPLE_IAP_ENVIRONMENT`)
- **Google Play Real-Time Developer Notifications** at `POST /billing/iap/google/notifications`: shared-secret token (`GOOGLE_RTDN_VERIFICATION_TOKEN`) plus optional Pub/Sub OIDC audience verification (`GOOGLE_RTDN_OIDC_AUDIENCE`); fetches latest state from Android Publisher API
- **Billing-retry / grace handling**: new `user_subscriptions.inBillingRetry` boolean — set on `DID_FAIL_TO_RENEW` / `SUBSCRIPTION_IN_GRACE_PERIOD` / `SUBSCRIPTION_ON_HOLD` while keeping `status='active'` so paid features remain accessible. Cleared on `DID_RENEW` / `DID_RECOVER` / `SUBSCRIPTION_RECOVERED` (also re-assigns purchase roles, clears `cancelledAt`)
- **Subtype-aware mappings**: Apple `DID_CHANGE_RENEWAL_STATUS` (auto-renew on/off), explicit `DID_RECOVER` → renewed; tolerant numeric/string `expiresDate` parsing; fallback to `signedRenewalInfo`
- **Idempotent audit log**: `iap_webhook_events` table with unique `(platform, event_id)` (migration `004_add_iap_webhook_events.sql`)
- **Reliability**: handlers return HTTP **503** on transient processing failures and **delete** the reserved idempotency row first so Apple/Pub-Sub retries aren't silently dropped by ON CONFLICT
- **Member UI**: IAP-specific renewal-failure banner on `/app/billing` with deep links to App Store / Play Store subscription management
- **Admin UI**: `/admin/billing` IAP health tile (last event per platform, 30-day totals/error counts, 20 most recent events) backed by `GET /admin/iap/health`
- **OpenAPI**: typed Pub/Sub request body for Google webhook; structured `IapWebhookEvent` / `IapPlatformHealth` / `IapHealthTotalRow` schemas; `/admin/iap/health` `recent` payload now includes `eventId` and `subscriptionId` to match schema; orval client regenerated

### Files Changed
- artifacts/api-server/src/routes/billing.ts (new webhook handlers + admin health endpoint + 503 retry semantics)
- artifacts/api-server/src/shared/plan-gate.ts (entitlement check honors `status='active'` during billing retry)
- artifacts/communitas/src/pages/app/billing.tsx (renewal-failure banner, store deep links)
- artifacts/communitas/src/pages/admin/billing.tsx (IAP health tile + matching local type)
- artifacts/communitas/src/lib/billing-api.ts
- lib/db/src/schema/billing.ts (`inBillingRetry` column + `iap_webhook_events` table)
- lib/db/migrations/004_add_iap_webhook_events.sql
- lib/api-spec/openapi.yaml (typed Pub/Sub body + IAP schemas) + regenerated orval client
- docs/02-BUSINESS_RULES.md, docs/04-CONTEXT.md, docs/05-FEATURES.md, docs/08-INTEGRATION_PLAYBOOK.md, docs/10-DATA_MODEL.md, docs/01-ARCHITECTURE.md, replit.md

### Notes
- New env vars: `APPLE_IAP_ENV` / `APPLE_IAP_ENVIRONMENT`, `GOOGLE_RTDN_VERIFICATION_TOKEN`, `GOOGLE_RTDN_OIDC_AUDIENCE` (optional), `VITE_ANDROID_PACKAGE_NAME`
- Canceled follow-ups: #85 (IAP failure email) and #86 (native iOS dashboard banner) per user

---

## 2026-04-17 — iOS Native Project + First Successful Archive

### Changes
- Created `ios/` native project via `npx cap add ios` with bundle ID `com.lionsnotsheep.brotherhood`, Swift Package Manager based (no CocoaPods)
- 12 Capacitor plugins wired into SPM Package.swift, plus `cordova-plugin-purchase` via Capacitor's Cordova bridge
- **Resolved cross-platform pnpm native binary issues** by declaring darwin/linux arm64+x64 binaries as explicit `optionalDependencies` in root `package.json` for: `@rollup/rollup-*`, `lightningcss-*`, `@esbuild/*` (pinned exactly to esbuild host version, e.g. `0.27.3`), `@tailwindcss/oxide-*`. Lockfile now references all platform binaries → reliable installs on Mac without `.npmrc` `supported-architectures` quirks
- **Upgraded `@capawesome/capacitor-file-picker` from `^7.2.0` → `^8.0.0`** to match Capacitor 8 / `capacitor-swift-pm 8.x` (v7 required swift-pm 7.x → SPM resolution conflict with cordova-plugin-purchase)
- Updated root `.npmrc` with `supported-architectures` for darwin/linux + arm64/x64 (belt-and-suspenders; the explicit optionalDependencies above are the actual fix)
- Mac developer flow validated: `git clone` → `pnpm install` → `pnpm --filter @workspace/communitas run cap:sync` → `cap open ios` → Xcode Reset Package Caches → Product → Archive succeeds

### Files Changed
- package.json (added optionalDependencies block for native binaries)
- pnpm-lock.yaml (regenerated with all platform binaries)
- artifacts/communitas/package.json (file-picker bumped to ^8.0.0, @capacitor/ios added)
- artifacts/communitas/ios/* (entire native iOS project — generated, gitignored cordova plugin folder)
- .npmrc (supported-architectures for darwin/linux arm64+x64)
- artifacts/communitas/resources/MOBILE_BUILD.md (added "Mac Developer Setup & Troubleshooting" section)

### Notes for The Den (second app deployment)
This same playbook applies. To clone for The Den:
1. Change `capacitor.config.ts` `appId` + `appName`
2. Re-run `npx cap add ios` from a clean state
3. Swap `ios/App/App/Assets.xcassets/AppIcon.appiconset/` icons
4. New Apple Developer app record + APNs key for the Den bundle ID
5. The native binary + file-picker fixes carry over automatically via the shared root package.json/lockfile

---

## 2026-04-14 — 100ms SDK Native Optimizations (Task #59)

### Changes
- Added native permission pre-check (camera + microphone) before joining or starting a live stream on Capacitor
- Camera permissions use `@capacitor/camera` native plugin; microphone uses `getUserMedia()` through the Capacitor WebView bridge
- Added `@capacitor-community/keep-awake` integration — screen stays on during active stream, disabled on leave
- Added background/interruption handling: `visibilitychange` + Capacitor `appStateChange` disable video tracks while preserving audio on background/call interruption
- Added safe area CSS (`env(safe-area-inset-*)`) to fullscreen stream container for iOS notch/Dynamic Island/home indicator
- All native code gated by `isNativePlatform` — web builds unaffected

### Files Changed
- artifacts/communitas/src/pages/app/stream.tsx (permission pre-check, keep-awake, background handler, safe area CSS)
- artifacts/communitas/src/lib/capacitor.ts (requestStreamPermissions, enableKeepAwake, disableKeepAwake)

---

## 2026-04-13 — Fix Image Uploads Displaying as Video Players (Bug Fix)

### Changes
- Images uploaded via web were rendering as broken video players — root cause: `requireAuth` (Bearer-only) on `GET /storage/objects/*` blocked `<img>` tags
- Created `requireAuthWithQueryToken` middleware: accepts both Bearer header and `?token=` query param
- Scoped `requireAuthWithQueryToken` to `GET /storage/objects/*` only — all other routes remain Bearer-only
- Added `getAuthenticatedMediaUrl()` utility that appends `?token=JWT` to media URLs
- Updated `ContentCard` and feed rendering to use authenticated media URLs
- Replaced broken image→video fallback in `AdaptiveMedia` with a proper error state

### Files Changed
- artifacts/api-server/src/shared/auth.ts (added requireAuthWithQueryToken middleware)
- artifacts/api-server/src/routes/storage.ts (switched objects route to requireAuthWithQueryToken)
- artifacts/communitas/src/lib/storage-api.ts (added getAuthenticatedMediaUrl utility)
- artifacts/communitas/src/components/feed/ContentCard.tsx (use authenticated media URLs)
- artifacts/communitas/src/components/feed/AdaptiveMedia.tsx (replaced broken fallback with error state)

---

## 2026-04-13 — Native Image & Video Upload (Task #58)

### Changes
- Photos via `@capacitor/camera` (`Camera.getPhoto()`) with Base64 result type
- Video library selection via `@capawesome/capacitor-file-picker` (`FilePicker.pickVideos()`)
- Video recording via `input[capture=environment]` (no Capacitor plugin exists for video capture)
- Created `NativeMediaActionSheet` component with 4 options: Take Photo, Choose from Library, Take Video, Choose Video
- Created `PermissionDeniedError` class for surfacing permission issues across upload components
- Integrated into `CreatePostForm`, `AvatarUploader`, `FileUploader`
- Platform-gated: native action sheet on Capacitor, standard file input on web

### Files Changed
- artifacts/communitas/src/lib/capacitor.ts (pickNativePhoto, pickNativeVideo, recordNativeVideo, checkCameraPermissions, PermissionDeniedError)
- artifacts/communitas/src/components/upload/NativeMediaActionSheet.tsx (new)
- artifacts/communitas/src/components/feed/CreatePostForm.tsx (native media integration)
- artifacts/communitas/src/components/upload/AvatarUploader.tsx (native photo picker)
- artifacts/communitas/src/components/upload/FileUploader.tsx (native media picker)

---

## 2026-04-12 — Native Video Player (Task #57)

### Changes
- Installed `@capgo/capacitor-video-player` for fullscreen native video playback on iOS/Android
- Created `playNativeVideo()` utility in `capacitor.ts` — launches native player from URL
- `AdaptiveMedia` component attempts native playback first on Capacitor, falls back to HTML5 video
- Native player handles HLS/MP4 with native controls, picture-in-picture, and AirPlay

### Files Changed
- artifacts/communitas/src/lib/capacitor.ts (playNativeVideo)
- artifacts/communitas/src/components/feed/AdaptiveMedia.tsx (native video player integration)

---

## 2026-04-12 — Fix iOS Badge Count & APNs Token Invalidation (Task #56)

### Changes
- APNs client now properly handles connection lifecycle and reuses HTTP/2 connections
- Invalid device tokens (`410 Gone`, `400 BadDeviceToken`) are auto-deactivated in `device_push_tokens`
- iOS badge count sent with each push notification based on user's unread notification count
- Improved error handling and logging for APNs delivery failures

### Files Changed
- artifacts/api-server/src/shared/push.ts (APNs connection management, badge count, token invalidation)

---

## 2026-04-11 — Fix Push Notification Tap Routing (Task #55)

### Changes
- Push notification taps now deep-link to the correct page based on notification type and `relatedId`
- Added feed scroll-to-post feature: navigating to `/app?post=<cardId>` highlights and scrolls to the specific post
- Notification types route to: feed posts, messages/conversations, course pages, profile
- Native init module registers tap handler via `PushNotifications.addListener('pushNotificationActionPerformed')`

### Files Changed
- artifacts/communitas/src/lib/native-init.ts (push tap routing logic)
- artifacts/communitas/src/pages/app/feed.tsx (scroll-to-post with highlight animation)

---

## 2026-04-11 — Push Token Cleanup on Logout (Task #54)

### Changes
- Logout now calls `DELETE /notifications/unregister-device` to deactivate the push token server-side
- Prevents push notifications from being sent to devices after the user has logged out
- Token and auth header properly handled during unregistration

### Files Changed
- artifacts/communitas/src/hooks/use-auth.tsx (unregister device on logout)
- artifacts/api-server/src/routes/notifications.ts (unregister-device endpoint)

---

## 2026-04-11 — Fix WebSocket Connection for Native Builds (Task #53)

### Changes
- WebSocket URL construction now uses `getApiBaseUrl()` from capacitor utilities
- Converts `https://` to `wss://` and `http://` to `ws://` for native Capacitor builds
- Fixes WSS connection failures when running inside the native app shell

### Files Changed
- artifacts/communitas/src/contexts/WebSocketContext.tsx (native-aware WS URL construction)

---

## 2026-04-10 — Fix API Base URL for Native Capacitor Builds (Task #52)

### Changes
- `getApiBaseUrl()` in `capacitor.ts` returns configured `VITE_API_URL` on native platform, local origin-based URL on web
- All API calls use this base URL for correct routing in both native and web contexts
- Prevents API calls from hitting `capacitor://localhost` on iOS or `http://localhost` on Android

### Files Changed
- artifacts/communitas/src/lib/capacitor.ts (getApiBaseUrl for native/web)
- artifacts/communitas/src/lib/api.ts (use getApiBaseUrl)

---

## 2026-04-10 — Capacitor Mobile App Setup (Task #51)

### Changes
- Set up Capacitor with app ID `com.lionsnotsheep.brotherhood`, web dir `dist/public`
- Splash screen: dark background with LNS logo
- Status bar styling for iOS/Android
- Push notifications: FCM (Android) and APNs HTTP/2 JWT (iOS)
- Device token registration via `POST /notifications/register-device` with platform detection
- Backend push sending via `firebase-admin` (FCM) and native HTTP/2 APNs client
- Created `device_push_tokens` database table for token storage
- Native init module at `src/lib/native-init.ts` for plugin initialization
- Push registration hook at `src/hooks/use-push-notifications.ts`
- Build scripts: `cap:sync`, `cap:copy`, `cap:add:ios`, `cap:add:android`
- Platform detection utilities in `src/lib/capacitor.ts`

### Files Changed
- artifacts/communitas/capacitor.config.ts (new)
- artifacts/communitas/src/lib/capacitor.ts (platform detection, native utilities)
- artifacts/communitas/src/lib/native-init.ts (new — plugin initialization)
- artifacts/communitas/src/hooks/use-push-notifications.ts (new — token registration)
- artifacts/api-server/src/shared/push.ts (new — FCM/APNs push delivery)
- artifacts/api-server/src/routes/notifications.ts (register-device, unregister-device endpoints)
- lib/db/src/schema/users.ts (device_push_tokens table)

---

## 2026-04-09 — Wire Brand Identity to Frontend (Task #49)

### Changes
- Frontend dynamically applies admin-configured brand colors, gradients, and fonts from app settings
- Password reset page uses dynamic brand gradient colors
- `PlatformSettingsProvider` context fetches settings via public `GET /api/app/settings`

### Files Changed
- artifacts/communitas/src/hooks/use-platform-settings.tsx (new — settings context provider)
- artifacts/communitas/src/App.tsx (PlatformSettingsProvider wrapper)

---

## 2026-04-09 — Admin Settings Expansion & Feature Toggles (Task #48)

### Changes
- Expanded admin settings page with Brand Identity section (gradients, colors, fonts, logo)
- Added feature toggles for feed, messaging, LMS, streaming, referral, agents
- Added registration toggle (open registration on/off)
- Added content defaults (member polls enabled/disabled)
- `PlatformSettingsProvider` dynamically filters navigation in AppShell and AdminShell based on enabled sections
- Server-side guard prevents poll creation when polls are disabled in settings
- Public `GET /api/app/settings` endpoint for frontend to read enabled features

### Files Changed
- artifacts/api-server/src/routes/admin.ts (GET /app/settings, GET /app/brand-logo, PATCH /admin/settings)
- artifacts/communitas/src/components/layout/AppShell.tsx (dynamic nav filtering)
- artifacts/communitas/src/components/layout/AdminShell.tsx (dynamic nav filtering)
- artifacts/communitas/src/hooks/use-platform-settings.tsx (PlatformSettingsProvider)

---

## 2026-04-08 — Admin Content Page Pagination (Task #47)

### Changes
- Admin content moderation page now uses cursor-based pagination
- Prevents loading all cards at once for communities with large content volumes

### Files Changed
- artifacts/communitas/src/pages/admin/content.tsx (pagination integration)

---

## 2026-04-08 — Admin Members List Pagination (Task #46)

### Changes
- Admin members list now uses cursor-based pagination with search
- Prevents loading all members at once for large communities

### Files Changed
- artifacts/communitas/src/pages/admin/members.tsx (pagination integration)

---

## 2026-04-07 — Graceful Server Shutdown (Task #44)

### Changes
- Server handles SIGTERM/SIGINT for graceful shutdown
- WebSocket connections cleanly closed on shutdown
- Database pool drained before process exit

### Files Changed
- artifacts/api-server/src/index.ts (shutdown handlers)
- artifacts/api-server/src/ws.ts (WS cleanup on shutdown)

---

## 2026-04-07 — Email Verification on Registration (Task #43)

### Changes
- Email verification sent on registration with SHA-256 hashed token, 24-hour expiry
- Resend verification endpoint with cooldown
- Verification banner displayed for unverified users
- `GET /auth/verify-email` endpoint validates token and marks user verified

### Files Changed
- artifacts/api-server/src/routes/auth.ts (verify-email, resend-verification endpoints)
- lib/db/src/schema/users.ts (email verification fields)

---

## 2026-04-07 — Password Reset Flow (Task #42)

### Changes
- `POST /auth/forgot-password` sends password reset email via SendGrid
- `POST /auth/reset-password` validates token and updates password
- Tokens use SHA-256 hashing with 1-hour expiration
- Created `password_reset_tokens` table (or used email_verifications with type)

### Files Changed
- artifacts/api-server/src/routes/auth.ts (forgot-password, reset-password endpoints)

---

## 2026-04-07 — Security Hardening (Task #41)

### Changes
- Added `helmet` middleware for HTTP security headers
- Added `express-rate-limit`: 20 req/15min on auth routes, 200 req/15min general
- Added configurable CORS via `ALLOWED_ORIGINS` environment variable
- Global error handler prevents stack trace leaks in production
- Centralized environment validation and startup service summary

### Files Changed
- artifacts/api-server/src/app.ts (helmet, rate limiting, CORS, error handler)
- artifacts/api-server/src/routes/auth.ts (rate limit applied)
- artifacts/api-server/src/shared/auth.ts (CORS config)
- artifacts/api-server/src/index.ts (startup validation, service summary)

---

## 2026-04-06 — Auth Guards & Feed Protection (Task #40)

### Changes
- Changed `GET /feed` and `GET /feed/topics` from `optionalAuth` to `requireAuth` middleware — feed is now members-only
- Logout now calls `queryClient.clear()` to wipe React Query cache, preventing stale data from leaking across sessions
- `isLoading` in the auth hook scoped to `!!token && isLoading` so unauthenticated users see the login page immediately instead of a loading spinner
- Updated `docs/04-CONTEXT.md` feed auth column from "No" to "JWT"
- Added new section 4 "Feed Access" to `docs/02-BUSINESS_RULES.md` (renumbered subsequent sections)

### Files Changed
- artifacts/api-server/src/routes/feed.ts (optionalAuth → requireAuth on GET /feed and GET /feed/topics)
- artifacts/communitas/src/hooks/use-auth.tsx (queryClient.clear on logout, scoped isLoading)
- docs/04-CONTEXT.md (feed auth column updated)
- docs/02-BUSINESS_RULES.md (new Feed Access section)

---

## 2026-04-06 — Sidebar Spacing Fix (Task #39)

### Changes
- Fixed large empty gap in AppShell and AdminShell sidebars by changing nav from `flex-1` to `min-h-0 overflow-y-auto`
- Added conditional spacer `[@media(min-height:900px)]:flex-1` between nav and bottom controls
- Bottom controls (avatar, settings) now pin to the bottom only on tall screens (≥900px viewport height)
- On shorter screens, bottom controls flow naturally after nav items — no wasted space
- Mobile AdminShell sheet layout unchanged

### Files Changed
- artifacts/communitas/src/components/layout/AppShell.tsx (sidebar nav flex/overflow, conditional spacer)
- artifacts/communitas/src/components/layout/AdminShell.tsx (same sidebar spacing pattern)

---

## 2026-04-06 — Broadcast Center: Audience Targeting & DM Delivery

### Changes
- Upgraded admin Broadcast Center with audience targeting and dual delivery modes
- Added `POST /admin/broadcast` endpoint supporting notification and DM delivery with audience filters
- Added `POST /admin/broadcast/preview` for real-time recipient count preview
- Added `GET /admin/broadcast/filters` returning available subscription plans and community roles
- Audience filters: subscription plan, community role, location (ilike), recent activity, inactivity, join date
- Filters use set intersection — each active filter narrows the audience (AND logic)
- Activity/inactivity filters use `cards` + `card_comments` tables (no `lastLoginAt` field exists)
- DM delivery creates/reuses DM conversations per recipient, sends message, triggers WebSocket events
- Notification delivery uses batch inserts (100 per batch) for performance
- Frontend dialog upgraded: delivery mode toggle, audience selector, filter panel, live preview count, two-step confirm flow
- Added inline comments explaining complex filtering and DM deduplication logic

### Files Changed
- artifacts/api-server/src/routes/notifications.ts (3 new endpoints, getFilteredUserIds helper, DM broadcast logic)
- artifacts/communitas/src/pages/admin/dashboard.tsx (rewritten Broadcast Center dialog with filters, preview, confirm)

---

## 2026-04-04 — Signed URL Media Serving (Task #22)

### Changes
- Private object storage files (avatars, uploads) now served via time-limited GCS signed URLs instead of raw object paths
- Added `signObjectURL()` utility in `objectStorage.ts` — generates 1-hour GCS signed GET URLs
- Added `resolveMediaUrl()` and `resolveMediaUrls()` exported helpers for single/batch URL resolution
- `buildProfileResponse()` resolves `avatarUrl` to a signed URL before returning profile data
- `GET /auth/me` resolves avatar URL via the same signed URL flow
- Database continues to store raw `objectPath` values; signing happens at API response time
- Graceful fallback: if signing fails, the original path is returned

### Files Changed
- artifacts/api-server/src/lib/objectStorage.ts (added signObjectURL, resolveMediaUrl, resolveMediaUrls)
- artifacts/api-server/src/routes/users.ts (buildProfileResponse uses resolveMediaUrl)
- artifacts/api-server/src/routes/auth.ts (GET /auth/me resolves avatar URL)

---

## 2026-04-04 — Enhanced Member Profiles & Location Autocomplete (Tasks #18–#20)

### Changes
- Added 7 new columns to `user_profiles`: `introVideoUrl`, `interests`, `lookingFor`, `haveToOffer`, `instagramUrl`, `twitterUrl`, `linkedinUrl`
- Profile page displays and edits all enhanced fields with proper validation
- Added Nominatim-powered location autocomplete with debounced city search and dropdown suggestions
- Membership nav link moved from sidebar to avatar dropdown menu (desktop) and below Settings (mobile)
- Profile save now invalidates React Query cache to reflect changes immediately across the app

### Files Changed
- lib/db/src/schema/users.ts (added 7 new user_profiles columns)
- artifacts/api-server/src/routes/users.ts (PATCH /users/me/profile accepts new fields)
- artifacts/communitas/src/pages/app/profile.tsx (enhanced profile form, location autocomplete, cache invalidation)
- artifacts/communitas/src/components/layout/AppShell.tsx (membership nav moved to avatar dropdown)

---

## 2026-04-04 — Interactive Member Map with Clustering, Filters & Proximity Search

### Changes
- Added `latitude` (real), `longitude` (real), `showOnMap` (boolean) columns to `user_profiles` table
- Created Nominatim geocoding service (`geocoding.ts`) — auto-geocodes location on profile save, city-level precision
- Added `GET /api/users/map` endpoint returning members with coordinates and roles (batch role fetch, no N+1)
- Updated `PATCH /users/me/profile` to accept `showOnMap` toggle and auto-geocode location changes
- Added `latitude`, `longitude`, `showOnMap` to all profile response objects via shared `buildProfileResponse()`
- Built full map page at `/app/map` with:
  - Dark-themed CartoDB tiles matching brand aesthetic
  - Dynamic grid-based clustering that adjusts with zoom level
  - Cluster markers with member counts, click-to-zoom
  - Individual member pin popups: avatar, name, roles, bio, "View Profile" link
  - Filter panel: role badges, heat map toggle, "Near Me" proximity search with radius slider
  - Heat map mode: translucent circles sized by cluster density
  - Split view: map + scrollable member list sidebar with click-to-fly navigation
  - Haversine distance calculation for client-side proximity filtering
- Added "Map" nav item to AppShell sidebar (Map icon, between Referrals and Directory)
- Added "Show on member map" toggle to profile page with privacy description
- Added Leaflet popup CSS overrides for dark theme styling
- Updated OpenAPI spec with MapMember schema, getMapMembers endpoint, profile location fields
- Ran codegen to regenerate API client types
- Seeded 6 existing members with US city locations and coordinates

### Files Changed
- lib/db/src/schema/users.ts (added latitude, longitude, showOnMap columns)
- artifacts/api-server/src/services/geocoding.ts (new — Nominatim geocoding)
- artifacts/api-server/src/routes/users.ts (map endpoint, geocoding on profile save, buildProfileResponse)
- artifacts/communitas/src/pages/app/map.tsx (new — full map page)
- artifacts/communitas/src/components/map/MemberMap.tsx (new — map rendering, clustering)
- artifacts/communitas/src/components/map/MapFilters.tsx (new — filter panel)
- artifacts/communitas/src/components/map/MemberListSidebar.tsx (new — split view list)
- artifacts/communitas/src/pages/app/profile.tsx (added showOnMap toggle)
- artifacts/communitas/src/components/layout/AppShell.tsx (added Map nav item)
- artifacts/communitas/src/App.tsx (added /app/map route)
- artifacts/communitas/src/index.css (Leaflet dark theme overrides)
- lib/api-spec/openapi.yaml (MapMember schema, getMapMembers, profile fields)

---

## 2026-04-04 — Product Cards — Purchasable Content in Feed (Task 15)

### Changes
- Added `product` card type to the feed system with validated metadata (price, inventory, stripePriceId, purchaseCount)
- Created `product_purchases` database table to track one-time product purchases
- Added `POST /api/billing/product-checkout` endpoint for Stripe one-time payment Checkout Sessions
- Added `GET /api/billing/product-purchases` endpoint for users to check their completed purchases
- Extended Stripe webhook handler to process product purchases: marks purchase completed, decrements inventory, increments purchase count, auto-assigns roles via purchaseProductIds
- Added `assignProductPurchaseRoles` helper for role auto-assignment based on product Stripe price IDs
- Added admin "Create Product" dialog on the Content Moderation page with fields: title, description, price (USD), inventory, Stripe price ID, topic, visibility, status
- Admin content table now shows product metadata (price, units sold, inventory remaining) inline
- Updated `ProductBody` feed component with real purchase flow: calls product-checkout, redirects to Stripe, shows "Purchased"/"Sold Out" states
- Updated OpenAPI spec with billing tag, product-checkout and product-purchases endpoints, and related schemas
- Ran codegen to generate `useProductCheckout` and `useGetProductPurchases` React Query hooks

### Files Changed
- lib/db/src/schema/billing.ts (added productPurchases table)
- artifacts/api-server/src/routes/feed.ts (added product type to createCardSchema with metadata validation)
- artifacts/api-server/src/routes/billing.ts (product checkout, product purchases list, webhook handler, role assignment)
- artifacts/communitas/src/pages/admin/content.tsx (CreateProductDialog, product info in table rows)
- artifacts/communitas/src/components/feed/ContentCard.tsx (wired ProductBody with checkout, purchased/sold-out states)
- lib/api-spec/openapi.yaml (billing tag, product-checkout, product-purchases endpoints, schemas)
- lib/api-client-react/src/generated/api.ts (regenerated)
- lib/api-zod/src/generated/types/index.ts (regenerated)
- docs/04-CONTEXT.md (added new billing endpoints)
- docs/05-FEATURES.md (marked product cards as complete)
- docs/08-INTEGRATION_PLAYBOOK.md (added Product Checkout flow documentation)

---

## 2026-04-04 — Avatar File Upload on Profile (Task 14)

### Changes
- Replaced the manual "Avatar URL" text input on the profile page with a proper file upload widget
- Created AvatarUploader component that wraps the existing object storage upload flow (requestUploadUrl → uploadToPresignedUrl → verifyUpload)
- Avatar displays as a circular preview with a camera overlay on hover; clicking opens a file picker
- Accepts only image files (JPEG, PNG, GIF, WebP) up to 10MB
- Shows upload progress bar during upload; updates avatar preview immediately on success
- On successful upload, the profile is immediately persisted to the backend via updateProfile mutation (no manual Save required)
- Relaxed avatarUrl schema validation from z.string().url() to z.string() to support relative object storage paths

### Files Changed
- artifacts/communitas/src/components/upload/AvatarUploader.tsx (new avatar upload widget)
- artifacts/communitas/src/components/upload/index.ts (added AvatarUploader export)
- artifacts/communitas/src/pages/app/profile.tsx (replaced URL input with AvatarUploader, auto-save on upload)
- artifacts/api-server/src/routes/messaging.ts (added senderAvatarUrl to message queries and WebSocket broadcasts)
- artifacts/api-server/src/routes/feed.ts (replaced NULL authorAvatarUrl with actual profile join)
- artifacts/communitas/src/pages/app/messages.tsx (added AvatarImage to message avatars)

---

## 2026-04-04 — Member Profile View & Role Badges (Task 12)

### Changes
- New reusable `RoleBadges` component at `components/unified/RoleBadges.tsx` renders colored badge pills using each role's `color` field with transparent background
- New member profile page at `/app/members/:id` showing avatar, name, username, bio, location, website, join date, role badges, and recent published posts
- Member directory cards are now clickable — navigates to the member's profile page
- Role badges wired into: member directory cards (below name), feed post author area (next to name), and own profile page (replacing inline badge markup)
- Feed API (`GET /api/feed`) now returns author roles via batch-fetched role assignments for all authors in the response
- `GET /api/users/:id` now returns `courseEnrollments` array with course name, status, and progress
- `UserSummary` OpenAPI schema updated with optional `roles` array; `UserWithProfile` schema updated with optional `courseEnrollments` array
- Added `CourseEnrollmentSummary` schema to OpenAPI spec; API client regenerated
- Back navigation button on member profile returns to the directory

### Files Changed
- artifacts/communitas/src/components/unified/RoleBadges.tsx (new reusable component)
- artifacts/communitas/src/pages/app/member-profile.tsx (new member profile page)
- artifacts/communitas/src/pages/app/members.tsx (clickable cards, role badges)
- artifacts/communitas/src/components/feed/ContentCard.tsx (author role badges)
- artifacts/communitas/src/pages/app/profile.tsx (use RoleBadges component)
- artifacts/communitas/src/App.tsx (added /app/members/:id route)
- artifacts/api-server/src/routes/feed.ts (batch-fetch author roles)
- lib/api-spec/openapi.yaml (UserSummary roles field)
- lib/api-client-react/src/generated/api.ts (regenerated)
- lib/api-zod/src/generated/ (regenerated)

---

## 2026-04-04 — Feed Infinite Scroll & Frosted Glass Header (Task 13)

### Changes
- Feed page now uses cursor-based infinite pagination via `useInfiniteQuery` — "Load more" button appears when more content is available
- New pages append seamlessly below existing cards without losing scroll position
- Loading spinner shown inline below content while fetching the next page; error state shown if load-more fails
- AppShell mobile header gains frosted glass effect: transparent at top, `backdrop-blur-md bg-background/80` with border when scrolled past 10px (Design Law #5)
- Scroll listener uses passive event + `requestAnimationFrame` debouncing for performance
- Fixed pre-existing bug in admin content page that referenced `.pages` on a non-infinite query result

### Files Changed
- artifacts/communitas/src/pages/app/feed.tsx (switched to `useInfiniteQuery`, added Load more button and loading/error states)
- artifacts/communitas/src/components/layout/AppShell.tsx (added scroll-based frosted glass header)
- artifacts/communitas/src/pages/admin/content.tsx (fixed `.pages` reference bug)
- docs/06-SCALABILITY.md (documented frontend infinite scroll pattern)
- docs/CHANGELOG.md (this entry)

---

## 2026-04-04 — Admin Member Detail View (Task 11)

### Changes
- New admin endpoint: GET /api/admin/members/:id returns enriched member data in a single call (profile, subscription/billing, role assignments with source/date, activity stats, course enrollments with progress, referral stats)
- New admin member detail page at /admin/members/:id with sections: overview header, billing/subscription, roles (inline assign/remove), activity stats, course progress, referrals
- Member list rows are now clickable — navigates to detail page; action dropdown preserved with stopPropagation
- Quick actions on detail page: promote/demote admin, suspend/restore member
- Role assign endpoint (POST /roles/assign) fixed to use explicit active/inactive queries, preventing duplicate active assignments; re-assigning a previously removed role reactivates the existing row via upsert
- OpenAPI spec updated with AdminMemberDetail schema and endpoint; API client regenerated
- All generated types used (no `any` casts); query cache invalidation on mutations covers both detail and list views

### Files Changed
- artifacts/api-server/src/routes/admin.ts (added GET /admin/members/:id handler)
- artifacts/communitas/src/pages/admin/member-detail.tsx (new detail page)
- artifacts/communitas/src/pages/admin/members.tsx (row click navigation)
- artifacts/communitas/src/App.tsx (added member detail route)
- artifacts/api-server/src/routes/roles.ts (fixed assign upsert logic)
- lib/api-spec/openapi.yaml (AdminMemberDetail schema + endpoint)
- lib/api-spec/src/generated/api.ts (regenerated client)

---

## 2026-04-03 — Phase 6: Intelligence & Integrations (Tasks 4-6)

### Changes
- Anthropic AI integration via Replit AI Integrations proxy (no user API key needed)
- AI content generation service: POST /ai/suggest for content suggestions, POST /ai/moderate for content moderation
- GET /ai/status returns AI availability and model info; graceful 503 when unconfigured
- AI moderation parses JSON response with markdown fence stripping, returns approved/reason/categories/confidence
- Agent schema: ai_agent_templates, ai_agents, ai_agent_activity_log (3 tables)
- Full agent templates CRUD: GET/POST/PATCH/DELETE /agents/templates
- Full agent instances CRUD: GET/POST/PATCH/DELETE /agents, GET /agents/:id/activity (paginated)
- Agent processing: POST /agents/process triggers all active agents or single agent
- Agent service supports 4 capabilities: content_summary, moderation, welcome, faq
- Agent activity logging with tokensUsed and durationMs tracking
- Inbound API schema: inbound_api_keys, inbound_events (2 tables)
- API key management: POST /admin/inbound/keys (generates cmai_ prefix + 64 hex, SHA-256 hash stored, raw key returned once)
- API key revocation: DELETE /admin/inbound/keys/:id
- Inbound event processing: POST /inbound/events with X-API-Key header authentication
- Idempotency via externalId: duplicate events return status "skipped"
- 7 inbound event types: account.created, subscription.started/cancelled/past_due/payment_recovered/upgraded/downgraded
- Admin Agents page (/admin/agents): templates + instances tabs, create/delete/pause/resume agents, activity log expansion
- Admin Inbound API page (/admin/inbound): API keys + events tabs, generate/revoke keys, event viewer with status counts
- Added "AI Agents" (Bot icon) and "Inbound API" (ArrowDownToLine icon) to AdminShell nav

### Files Changed
- lib/integrations-anthropic-ai/ (new workspace package)
- lib/db/src/schema/agents.ts (new)
- lib/db/src/schema/integrations.ts (added inbound_api_keys, inbound_events tables)
- lib/db/src/schema/index.ts (added agents export)
- artifacts/api-server/src/services/ai.ts (new)
- artifacts/api-server/src/services/agent-feed.ts (new)
- artifacts/api-server/src/routes/ai.ts (new)
- artifacts/api-server/src/routes/agents.ts (new)
- artifacts/api-server/src/routes/inbound.ts (new)
- artifacts/api-server/src/routes/index.ts (registered 3 new routers)
- artifacts/api-server/package.json (added @workspace/integrations-anthropic-ai)
- artifacts/communitas/src/pages/admin/agents.tsx (new)
- artifacts/communitas/src/pages/admin/inbound.tsx (new)
- artifacts/communitas/src/components/layout/AdminShell.tsx (added Bot, ArrowDownToLine nav items)
- artifacts/communitas/src/App.tsx (added agents and inbound routes)
- tsconfig.json, artifacts/api-server/tsconfig.json (added integrations-anthropic-ai reference)

---

## 2026-04-03 — Phase 6: Intelligence & Integrations (Tasks 1-3)

### Changes
- Created integrations schema: webhook_subscriptions, webhook_delivery_log (2 tables)
- Webhook dispatcher service with HMAC SHA-256 signing, 3x retry with exponential backoff, circuit breaker (auto-disable after 10 consecutive failures)
- 10 webhook event types: member.joined/left, card.published/deleted, purchase.completed, enrollment.created/completed, comment.created, stream.started/ended
- Full webhook admin API: CRUD at /api/integrations/webhooks, test delivery, delivery log per subscription
- SendGrid transactional email service with graceful skip when unconfigured
- Branded HTML email templates for invite and verification emails
- Invite email automatically sent on POST /users/invite when SendGrid is configured
- Email admin monitoring API: /api/email/admin/activity, stats, templates, senders (proxied from SendGrid)
- Admin Integrations page (/admin/integrations): create/edit/delete webhooks, event selection, test delivery, delivery log expansion
- Admin Email page (/admin/email): activity feed, delivery stats with date range, templates list, verified senders
- Added "Integrations" (Webhook icon) and "Email" (Mail icon) nav items to AdminShell
- Wired dispatchEvent into user invite flow (member.joined event)

### Files Changed
- `lib/db/src/schema/integrations.ts` — NEW: webhook_subscriptions + webhook_delivery_log tables
- `lib/db/src/schema/index.ts` — Added integrations export
- `artifacts/api-server/src/services/webhook-dispatcher.ts` — NEW: dispatch, retry, circuit breaker service
- `artifacts/api-server/src/services/email.ts` — NEW: SendGrid email service + admin monitoring
- `artifacts/api-server/src/routes/integrations.ts` — NEW: webhook CRUD + test + delivery log API
- `artifacts/api-server/src/routes/email-admin.ts` — NEW: email monitoring admin routes
- `artifacts/api-server/src/routes/index.ts` — Mounted integrations + email-admin routers
- `artifacts/api-server/src/routes/users.ts` — Wired invite email + webhook dispatch
- `artifacts/communitas/src/pages/admin/integrations.tsx` — NEW: admin webhooks management page
- `artifacts/communitas/src/pages/admin/email.tsx` — NEW: admin email monitoring page
- `artifacts/communitas/src/components/layout/AdminShell.tsx` — Added Integrations + Email nav items
- `artifacts/communitas/src/App.tsx` — Added /admin/integrations + /admin/email routes

---

## 2026-04-02 — Phase 4: Monetization (Billing + Referrals)

### Changes
- Created billing schema: subscription_plans, user_subscriptions, user_entitlements (3 tables)
- Created referral schema: referral_codes, referral_clicks, referral_ledger, referral_settings (4 tables)
- Subscription plans with monthly/annual pricing, Stripe + Apple IAP product IDs, features lists
- Entitlement layer: user_entitlements as single source of truth (never check Stripe/Apple directly)
- Full billing API: admin plan CRUD, Stripe sync, public plan listing, subscription status, checkout, webhooks
- Apple IAP verification endpoint (structural — requires APPLE_SHARED_SECRET to activate)
- Stripe checkout + webhook handling (structural — requires STRIPE_SECRET_KEY to activate)
- Referral program: auto-generated 8-char codes on first access, invite link with click tracking + cookie
- Referral discount stacking: activeReferrals × discountPerReferral, capped at maxDiscountPercent
- Admin referral settings: single-row config (discount per referral, max discount, window days, cookie days)
- Admin billing page: plan list + detail view, create/edit/archive plans, sync-to-Stripe button
- Admin referrals page: overview stats, settings management, referral ledger with pagination
- Member billing page: current subscription display, plan catalog with monthly/annual toggle, checkout
- Member referrals page: referral link with copy, stats dashboard, referral list, community leaderboard
- Added Billing (CreditCard icon) and Referrals (Link2 icon) to AdminShell nav
- Added Membership (CreditCard icon) and Referrals (Link2 icon) to AppShell nav
- Created billing-api.ts helper for all billing + referral API calls

### Files Changed
- `lib/db/src/schema/billing.ts` (new — 3 billing tables)
- `lib/db/src/schema/referral.ts` (new — 4 referral tables)
- `lib/db/src/schema/index.ts` (exports billing + referral tables)
- `artifacts/api-server/src/routes/billing.ts` (new — billing + admin plan endpoints)
- `artifacts/api-server/src/routes/referral.ts` (new — referral + admin referral endpoints)
- `artifacts/api-server/src/routes/index.ts` (billing + referral route registration)
- `artifacts/communitas/src/lib/billing-api.ts` (new — billing + referral API helper)
- `artifacts/communitas/src/pages/admin/billing.tsx` (new — admin billing page)
- `artifacts/communitas/src/pages/admin/referrals.tsx` (new — admin referrals page)
- `artifacts/communitas/src/pages/app/billing.tsx` (new — member billing page)
- `artifacts/communitas/src/pages/app/referrals.tsx` (new — member referrals page)
- `artifacts/communitas/src/components/layout/AdminShell.tsx` (Billing + Referrals nav)
- `artifacts/communitas/src/components/layout/AppShell.tsx` (Membership + Referrals nav)
- `artifacts/communitas/src/App.tsx` (billing + referral routes)

---

## 2026-04-02 — Phase 3: Learning (LMS)

### Changes
- Created LMS schema: enrollments, lesson_progress, quizzes, quiz_questions, quiz_attempts, certificates (6 tables)
- Courses built on top of Topics (type='course'); Lessons built on Cards (type='lesson')
- Release modes: all_at_once, lesson_by_completion (sequential unlock), time_drip (interval-based)
- Full LMS API: 14 public endpoints + 12 admin management endpoints at /api/lms/*
- Enrollment, lesson progress tracking (start/complete/time), auto-completion when all lessons done
- Quiz system: multiple choice, true/false, short answer; auto-grading with case-insensitive matching
- Certificate auto-issue on course completion (CERT-YYYY-XXXX format)
- WebSocket notifications: course_enrolled, quiz_result, certificate
- Admin Course Builder: multi-view page (course list → course detail → quiz builder → enrolled students)
- Admin can create/edit/delete courses, add/edit/reorder/delete lessons, create quizzes, add questions
- Member Course Catalog: browse courses, enroll/unenroll, lesson progress, quiz taking, certificate display
- Certificate detail dialog with formatted display
- Added Courses nav item to both AdminShell and AppShell sidebars (BookOpen icon)
- Created lms-api.ts helper for all LMS API calls

### Files Changed
- `lib/db/src/schema/lms.ts` (new — 6 LMS tables)
- `lib/db/src/schema/index.ts` (exports LMS tables)
- `artifacts/api-server/src/routes/lms.ts` (new — all LMS endpoints)
- `artifacts/api-server/src/routes/index.ts` (LMS route registration)
- `artifacts/communitas/src/lib/lms-api.ts` (new — LMS API helper)
- `artifacts/communitas/src/pages/admin/courses.tsx` (new — admin course builder)
- `artifacts/communitas/src/pages/app/courses.tsx` (new — member course catalog)
- `artifacts/communitas/src/components/layout/AdminShell.tsx` (Courses nav)
- `artifacts/communitas/src/components/layout/AppShell.tsx` (Courses nav)
- `artifacts/communitas/src/App.tsx` (course routes)

---

## 2026-04-02 — Phase 1 Foundation Gaps (Tasks 4-6)

### Changes
- Added role capabilities editing: Edit dialog on admin roles page with add/remove capabilities, badge color, default toggle
- Capabilities shown in roles table with overflow badge; known capabilities shown as quick-add suggestions
- Added GET /notifications/preferences: returns per-type boolean toggles (10 notification types, defaults all true)
- Added PATCH /notifications/preferences: partial update merging into user profile's notificationPreferences JSON
- Added notification preferences section to member settings page with toggle switches for each type
- Added POST /notifications/system: admin-only broadcast that creates notifications for all active members
- Added broadcast dialog to admin dashboard with title + optional body fields
- Created invites table for secure invite token persistence (SHA-256 hashed tokens with 7-day expiry)
- Updated registration to validate invite tokens against DB

### Files Changed
- `artifacts/communitas/src/pages/admin/roles.tsx` (rewritten with edit dialog + capabilities)
- `artifacts/communitas/src/pages/admin/dashboard.tsx` (broadcast dialog)
- `artifacts/communitas/src/pages/app/settings.tsx` (notification preferences section)
- `artifacts/api-server/src/routes/notifications.ts` (3 new endpoints)
- `artifacts/api-server/src/routes/users.ts` (invite persistence)
- `artifacts/api-server/src/routes/auth.ts` (invite token validation on register)
- `lib/db/src/schema/users.ts` (invites table)

---

## 2026-04-02 — Phase 1 Foundation Gaps (Tasks 1-3)

### Changes
- Confirmed 2FA (TOTP) already fully implemented: backend endpoints (setup/verify/disable/challenge) + frontend settings toggle + login challenge flow
- Added admin Topics management page: create/edit/delete topics with type (general/channel/group/course) and privacy levels
- Added Topics to admin sidebar navigation (Hash icon, between Content and Roles)
- Added POST /users/invite endpoint: admin-only, generates invite token + link, validates email uniqueness
- Added Invite dialog to admin Members page: email/name form, generates shareable invite link with copy button
- Email delivery deferred to Phase 6 (SendGrid integration); invite links are generated and copyable now

### Files Changed
- `artifacts/communitas/src/pages/admin/topics.tsx` (new)
- `artifacts/communitas/src/pages/admin/members.tsx`
- `artifacts/communitas/src/components/layout/AdminShell.tsx`
- `artifacts/communitas/src/App.tsx`
- `artifacts/api-server/src/routes/users.ts`

---

## 2026-04-02 — Admin Theme & Notification Polish (Task #3 Complete)

### Changes
- Rewrote all 6 admin pages to use CSS theme tokens instead of hardcoded dark hex colors — admin panel now matches warm cream light theme
- Added CommentList component with typed `Comment` from generated schemas
- Extracted MentionText to standalone component (no circular dependencies)
- @mention links navigate to `/app/members?search=username`
- Deduplicated mentions in notification creation
- Clamped notification limit to `[1, 50]`
- Added notification bell with unread count badge to AppShell

### Files Changed
- `artifacts/communitas/src/pages/admin/dashboard.tsx`
- `artifacts/communitas/src/pages/admin/members.tsx`
- `artifacts/communitas/src/pages/admin/content.tsx`
- `artifacts/communitas/src/pages/admin/roles.tsx`
- `artifacts/communitas/src/pages/admin/settings.tsx`
- `artifacts/communitas/src/components/layout/AdminShell.tsx`
- `artifacts/communitas/src/components/feed/CommentList.tsx`
- `artifacts/communitas/src/components/feed/MentionText.tsx`
- `artifacts/communitas/src/components/app/NotificationDropdown.tsx`
- `artifacts/api-server/src/routes/notifications.ts`

---

## 2026-04-01 — Admin Dashboard Charts (Task #2 Complete)

### Changes
- Added recharts-based growth and content distribution charts to admin dashboard
- Dashboard stats cards show trends with percentage indicators
- Activity log displays recent content and role changes

### Files Changed
- `artifacts/communitas/src/pages/admin/dashboard.tsx`
- `artifacts/api-server/src/routes/admin.ts`

---

## 2026-03-31 — Lions Not Sheep Rebrand (Task #1 Complete)

### Changes
- Full rebrand from Communitas to Lions Not Sheep Brotherhood
- Shield icon throughout, TOKEN_KEY migrated to `lns_auth_token`
- Admin email updated to admin@lionsnotsheep.com
- Seed data updated with branded content

### Files Changed
- `artifacts/communitas/src/` (all UI components)
- `artifacts/api-server/src/routes/auth.ts`
- `lib/db/src/seed.ts`
- `replit.md`

---

## 2026-03-30 — Initial Build (Phase 1 Foundation)

### Changes
- Project scaffolded: pnpm monorepo, Express API, React-Vite frontend, PostgreSQL + Drizzle
- Auth system: login, register, JWT, password change
- User profiles with bio, avatar, location, website
- App settings (single-row config table)
- Two shells: AppShell (`/app/*`) and AdminShell (`/admin/*`)
- Unified feed: topics, cards (post/event/poll), content state machine
- Comments with @mention detection, likes with denormalized counters
- Member role system: definitions, assignments, capabilities, audit log
- Content gating: visibility levels, server + frontend enforcement
- Admin pages: dashboard, members, content moderation, roles, settings

### Files Changed
- Full project scaffold

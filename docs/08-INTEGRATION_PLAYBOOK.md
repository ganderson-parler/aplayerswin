# Integration Playbook — Communitas AI (Single App)

## Stripe (Stripe Connect — Direct Charges)

**Module**: `artifacts/api-server/src/routes/billing.ts`
**Schema**: `lib/db/src/schema/billing.ts`

### Architecture: Stripe Connect with Direct Charges
- **Jedari** is the platform account — owns the Stripe API keys
- **Lions Not Sheep** is the connected account — the merchant of record
- All charges go to the LNS connected account; Jedari collects 4% via `application_fee_percent`
- Every Stripe API call passes `{ stripeAccount: STRIPE_CONNECTED_ACCOUNT_ID }`

### Setup
- Requires `STRIPE_SECRET_KEY` (Jedari platform key) and `VITE_STRIPE_PUBLISHABLE_KEY` environment variables
- Requires `STRIPE_CONNECTED_ACCOUNT_ID` (LNS connected account ID, e.g., `acct_...`)
- Requires `STRIPE_WEBHOOK_SECRET` for webhook signature verification
- Webhook registered at `/api/billing/webhook` BEFORE `express.json()` middleware (raw body required for Stripe signature verification)

### Webhook Setup

Configure one webhook endpoint in Stripe Dashboard:
- **URL**: `{APP_URL}/api/billing/webhook`
- **Events**:
  - `checkout.session.completed` — new subscription created
  - `customer.subscription.updated` — plan change, payment method update
  - `customer.subscription.deleted` — cancellation
  - `invoice.paid` — successful payment (for referral discount application)
  - `invoice.payment_failed` — failed payment

### Flow
1. Member views plans → `GET /billing/plans` (public, no auth)
2. Member selects plan → `POST /billing/checkout` → creates Stripe Checkout Session with `mode: 'subscription'`
3. Stripe redirects back after payment
4. Webhook `checkout.session.completed` → create `user_subscriptions` record + sync `user_entitlements`
5. Webhook `customer.subscription.updated` → update subscription + sync entitlements
6. Webhook `customer.subscription.deleted` → downgrade entitlements

### Plan Sync to Stripe
- Admin creates plans in the dashboard
- `POST /api/admin/plans/:id/sync-stripe` creates:
  - One Stripe Product per plan
  - Two Stripe Prices per product (monthly + annual)
- Re-syncing deactivates old Prices and creates new ones
- Checkout uses stored Stripe Price IDs; falls back to dynamic `price_data` if not synced

### Cancel / Resume (Self-Serve, In-App)

Both members and admins can cancel/resume a Stripe subscription without leaving the app — important for the iOS Capacitor build, where the Stripe Dashboard isn't a one-tap escape hatch.

- **Member endpoints**: `POST /billing/cancel` and `POST /billing/resume` (auth = caller's own sub).
- **Admin endpoints**: `POST /admin/members/:id/cancel-subscription` and `POST /admin/members/:id/resume-subscription` (audited via `req.log` with `adminId`, `targetUserId`, `subscriptionId`).
- All four routes are **Stripe-source only**; IAP rows return `400` directing the caller to the platform store.
- All four call `invalidateSubscriptionGateCache(userId)` so the 30 s gate cache doesn't lie after the action.

**Entitlement-preservation rule**: Cancel sets `cancel_at_period_end = true` on Stripe and stamps `cancelledAt` locally, but the local `user_subscriptions.status` stays `active`/`trialing`. The pre-existing `customer.subscription.updated` webhook used to downgrade `status` to `'cancelled'` as soon as `cancel_at_period_end` flipped, which combined with the hard subscription gate (only `active`/`trialing` entitled) would have kicked the member out the moment they scheduled a cancel. The webhook now preserves Stripe's authoritative status and only stamps `cancelledAt`; the actual flip to `expired`/`cancelled` happens on `customer.subscription.deleted` at period end.

`getStripeClient` and `getConnectedAccountId` are exported from `routes/billing.ts` so `routes/admin.ts` can reuse them without duplicating the Stripe Connect wiring.

### iOS Checkout Routing (Apple Guideline 3.1.1)

On iOS native (Capacitor), the billing page's "Get Started" button **never** calls `POST /billing/checkout` (which returns a Stripe URL). Instead it routes to `/checkout?forceIosPaywall=1&planId=…&interval=…`, which renders the StoreKit/IAP native purchase sheet via `cordova-plugin-purchase`. This hard platform split is enforced in `handleCheckout()` in `artifacts/communitas/src/pages/app/billing.tsx` using `isIosNative = isNativePlatform && platform === "ios"`.

The Stripe flow (`POST /billing/checkout` → Stripe Checkout Session) is unchanged and is the sole path for web users.

### Code-of-Conduct Acceptance from Web Checkout

The unauthenticated web checkout flow (`/billing/checkout-intent` → `pending_checkouts` → `provisionUserFromPendingCheckout`) persists CoC / Terms / Privacy version acceptance the same way `/auth/register` does for native IAP. `pending_checkouts` carries 3 nullable `accepted_{coc,terms,privacy}_version` columns; `checkoutIntentSchema` validates the trio against `legal_document_versions` (single composite-IN query) BEFORE creating the Stripe customer; `provisionUserFromPendingCheckout` inserts 3 `legal_document_acceptances` rows after the user insert (`onConflictDoNothing`, IP null at this layer, falls back to currently-published version for legacy in-flight rows). Acceptance failures log but don't block provisioning — the CoC gate remains as a backstop.

### Referral Discounts with Stripe
- When calculating the next invoice, check the user's active referral discounts
- Option A: Create a Stripe Coupon/Promotion Code for the discount percentage and apply to the subscription
- Option B: Use Stripe's `invoice.upcoming` + manual invoice item adjustments
- Discount recalculation happens when referral status changes (new referral, referred user cancels)

### Product Checkout (One-Time Purchase)

Product cards in the feed can be purchased via Stripe Checkout in `mode: 'payment'` (one-time).

**Flow:**
1. Member views product card in feed → sees price and Purchase button
2. Member clicks Purchase → `POST /billing/product-checkout` with `{ cardId }`
3. Server looks up product card metadata (price, inventory, stripePriceId)
4. Server checks: not sold out, not already purchased by this user
5. Server creates Stripe Checkout Session in `mode: 'payment'` with metadata `{ type: 'product_purchase', userId, cardId }`
6. Member redirected to Stripe Checkout
7. Stripe redirects back after payment
8. Webhook `checkout.session.completed` with `metadata.type === 'product_purchase'`:
   - Marks `product_purchases` record as `completed`
   - Decrements product inventory (if finite)
   - Increments `purchaseCount` on card metadata
   - Auto-assigns roles matching the product's `stripePriceId` via `purchaseProductIds`

**Database:** `product_purchases` table tracks userId, cardId, stripeSessionId, amount, status (pending/completed).

**Frontend states:** Purchase button / "Purchased" (already bought) / "Sold Out" (inventory === 0)

### Key Implementation Details
- Uses Stripe Connect with direct charges — LNS is the merchant of record
- Jedari collects 4% platform fee via `application_fee_percent` on each charge
- All Stripe API calls include `{ stripeAccount: STRIPE_CONNECTED_ACCOUNT_ID }`
- `PLATFORM_FEE_PERCENT = 4` (defined as a constant in billing routes)
- Prices are in cents (matching plan's `priceMonthly` / `priceAnnual` fields)
- Checkout session includes `client_reference_id` = userId for attribution

## RevenueCat IAP (iOS + Android)

**Client module**: `artifacts/communitas/src/lib/revenuecat.ts`
**Client API**: `artifacts/communitas/src/lib/billing-api.ts` → `billingApi.verifyRevenueCatIap()`
**Checkout flow**: `artifacts/communitas/src/pages/checkout.tsx` → `NativeCheckoutForm`
**Server routes**: `artifacts/api-server/src/routes/billing.ts` (search `// --- RevenueCat IAP ---`)
**SDK**: `@revenuecat/purchases-capacitor` v13.1.2 (Purchases SDK 5.73.0), Capacitor 8

RevenueCat replaced the previous `cordova-plugin-purchase` direct Apple/Google IAP. RC sits between the device stores and the backend: the RC Capacitor SDK handles the native payment sheet and receipt validation; the server verifies the resulting entitlement via RC's REST API rather than calling Apple directly.

> ⚠️ **This section describes hard-won implementation details that took 6 builds and multiple days to get right. Read all of it — especially the Critical Gotchas — before touching any IAP code.**

---

### Required Environment Variables

| Variable | Where | Purpose |
|---|---|---|
| `VITE_REVENUECAT_IOS_API_KEY` | Replit Secrets | Public SDK key — iOS native builds |
| `VITE_REVENUECAT_ANDROID_API_KEY` | Replit Secrets | Public SDK key — Android native builds |
| `VITE_REVENUECAT_TEST_API_KEY` | Replit Secrets | Public SDK key — web/browser fallback only |
| `REVENUECAT_SECRET_API_KEY` | Replit Secrets | Server-side secret key (`sk_...`) — never in the client bundle |
| `REVENUECAT_PROJECT_ID` | Replit Secrets | RC project ID — find in RC Dashboard → Project Settings → Project ID |
| `REVENUECAT_WEBHOOK_SECRET` | Replit Secrets | Bearer token for authenticating RC webhook callbacks |

**Public vs secret keys**: `VITE_REVENUECAT_IOS_API_KEY` is the public (SDK) key — safe to bake into the app bundle. `REVENUECAT_SECRET_API_KEY` starts with `sk_` and is server-side only.

**No sandbox/production key split**: The same public SDK key handles both Apple Sandbox (TestFlight/Simulator) and App Store production. RC detects the receipt environment from the receipt itself. Do not create separate keys for environments.

**`REVENUECAT_PROJECT_ID` is separate from the secret key** — it is NOT embedded in `sk_...`. Find it in RC Dashboard → Project Settings → Project ID. Without it, `isRevenueCatConfigured()` returns false and verify returns 503.

---

### RC Dashboard Setup (one-time, per new community app)

1. **Projects** → create or select project → copy Project ID → `REVENUECAT_PROJECT_ID`
2. **API Keys** → copy the Secret key (`sk_...`) → `REVENUECAT_SECRET_API_KEY`
3. **Apps → Add iOS app** with bundle ID (e.g., `com.lionsnotsheep.den`) → copy the public key → `VITE_REVENUECAT_IOS_API_KEY`
4. **Products → iOS** → add product identifier matching App Store Connect exactly (e.g., `com.lionsnotsheep.den.membership.monthly`)
5. **Entitlements** → create entitlement named **exactly** `membership` → attach the product to it. The string `"membership"` is the `RC_ENTITLEMENT` constant in both client and server — changing it requires changing both.
6. **Project Settings → Webhooks** → Add endpoint:
   - URL: `https://{your-api-domain}/api/billing/iap/revenuecat/webhook`
   - Header: `Authorization` = `Bearer <REVENUECAT_WEBHOOK_SECRET>`

Test the webhook from the RC Dashboard after configuring. If it doesn't fire, confirm the API server is deployed and the secret matches.

---

### Database Plan Configuration

Each `subscription_plans` row has `apple_product_id_monthly` and `apple_product_id_annual` columns. The verify endpoint matches the purchased `productIdentifier` (from RC) to an internal plan using these fields.

Admin → Plans → edit plan → set `appleProductIdMonthly` to the exact product identifier from App Store Connect:

```
com.lionsnotsheep.den.membership.monthly
```

If no annual plan exists, leave `appleProductIdAnnual` null. The billing page (`/app/billing`) automatically hides the Monthly/Annual toggle when `plans.every(p => p.priceAnnual === 0)`.

---

### Client-Side Architecture (`revenuecat.ts`)

Three design decisions in this module that each prevented a broken build:

#### 1. Synchronous Purchases reference (`_purchases` + `getPurchasesSync()`)

The `Purchases` class is cached in module-level `_purchases` as soon as `initRevenueCat()` completes. The checkout flow retrieves it via `getPurchasesSync()` — no `await`.

**Why this matters**: On iOS 18.x (WKWebView), calling `await import("@revenuecat/purchases-capacitor")` from inside a touch-event handler chain hangs the WKWebView microtask queue indefinitely — the Promise never resolves. The Apple sheet never opens. This was observed on both Simulator (iPad A16, iOS 18.6) and real TestFlight hardware and took two builds to diagnose.

**Rule**: Never `await` a dynamic `import()` of the RC SDK in any touch-event handler chain. Cache `Purchases` at app startup via the `RcSetup` component (which calls `initRevenueCat()` on mount), then retrieve it synchronously at purchase time.

#### 2. `configurePromise` singleton

`Purchases.configure()` is called exactly once. All concurrent `initRevenueCat()` callers `await` the same `configurePromise`. Prevents configure race conditions when multiple components mount simultaneously.

#### 3. `sdkPromise` import cache

`import("@revenuecat/purchases-capacitor")` is cached after the first call. Subsequent calls return the same resolved Promise. Prevents multiple `import()` calls in WKWebView, each of which could cause its own microtask scheduling issue.

---

### Purchase Flow — 10 Steps (`NativeCheckoutForm` in `checkout.tsx`)

This is the exact sequence. Step ordering is critical — do not reorder D, E, F.

```
Step A  Validate form inputs (new users only). NO DB writes yet.
        ↳ Derive username from email. Check legal doc versions exist.
        ↳ User sees validation errors BEFORE the Apple sheet — good UX.
        ↳ pendingRegistration object holds validated data for step D.

Step B  getPurchasesSync() → get cached Purchases class, zero await.
        ↳ Throws if RC was not initialised at startup (app must have
          called initRevenueCat() via RcSetup before reaching checkout).

Step 3  Purchases.getProducts(["com.lionsnotsheep.den.membership.monthly"])
        ↳ 12-second timeout. Throws if product not found.
        ↳ If empty: check RC Dashboard → Products and App Store Connect
          product status (must be "Ready to Submit" or approved).

Step C  Purchases.purchaseStoreProduct({ product: storeProduct })
        ↳ Opens native Apple (StoreKit) / Google Play payment sheet.
        ↳ 120-second timeout.
        ↳ err.userCancelled === true → show toast "Purchase cancelled",
          clear error, do NOT show error banner.
        ↳ After this call returns successfully:
          purchaseResult.customerInfo.entitlements.active["membership"]
          MUST be truthy — RC confirms the purchase locally before
          any server call.

Step D  (new users only) POST /api/auth/register
        ↳ Create the account NOW that payment is confirmed.
        ↳ Store JWT in userToken, userId in newUserId.
        ↳ NEVER register before step C. A cancelled or failed purchase
          must not create an account in the database.

Step E  initRevenueCat(String(userId))
        ↳ Calls Purchases.logIn({ appUserID: String(userId) })
        ↳ This aliases the anonymous RC customer (created at purchase
          time before the user existed) to the identified user ID.
        ↳ Critical: without this alias, the server's verify call looks
          up the anonymous RC ID, finds no matching customer, and fails.

Step F  localStorage.setItem("lns_auth_token", userToken)
        ↳ MUST come before verifyRevenueCatIap().
        ↳ MUST NOT call login(token) here. login() triggers a React
          re-render → RcSetup mounts → initRevenueCat() fires again
          before verify has a chance to attach the token. The token
          never makes it into billingApi's Authorization header.
          Writing localStorage directly is synchronous; no side-effects.

Step 9  billingApi.verifyRevenueCatIap()
        → POST /billing/iap/revenuecat/verify
        ↳ Server derives appUserId = String(userId) from the JWT.
        ↳ Calls RC active_entitlements, syncs subscription to DB.

Step 10 login(userToken)   ← ONLY after verify
        setLocation("/onboarding")
```

**Full-screen processing overlay**: `checkout.tsx` renders a `fixed inset-0 z-[100] bg-background` overlay whenever `submitting === true`. The overlay displays the current `statusMsg`. This prevents the checkout form from reappearing between the Apple sheet closing and the navigation to `/onboarding`. On cancellation or error, `submitting` flips false and the overlay disappears.

---

### Server-Side: Verify Endpoint

`POST /billing/iap/revenuecat/verify` (requires JWT auth via `requireAuth` middleware)

The server **never** accepts an `appUserId` from the client body. It always derives it from the authenticated JWT:
```typescript
function rcAppUserId(userId: number): string {
  return String(userId);
}
```
This prevents any user from claiming another user's RC entitlement.

**Flow**:
1. Calls `GET /v2/projects/{projectId}/customers/{appUserId}/active_entitlements`
   - ⚠️ Must use this specific endpoint. `GET /v2/projects/{id}/customers/{appUserId}` (without `/active_entitlements`) returns the customer record but **does not embed entitlement data**. It returns HTTP 200 with no entitlements, silently failing verification.
   - Response shape: `{ items: [{ expires_at: number|null, product_identifier: string, ... }] }`
   - Active = `expires_at == null || expires_at > Date.now()`
2. Looks up matching `subscription_plans` row by `appleProductIdMonthly` / `appleProductIdAnnual`
3. Calls `syncSubscription(userId, planId, { source: "revenuecat", status: "active", billingInterval, currentPeriodEnd })`
4. Calls `assignPurchaseRoles(userId, planId)` and `invalidateSubscriptionGateCache(userId)`
5. Returns `{ planId, planName, billingInterval, status: "active" }`

**After any change to `billing.ts`: redeploy the API server** (Publish button in Replit). The mobile app's `VITE_API_URL` is baked in at build time pointing to the production URL — the dev workflow is never used by the native app.

---

### Server-Side: Webhook

`POST /billing/iap/revenuecat/webhook` (no `requireAuth` middleware — authenticated via Bearer token)

Authentication: reads `Authorization` header, strips `Bearer ` prefix, compares against `REVENUECAT_WEBHOOK_SECRET`. Same pattern as the 100ms webhook.

Configure in RC Dashboard → Project Settings → Webhooks → Authorization header value: `Bearer <REVENUECAT_WEBHOOK_SECRET>`.

**Event → action mapping**:

| RC Event | Transition | Effect |
|---|---|---|
| `INITIAL_PURCHASE`, `RENEWAL`, `UNCANCELLATION` | `"renewed"` | status=active, clear cancelledAt, assign roles |
| `CANCELLATION` where `cancel_reason === "UNSUBSCRIBE"` | `"cancelled_pending"` | status=active, stamp cancelledAt (access until period end) |
| `CANCELLATION` (other reasons), `EXPIRATION` | `"expired"` | status=cancelled, revoke entitlements and roles |
| `BILLING_ISSUE` | `"billing_retry"` | set `inBillingRetry=true`, keep status=active |

The webhook only mutates rows where `source = 'revenuecat'`. Stripe rows are never touched. `appUserId` values that are not canonical `String(numericUserId)` format (e.g., anonymous RC IDs from before migration) are silently skipped.

---

### Entitlement Model

RC and Stripe both write to the same `user_entitlements` table. `source = 'revenuecat'` for RC purchases. All feature gates check `user_entitlements`, never the store directly.

The entitlement identifier in RC Dashboard **must be exactly** `membership` — this is the `RC_ENTITLEMENT` constant used in both `revenuecat.ts` (client) and `billing.ts` (server).

---

### iOS Checkout Routing (Apple Guideline 3.1.1)

On iOS native (`Capacitor.getPlatform() === "ios"`), the billing page's "Get Started" button routes to `/checkout?forceIosPaywall=1&planId=…&interval=…` instead of calling `POST /billing/checkout` (which returns a Stripe URL). This is enforced in `handleCheckout()` in `artifacts/communitas/src/pages/app/billing.tsx`.

Stripe checkout remains the sole path for web users. Never mix the paths.

### App Store Subscription Management Deep Link

```typescript
const APP_STORE_SUBSCRIPTIONS_URL = "itms-apps://apps.apple.com/account/subscriptions";
```

The `itms-apps://` scheme opens the App Store app directly (no Safari hop). Only rendered on iOS. Used in the forced-recovery banner and the billing page manage-subscription flow.

### Comped / Admin Accounts

The billing page detects complimentary access via three sources (checked in priority order):
1. `user.complimentaryAccess` flag from `/auth/me`
2. `user.role === 'admin'`
3. `entitlements.source === 'complimentary'` with non-expired `expiresAt`

When any source is true and no paid subscription exists, the page renders a "Complimentary Access" card and hides the "Available Plans" section entirely. **Required for the Apple reviewer demo account** — the reviewer uses an admin/comped account and must not see a live paywall.

### Admin IAP Health

`GET /admin/iap/health` (admin role required) shows:
- RC connectivity: pings `GET /v2/projects/{projectId}` with the secret key
- `configured`: whether both `REVENUECAT_SECRET_API_KEY` and `REVENUECAT_PROJECT_ID` are set
- Recent `iap_webhook_events` rows (last 20)
- 30-day totals by platform (total events, error count)

Use this to confirm the webhook is firing and the API server has valid credentials.

---

### Critical Gotchas (Each One Broke a Build)

**1. WKWebView microtask hang — never `await` a dynamic import in a touch handler**

`await import("@revenuecat/purchases-capacitor")` from inside a touch-event handler chain on iOS 18.x hangs the WKWebView microtask queue indefinitely. The Promise never resolves. Observed on Simulator and real hardware. Solution: call `initRevenueCat()` at app startup (via `RcSetup`), cache `Purchases` in `_purchases`, retrieve it with `getPurchasesSync()` at purchase time.

**2. Wrong RC REST API endpoint — use `/active_entitlements`**

`GET /v2/projects/{id}/customers/{appUserId}` returns a 200 with no entitlement data. You must call `GET /v2/projects/{id}/customers/{appUserId}/active_entitlements`. The wrong endpoint silently returns empty items, making every verify call fail with "not active".

**3. Never call `login(token)` before `verifyRevenueCatIap()`**

`login()` is the React auth context setter. Calling it before verify triggers a re-render → `RcSetup` mounts → `initRevenueCat()` fires → this happens before verify attaches the token. Write to `localStorage` directly before verify; call `login()` only after verify returns.

**4. API server must be redeployed after any `billing.ts` change**

The native app's `VITE_API_URL` is baked in at build time pointing to the production URL. The dev workflow (`pnpm --filter @workspace/api-server run dev`) is never used by the native app. After any server change: Publish → Deploy API server, wait for it to come up, then test.

**5. `billingApi.request()` must handle non-JSON responses**

Express error pages (especially 404s from the Replit/Nginx proxy) are HTML, not JSON. Calling `.json()` directly throws a SyntaxError that masks the real error. The `request()` function reads `.text()` first, then `JSON.parse()` in a `try/catch`, logging the raw text and status on parse failure.

**6. Register AFTER purchase — never before**

Form inputs are validated before the Apple sheet so users see errors immediately. But `POST /api/auth/register` must only be called after `purchaseStoreProduct()` confirms payment. A cancelled or failed purchase must not create an unsubscribed account in the database.

**7. `appUserId` must be `String(numericUserId)` — client must call `logIn` after purchase**

The server derives `appUserId = String(userId)` and never accepts it from the client. The client SDK must call `Purchases.logIn({ appUserID: String(userId) })` (step E) after the purchase so the server can find the correct RC customer record. At purchase time the SDK creates an anonymous customer; `logIn()` aliases that anonymous record to the identified user.

**8. `REVENUECAT_PROJECT_ID` is a separate env var**

It is not embedded in the `sk_...` secret key. Find it in RC Dashboard → Project Settings → Project ID. Without it, `isRevenueCatConfigured()` returns false and the verify endpoint returns 503.

**9. Annual toggle shows `$0.00/year` if not guarded**

If no plan has `priceAnnual > 0`, the Monthly/Annual toggle must be hidden. Without this guard it renders a "$0.00/year" option that is tappable but non-functional. Guard: `{plans.some(p => p.priceAnnual > 0) && <toggle />}`.

**10. Sandbox purchases in RC Dashboard look correct**

All TestFlight and Simulator purchases show as "Sandbox" in the RC Dashboard. This is correct — same SDK key, RC routes to the right Apple receipt validation endpoint automatically. No key change is needed for production.

---

### Testing Checklist

Use a fresh Apple Sandbox ID for each end-to-end test. Delete the test user from the admin portal before each run to get a clean new-user flow.

- [ ] Delete previous test user from admin portal
- [ ] Tap Subscribe → full-screen overlay appears immediately
- [ ] Apple Sandbox payment sheet opens on top of the overlay
- [ ] Complete payment in the sheet
- [ ] Overlay status cycles: "Creating your account…" → "Linking your account…" → "Verifying your membership…"
- [ ] App navigates to /onboarding
- [ ] Admin portal: user has `source=revenuecat`, correct plan name, `renewsAt` ≈ one month out
- [ ] RC Dashboard → Customers: user shows active `membership` entitlement
- [ ] `/app/billing`: shows "Your Membership" card, no paywall
- [ ] Cancel test: tap X in Apple sheet → toast "Purchase cancelled", form reappears, no account in DB

### Production Checklist (Before App Store Submission)

- [ ] Product in App Store Connect has status "Ready to Submit" or "Approved" (not "Missing Metadata")
- [ ] Product price set in App Store Connect (Apple requires pricing before approving the IAP)
- [ ] RC Dashboard → Products: product ID matches App Store Connect exactly
- [ ] RC Dashboard → Entitlements: `membership` entitlement linked to the product
- [ ] RC Dashboard → Webhooks: endpoint URL and Authorization header configured and tested
- [ ] `REVENUECAT_SECRET_API_KEY` and `REVENUECAT_PROJECT_ID` set in Replit Secrets
- [ ] API server redeployed after the last `billing.ts` change
- [ ] `appleProductIdMonthly` set on the correct `subscription_plans` row

## 100ms HMS (Live Streaming)

**Module**: `artifacts/api-server/src/routes/streaming.ts`
**Frontend**: `artifacts/communitas/src/pages/app/stream.tsx`
**Package**: `@100mslive/roomkit-react` (HMSPrebuilt component)

### Setup

1. Create a template in the [100ms Dashboard](https://dashboard.100ms.live) with host and guest roles
2. Create a room under that template
3. Copy the room codes for each role (host + guest)
4. In the app's Admin → Streaming page, paste the room codes
5. Configure HMS webhook URL in 100ms dashboard: `{APP_URL}/api/streaming/webhook`
6. In the 100ms dashboard → Developer → Webhooks → **Webhook Headers**, add one header: `Authorization` = `Bearer <HMS_WEBHOOK_SECRET>` (literal word `Bearer`, a space, then the raw secret). This is how the server authenticates inbound webhook calls — see *Webhook Authentication* below.

### Architecture: HMSPrebuilt + Room Codes

This app uses **100ms Prebuilt** — a drop-in React component (`HMSPrebuilt` from `@100mslive/roomkit-react`) that provides the complete streaming UI out of the box:
- Video tiles with automatic layout
- Camera/mic controls and preview screen
- Screen sharing
- In-room chat and participant list
- Hand raise, polls, reactions
- Recording controls
- Noise cancellation, virtual backgrounds

**Authentication uses Room Codes** (not server-generated JWT tokens):
- Room codes are 10-digit short codes from the 100ms dashboard (format: `***-****-***`)
- Each code maps to a room + role combination
- Room codes don't expire and can be reused across sessions
- `HMSPrebuilt` handles all auth internally when given a room code

### Admin Configuration (appSettings)

| Field | Purpose |
|-------|---------|
| `hmsRoomCodeHost` | Room code for host role (streamers) |
| `hmsRoomCodeGuest` | Room code for guest role (viewers) |
| `hmsAccessKey` | (Optional) For server-side token generation fallback and 100ms REST API calls |
| `hmsSecret` | (Optional) For server-side 100ms REST API calls — **not** used for webhook auth (see below) |
| `hmsRoomId` | (Optional) For server-side token generation fallback |
| `hmsTemplateId` | (Optional) Reference |

### Stream Flow
1. Member navigates to `/app/stream` (also accessible via "Live" nav link)
2. `GET /streaming/room-code` returns the appropriate room code based on permissions:
   - Users with `go_live` capability → host room code
   - All other users → guest room code
3. If no stream is live, host can "Go Live":
   - Enters a stream title
   - `POST /streaming/start` creates a `stream_sessions` record + `live_stream` feed card
   - `HMSPrebuilt` renders with the host room code
4. If a stream is live, viewers click "Join Stream":
   - `HMSPrebuilt` renders with the guest room code
   - Feed shows a live banner with "Join Stream" button
5. Stream ends → `POST /streaming/end`:
   - Updates card status to `ended`
   - Updates session with `endedAt`, `peakViewers`

### Webhook Authentication

`POST /streaming/webhook` is authenticated via a **bearer token**, not HMAC. The server reads the `Authorization` header, strips the `Bearer ` prefix, and compares the result against the `HMS_WEBHOOK_SECRET` environment variable. A mismatch returns 401.

**Configuring in the 100ms dashboard:**
- Dashboard → Developer → Webhooks → Webhook Headers
- Add header name: `Authorization`, value: `Bearer <your_HMS_WEBHOOK_SECRET>` (the word "Bearer", a space, then the raw token value — no quotes)

**Common 401 causes:**
1. `HMS_WEBHOOK_SECRET` exists in both Replit Secrets **and** Configuration/env vars — the Configuration value wins and may be a placeholder like `dev-webhook-secret`. Delete the Configuration entry; the Secret will then apply.
2. The `Bearer ` prefix is missing or spelled wrong in the 100ms dashboard header value.

### Recording Pipeline (Webhook)
- `POST /streaming/webhook` — receives HMS events (authenticated as above)
- **`beam.recording.success`**: Creates a `recording` card in the feed, updates stream card with recording URL
- **`session.close.success`**: Marks stream as ended if not already
- **`peer.join.success`**: Increments viewer count, tracks peak
- **`peer.leave.success`**: Decrements viewer count (floor at 0)

### AI Summary Fetch (REST Fallback)
- `POST /streaming/recordings/:id/refresh-summary` calls 100ms `/v2/sessions/{session_id}/summary` and caches `summaryText`, `keyTopics`, `actionItems` onto the `stream_sessions` row.
- **Member auto-fallback** (no `force` flag): triggered by the Past Streams page when a freshly-ended recording has no cached summary yet. 5-minute per-session cooldown.
- **Admin force regenerate** (`?force=1`): admin-only, bypasses the cache to overwrite a stale or wrong summary. 30-second per-session cooldown, tracked in a separate map so it can't block (or be blocked by) the member fallback.
- Both paths require `recording_url` and `hms_session_id` to be set on the row; otherwise return `409`.

### Breakout Rooms

Breakout rooms let the host split viewers into smaller discussion groups during a live stream.

**100ms Dashboard Setup:**
1. In your template, create additional roles: `breakout-1`, `breakout-2`, ... `breakout-6`
2. Each breakout role should:
   - **Publish Strategy**: Audio + Video (no screen share)
   - **Subscribe Strategy**: Subscribe only to peers in the same breakout role + host
   - **Permissions**: Minimal (no end room, no role change)
3. Generate room codes for each breakout role
4. Paste them into Admin → Streaming → Breakout Room Codes

**Admin Configuration (appSettings):**

| Field | Purpose |
|-------|---------|
| `hmsBreakoutRoomCodes` | Array of up to 6 room codes for breakout roles |

**Flow:**
1. During an active stream, host clicks "Breakout" button → opens breakout panel
2. Host selects number of groups (2-6) and clicks "Start Breakout"
3. `POST /streaming/breakout/start` — fetches peer list from 100ms Active Room API, randomly assigns guests to groups, bulk-changes their roles to `breakout-1`, `breakout-2`, etc.
4. Each group's members can only see/hear their own group (controlled by 100ms subscribe strategy)
5. Host can broadcast messages to all groups via `POST /streaming/breakout/message`
6. Host clicks "End Breakout" → `POST /streaming/breakout/end` → all peers changed back to `guest` role
7. Breakout events are tracked in `breakout_sessions` table and shown in session history

**Requirements:**
- HMS Access Key, Secret, and Room ID are **required** for breakout rooms (server-to-server API calls)
- At least 2 breakout room codes must be configured
- Breakout roles must exist in the 100ms template with correct subscribe strategy

### Key Implementation Details
- Only ONE stream can be live at a time (single room)
- Recording cards are auto-published (no manual approval)
- Viewer count tracking only counts `guest` role peers, not `host`
- Stream status tracked on the card metadata: `live` | `ended`
- `HMSPrebuilt` is lazy-loaded to avoid impacting initial bundle size
- Server-side JWT token generation is kept as a fallback (`GET /streaming/token`) but the primary flow uses room codes
- The streaming page goes full-screen when joined, with an exit button overlay
- Breakout rooms use 100ms role-based subscriptions — no separate rooms created
- Breakout session count tracked per stream in `stream_sessions.breakout_count`

## SendGrid (Transactional Email + Monitoring)

**Module**: `server/modules/email/`

### Setup
- Optional `SENDGRID_API_KEY` environment variable
- `EMAIL_FROM` — sender address (e.g., `Community Name <noreply@yourdomain.com>`)
- If API key is not set, emails are silently skipped; admin monitoring endpoints return 503

### Transactional Emails
- **Invite email**: Sent when admin invites a new member. Contains invite token + "Accept invitation" button
- **Verification email**: Sent on registration for email verification
- HTML templates defined in code (inline HTML in the service functions)

### Admin Monitoring
- **Activity**: Fetches recent email events from SendGrid `/v3/messages`
- **Stats**: Aggregate delivery metrics from `/v3/stats` (requests, delivered, opens, clicks, bounces)
- **Senders**: Lists verified sender identities from `/v3/verified_senders`
- **Templates**: Lists dynamic templates from `/v3/templates`

### Key Implementation Details
- All admin email endpoints require `admin` role
- SendGrid API key is used both for sending and for monitoring API calls
- Activity endpoint supports filtering by `to_email`, `subject`, `query`
- Stats endpoint requires `start_date` and `end_date` in YYYY-MM-DD format

## Anthropic AI (Content Generation + Moderation)

**Module**: `server/modules/ai/` and `server/modules/agents/`

### Setup
- Optional `ANTHROPIC_API_KEY` environment variable
- If not set, AI features return unavailable status
- Model: `claude-sonnet-4-5` (or latest available)

### Content Generation
- `POST /ai/suggest` — generates content suggestions for posts
- Used by the editor to help members write better content

### AI Agent Processing
- Agent service (`agent-feed.service.ts`) uses Anthropic to:
  - **Generate summaries**: Pulls recent cards from watched topics, creates a "Community Digest" post
  - **Moderate content**: Evaluates posts against community guidelines
  - **Welcome messages**: Auto-greets new members
  - **FAQ responses**: Answers common questions based on configured knowledge
- Each agent call tracks `tokensUsed` and `durationMs` in the activity log

### Key Implementation Details
- API calls use the `@anthropic-ai/sdk` npm package
- System prompts are configurable per agent instance
- Rate limiting per agent prevents excessive API costs
- Agent-generated cards are marked with `isAgentGenerated: true` in metadata

## Outbound Webhook Dispatcher

**Module**: `server/modules/integrations/webhook-dispatcher.service.ts`

### Setup
- Admin configures webhook subscriptions via the Integrations admin page
- Each subscription gets an auto-generated HMAC signing secret
- Primary use case: notify GoHighLevel when new members sign up

### Supported Events
- `member.joined` — new user registered
- `member.left` — user deactivated
- `card.published` — new content published
- `card.deleted` — content removed
- `purchase.completed` — subscription purchased
- `enrollment.created` — user enrolled in course
- `enrollment.completed` — user completed course
- `comment.created` — new comment posted
- `stream.started` — live stream began
- `stream.ended` — live stream ended

### Delivery Flow
1. Platform service calls `dispatchEvent(event, data)`
2. Dispatcher finds all active webhook subscriptions matching the event
3. Each delivery is queued as an async job (non-blocking to the original request)
4. Job POSTs JSON payload to subscription URL with headers:
   - `X-Webhook-Signature`: HMAC SHA-256 of body using subscription secret
   - `X-Webhook-Event`: event name
   - `X-Webhook-Timestamp`: ISO timestamp
   - `User-Agent`: `Communitas-AI-Webhook/1.0`
5. Response logged in `webhook_delivery_log`

### Retry & Circuit Breaker
- Failed deliveries retry up to 3 times with 5s exponential backoff
- Each failure increments `failureCount` on the subscription
- When `failureCount >= 10`, subscription is auto-disabled
- Successful delivery resets `failureCount` to 0

### GHL Integration Example
To sync new members to GoHighLevel:
1. Admin creates a webhook subscription with URL pointing to a GHL workflow webhook trigger
2. Subscribe to the `member.joined` event
3. GHL receives the payload and creates/updates the contact in the CRM

## Capacitor Native Mobile

**Config**: `artifacts/communitas/capacitor.config.ts`
**Utilities**: `artifacts/communitas/src/lib/capacitor.ts`
**Native Init**: `artifacts/communitas/src/lib/native-init.ts`

### Setup
- App ID: `com.lionsnotsheep.brotherhood`
- Web directory: `dist/public`
- Splash screen: dark background with LNS logo
- Status bar: dark overlay style on iOS, dark theme on Android

### Platform Detection
- `isNativePlatform` — true on iOS/Android, false on web
- `isIOS`, `isAndroid`, `isWeb` — platform-specific checks
- `getApiBaseUrl()` — returns `VITE_API_URL` on native, origin-based URL on web

### Native Plugins

| Plugin | Purpose |
|--------|---------|
| `@capacitor/camera` | Photo capture + camera permissions |
| `@capacitor/filesystem` | Read files from native filesystem |
| `@capawesome/capacitor-file-picker` | Video library selection |
| `@capgo/capacitor-video-player` | Fullscreen native video playback |
| `@capacitor-community/keep-awake` | Prevent screen sleep during streams |
| `@capacitor/app` | App state change events (background/foreground) |
| `@capacitor/push-notifications` | Push notification registration + tap handling |

### Native Media Upload
- Photos: `Camera.getPhoto()` with Base64 result type
- Video library: `FilePicker.pickVideos()` from `@capawesome/capacitor-file-picker`
- Video recording: `input[capture=environment]` (HTML input, no Capacitor plugin)
- `NativeMediaActionSheet` component provides 4 options on native, standard file input on web

### Build Scripts
- `cap:sync` — sync web assets + native config
- `cap:copy` — copy web build to native projects
- `cap:add:ios` — add iOS platform
- `cap:add:android` — add Android platform

## Firebase / APNs (Push Notifications)

**Backend**: `artifacts/api-server/src/shared/push.ts`
**Hook**: `artifacts/communitas/src/hooks/use-push-notifications.ts`
**Schema**: `device_push_tokens` table

### Setup
- **Android (FCM)**: Requires `FIREBASE_SERVICE_ACCOUNT` env var (JSON service account key)
- **iOS (APNs)**: Requires `APNS_KEY` (the `.p8` key — see "Key format" below), `APNS_KEY_ID` (10-char Apple key id), `APNS_TEAM_ID` (10-char Apple team id), `APNS_PRODUCTION` (string `"true"` for production APNs gateway)

### `APNS_PRODUCTION` semantics — read this carefully
The server picks the APNs host at module load:
- `APNS_PRODUCTION=true` → `api.push.apple.com` (production gateway)
- anything else (including unset) → `api.sandbox.push.apple.com` (sandbox gateway)

**TestFlight and App Store builds always register PRODUCTION tokens**, even if your local Xcode entitlement file says `aps-environment=development`. App Store Connect rewrites the entitlement to `production` on upload. So:
- Production deployment serving TestFlight/App Store users → **`APNS_PRODUCTION=true` is mandatory**
- A dev environment that only ever serves Xcode-Run builds attached over USB → leave it unset / `false`

A mismatch (sandbox token sent to production, or vice versa) returns `400 BadDeviceToken` from APNs and the server then deactivates the token in `device_push_tokens`. Symptom: first test attempt logs the APNs reject; subsequent attempts return "No active push tokens registered" because the row was already marked inactive — re-launch the app to re-register a fresh token.

### Key format flexibility (`APNS_KEY`)
The Apple `.p8` file is a multi-line PEM. Replit's Secrets pane (and many editors / clipboard paths) silently convert newlines to spaces or `\n` literals on paste, which breaks OpenSSL parsing. `normalizeApnsKey()` in `push.ts` accepts all of these forms:
- Raw multi-line PEM with real newlines
- Base64-encoded PEM (the recommended form: `base64 -i AuthKey_*.p8 | pbcopy`)
- Single-line PEM with spaces between BEGIN, body, and END
- PEM with literal `\n` two-char sequences instead of newlines
- PEM with CRLF line endings, BOM, or surrounding quotes
- Bare base64 body without `-----BEGIN/END-----` markers (re-wrapped automatically)

If something still parses wrong it logs a warn-level `[apns] key looks malformed after normalization:` line with shape metadata only — never key bytes.

### Token Registration Flow
1. App launches → `use-push-notifications` hook requests permission. The hook wraps the Capacitor `PushNotifications` plugin in a plain object (`{ plugin: PushNotifications }`) before resolving promises with it, otherwise the native bridge probes `.then` on the plugin proxy and crashes registration.
2. On grant, device token received from FCM or APNs
3. `POST /notifications/register-device` stores token with platform in `device_push_tokens`
4. On logout, `DELETE /notifications/unregister-device` deactivates the token

### Push Delivery
- Android: FCM via `firebase-admin` SDK
- iOS: APNs HTTP/2 JWT-signed requests (native client, no Firebase dependency for iOS). JWT is regenerated every ~50 minutes; PEM is parsed via `crypto.createPrivateKey` and the resulting `KeyObject` is reused.
- Badge count: iOS pushes include unread notification count for badge
- Token invalidation: APNs `410 Gone` or `400 {BadDeviceToken | Unregistered | DeviceTokenNotForTopic}` auto-deactivates token in `device_push_tokens`

### Tap Routing
- `PushNotifications.addListener('pushNotificationActionPerformed')` in `native-init.ts`
- Routes based on notification type: feed posts → `/app?post=<id>`, messages → `/app/messages/<id>`, courses → `/app/courses/<id>`

### Verifying delivery end-to-end
1. Confirm startup log on the running container: `[apns] startup config: host=api.push.apple.com topic=com.lionsnotsheep.brotherhood APNS_PRODUCTION=true`
2. Open the app on a TestFlight device while logged in as an admin so a fresh production token is registered
3. In admin web → Overview → tap "Send Test Push"
4. Toast should read "Push sent to 1 of 1 device(s)"; phone should buzz with the canned test notification
5. If the toast says "Push sent" but the phone is silent → check phone's notification settings for the app, Do Not Disturb / Focus mode, and that the app is signed in (logout deactivates tokens)
6. If the toast says "Failed to deliver" → check deployment logs for the `APNs send failed (xxx): {"reason":"…"}` line — `BadDeviceToken` means env mismatch (see above), `TopicDisallowed` means the bundle id `APNS_BUNDLE_ID` constant in `push.ts` doesn't match the iOS app's actual bundle id

## Replit Object Storage (Media & Avatars)

**Module**: `artifacts/api-server/src/lib/objectStorage.ts`
**Routes**: `artifacts/api-server/src/routes/storage.ts`

### Setup
- Uses Replit's built-in Object Storage (no additional API keys required)
- Environment provides `DEFAULT_OBJECT_STORAGE_BUCKET_ID` automatically
- Files stored under `/objects/uploads/<uuid>` paths

### Upload Flow
1. Frontend calls `POST /api/storage/uploads/request-url` with `{ fileName, contentType }`
2. Server generates a presigned PUT URL (direct-to-GCS) and returns `{ objectPath, uploadUrl }`
3. Frontend uploads file directly to GCS via `PUT <uploadUrl>` with the file body
4. Frontend calls `POST /api/storage/uploads/verify` with `{ objectPath }` to confirm
5. `objectPath` is stored in the database (e.g., `avatarUrl` in `user_profiles`)

### Serving Private Files (Signed URLs)
- Database stores raw `objectPath` values, never direct URLs
- At API response time, `resolveMediaUrl(objectPath)` generates a 1-hour GCS signed GET URL via `signObjectURL()`
- `buildProfileResponse()` and `GET /auth/me` resolve avatar URLs before returning
- Frontend receives ready-to-use `https://storage.googleapis.com/...` URLs
- Fallback: if signing fails, the original path is returned

### Serving Files via Proxy
- `GET /api/storage/objects/*path` (JWT required) — streams private file bytes through the API server
- `GET /api/storage/public-objects/*filePath` (no auth) — streams public file bytes

### Key Implementation Details
- Presigned upload URLs are short-lived (minutes); signed GET URLs last 1 hour
- `resolveMediaUrls(record, fields)` batch-resolves multiple URL fields on an object
- Avatar uploads auto-save to the profile immediately (no separate Save step)
- Accepted image types: JPEG, PNG, GIF, WebP; max size: 10MB

## Inbound Subscription API

**Module**: `server/modules/integrations/` (inbound section)

### Setup
- Admin generates API keys via the admin Integrations page
- Keys use `cmai_` prefix + 64 hex chars
- Only the SHA-256 hash is stored; raw key shown once on creation

### Event Types
- `account.created` — creates a new user with temporary password
- `subscription.started` — activates user subscription + syncs entitlements
- `subscription.cancelled` — deactivates subscription
- `subscription.past_due` — marks subscription as past due
- `subscription.payment_recovered` — reactivates after recovery
- `subscription.upgraded` — upgrades plan
- `subscription.downgraded` — downgrades plan

### Flow
1. External system sends `POST /api/inbound/events` with `X-API-Key` header
2. Server validates API key (hash comparison)
3. Checks idempotency via `externalId` unique constraint
4. Dispatches event to appropriate handler
5. Updates event status to `processed` or `failed`

### Key Implementation Details
- API key validated from `X-API-Key` header
- Idempotency: duplicate `externalId` returns `status: 'skipped'`
- `account.created` NEVER exposes the temporary password in the API response
- All events logged in `inbound_events` table with status tracking

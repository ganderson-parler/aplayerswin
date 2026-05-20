# Business Rules — Communitas AI (Single App)

## 1. No Multi-Tenancy

This is a single-community app. There is no `tenantId` column on any table. No subdomain routing. No tenant resolution middleware. All data belongs to one community.

## 2. 2-Tier Auth Model

| Role | Scope | What they can do |
|------|-------|-----------------|
| `admin` | App-wide | Manage members, content moderation, billing/plans, courses, streaming, integrations, AI agents, referral settings, app settings |
| `member` | App-wide | Post, comment, like, join topics, enroll in courses, message, stream (if capable), earn referral discounts |

Admin is the community owner. There is no separate "platform admin" vs "community owner" — they are the same person.

## 3. Member Role System

### Role Types
- **`capability`**: Grants feature-level permissions (e.g., `go_live`, `create_events`, `moderate`)
- **`product`**: Auto-assigned when a product is purchased
- **`label`**: Display-only badge (e.g., "VIP", "Founding Member")
- **`admin`**: Elevated community-level access (e.g., moderators)

### Assignment Methods
- **`manual`**: Admin assigns via dashboard
- **`purchase`**: Auto-assigned via Stripe/IAP webhook when matching product is bought
- **`achievement`**: Triggered by gamification/progress milestones
- **`api`**: Programmatically assigned via inbound API

### Rules
- A user can have multiple roles simultaneously
- Duplicate active assignments are prevented (same user + same role); re-assigning a previously removed role reactivates the existing row via upsert
- Roles can have optional expiration dates
- Soft-deleting a role deactivates all its assignments
- All role changes are audited in `role_audit_log` (immutable log)
- Default roles (`isDefault = true`) are auto-assigned to new users on registration

## 4. Feed Access

The feed and topic listing endpoints (`GET /feed`, `GET /feed/topics`) require JWT authentication. Unauthenticated users are redirected to the login page. This means the feed is members-only — there is no public browsing of content.

In addition to JWT auth, every member-facing data route is also wrapped in the **hard subscription gate** (see §4a). A signed-in user without an active subscription sees the same gated experience as a signed-out user — they cannot browse content until they pay.

## 4a. Hard Subscription Gate (Pay-to-Enter)

The Lions Not Sheep Brotherhood is a paid community. Self-registration alone does not grant content access — the user must complete a successful payment before they can use any member-facing feature.

### `signup_status` Lifecycle
`users.signup_status` is one of:
- **`pending_payment`** — set on self-registration; user has an account but no entitlement
- **`active`** — set on first successful payment (Stripe webhook, Apple IAP verify, Google IAP verify, native checkout-confirm) OR when an admin grants complimentary access. The transition is **one-way** — refunds, cancellations, and lapsed renewals do NOT flip back to pending_payment (those are handled by the entitlement layer instead).
- **`inactive`** — reserved for future use (e.g., admin-soft-deleted accounts).

Admin-created members (via `POST /admin/members`) skip pending entirely and start as `'active'`.

### Server Enforcement
Middleware `requireActiveSubscription` (`artifacts/api-server/src/shared/subscription-gate.ts`) is applied to:
- All `feed/*` member routes (`/feed`, `/feed/topics`, `POST /feed/cards`, single-card GET/PATCH/DELETE, status transitions, comments, likes, votes)
- All `users/*` directory routes (`GET /users`, `/users/map`, `/users/:id`)
- All `messaging/*` routes
- All member-facing `streaming/*` routes (`/streaming/status`, `/streaming/start`, `/streaming/end`, `/streaming/token`, `/streaming/room-code`, the breakout endpoints, `/streaming/recordings`, `/streaming/recordings/topics`, `/streaming/recordings/:id/refresh-summary`, `/streaming/recordings/:id/playback`). The 100ms webhook (`/streaming/webhook`) is HMS-signed, not user-authenticated, and is not gated.
- Member `notifications/*` routes (`GET /notifications`, mark-read, read-all, preferences, register/unregister-device)

Bypasses (in order):
1. `req.user.role === 'admin'`
2. `users.complimentaryAccess === true`
3. The user's `user_subscriptions.status` is `'active'` or `'trialing'`

Otherwise responds:

```json
{
  "error": "Active subscription required",
  "code": "SUBSCRIPTION_REQUIRED",
  "requiresSubscription": true,
  "subscriptionStatus": null,
  "signupStatus": "pending_payment",
  "reason": "needs_signup"
}
```

`reason` is `"needs_signup"` when the user has never had a subscription row, `"needs_recovery"` when a previous row exists in any non-entitled state (cancelled, past_due, unpaid, incomplete, paused, etc.). The client uses `reason` to pick between `/checkout` and `/app/billing?recover=1` without re-deriving it.

A 30-second in-memory TTL cache (keyed by userId) avoids a per-request DB hit. The trade-off: a freshly paid user may take up to 30s for the gate to recognize them — except every successful-payment code path calls `invalidateSubscriptionGateCache(userId)` (via `markUserSignupActive`), so the lag only applies if the cache is warmed by a 403 in between the payment and the user's next request.

### Skipped Routes (Always Open to Logged-In Users)
- `/auth/*` — login, logout, /me, password change, 2FA
- `/billing/*` — checkout, subscription status, IAP verify, webhooks
- `/legal/*` — terms / privacy acceptance
- `/safety/account/*` — account deletion / data export
- Profile self-management — `PATCH /users/me/*`, `/users/me/onboarding/*`
- Every route already protected by `requireRole("admin")` (admins are pre-bypassed by rule 1)

### Client Enforcement
`useSubscriptionAccess()` calls `/auth/me` + `/billing/subscription` (react-query, 30s `staleTime`) and resolves to `loading | allowed | needsSignup | needsRecovery`:
- `needsSignup` → user has never paid → redirect to `/checkout`
- `needsRecovery` → user paid before but the subscription lapsed → redirect to `/app/billing?recover=1` (renders a forced-recovery banner with Update Payment / Log out / Delete account links; `AppShell` strips itself down to a minimal shell so the banner is the only thing on screen)

`<RequireActiveSubscription>` wraps routes inside `ProtectedRoute` (BEFORE the existing `OnboardingGate`). The whitelist (querystring is stripped before matching) is `/app/billing` and `/app/account-delete` only. Logout is reached via the "Log out" button in the recovery banner rather than a whitelisted route.

### Pending Account Sweep
A daily background job (`pending-payment-sweep.ts`, `SWEEP_DAYS = 7`, 90-second initial delay) hard-deletes users where:
- `signup_status = 'pending_payment'` AND
- `created_at < now() - 7 days` AND
- no `user_subscriptions` row AND
- no `product_purchases` row AND
- `complimentaryAccess = false`

`user_profiles` and `legal_document_acceptances` are cascaded first. The sweep always logs a heartbeat (including the zero-candidate case) so operators can confirm cadence. Hard delete (not anonymise) is acceptable because the gate prevents pending users from authoring any content.

Admins can also act on pending accounts directly:
- `GET /admin/members?status=pending` — the regular admin list endpoint, scoped to pending users
- `GET /admin/members/pending-count` → `{ count, sweepEligibleCount }` — total pending vs the subset the next nightly sweep will delete
- `POST /admin/members/pending/sweep` → `{ processed }` — manual sweep trigger
- `DELETE /admin/members/:id/pending` — single "Delete now" (returns 409 if user has paid, been comped, or already gone)

## 5. Content Visibility

Cards have a `visibility` field that controls who can see them:

| Visibility | Who can see |
|-----------|------------|
| `public` | Everyone (including unauthenticated visitors) |
| `members` | Authenticated users |
| `paid` | Users with an active paid subscription or qualifying purchase |
| `private` | Only the author and admin |

### Server Enforcement
Card visibility is enforced in `server/shared/content-gate.ts`:
- `buildGateContext()` pre-loads topic memberships + role capabilities per request
- `checkCardAccess()` evaluates visibility for each card against user context
- `redactGatedCard()` strips content/media from locked cards (preserves truncated title)
- Admin role bypasses all gating; authors always see their own content
- Topic-level gating: private/invite_only topics require topic membership
- Feed cards are NOT filtered out — they appear with `isGated: true` + `gateReason` so the frontend can render a locked state

### Frontend Enforcement
- `GatedCardOverlay` component replaces card body with lock icon + reason + upgrade prompt
- Action bar (like/comment/share/bookmark) is hidden for gated cards
- `RoleBadges` component shows role badges on member profiles

## 6. Content State Machine

Only `published` cards appear in the public feed. Authors can see their own `draft`, `processing`, and `rejected` items.

Valid transitions:
- `draft` → `processing`, `published`, `deleted`
- `processing` → `published`, `rejected`, `deleted`
- `published` → `draft` (unpublish), `deleted`
- `rejected` → `draft` (re-edit), `deleted`
- `deleted` → (terminal)

## 7. Referral Program

### Scope
Every member automatically gets a unique referral code on signup. There is no separate "affiliate registration" — it's built into the membership.

### How It Works
1. Member shares their invite link: `{APP_URL}/invite/{CODE}`
2. New user clicks → cookie set, click tracked
3. New user signs up → referral attributed to the inviter
4. Inviter earns a discount credit in the referral ledger

### Discount Ledger
- Each active referral earns the inviter a configurable discount (e.g., 10%)
- Discounts stack: 10 active referrals × 10% = 100% discount (free month)
- Max discount cap is configurable (e.g., 100% = free, or cap at 50%)
- Discounts apply to the next billing cycle automatically
- A referral is "active" as long as the referred user maintains an active subscription
- If a referred user cancels, the discount credit is removed from the inviter's ledger

### Admin Settings
- `discountPerReferral`: Percentage discount per active referral (default 10%)
- `maxDiscountPercent`: Maximum total discount allowed (default 100%)
- `referralWindowDays`: How long after click the referral attribution is valid (default 30 days)
- `cookieDurationDays`: How long the referral cookie persists (default 90 days)

### No Payouts (Phase 1)
In Phase 1, the referral program is purely a bill-reduction system. No Stripe Connect, no cash payouts. The value proposition is: "Invite friends, reduce your bill."

### Future Phase 2
Optional: Members connect a Stripe Express account to receive cash payouts for referrals instead of (or in addition to) bill discounts.

## 8. Billing

### Subscription Model
- Members subscribe to plans (monthly or annual billing)
- Plans are defined by admin with pricing, features, and limits
- Two payment sources: **Stripe** (web) and **Apple IAP** (iOS)

### Entitlement Layer
- Regardless of payment source, user access is determined by `user_entitlements`
- When a Stripe subscription is created/updated → entitlements are synced
- When an Apple IAP receipt is validated → entitlements are synced
- The entitlement record is the single source of truth for "what can this user access?"
- Features check entitlements, never check Stripe/Apple directly

### Plan Configuration
- Admin creates plans with: name, description, monthly price, annual price, feature list, limits
- Plans can be archived (soft delete) — existing subscribers unaffected
- Free tier is implicit (no subscription = free access to public content)

### Stripe Flow
1. Member selects plan → `POST /billing/checkout` → Stripe Checkout Session
2. Stripe redirects back after payment
3. Webhook `checkout.session.completed` → create/update `user_subscriptions` + sync `user_entitlements`
4. Webhook `customer.subscription.updated` → sync entitlements (see "Cancellation entitlement contract" below)
5. Webhook `customer.subscription.deleted` → downgrade entitlements + flip status to `expired`/`cancelled`

### Cancellation entitlement contract (Stripe)
Members and admins can both schedule a cancel without losing access through the paid period:

- **Member**: `POST /billing/cancel` (button on `/app/billing`)
- **Admin**: `POST /admin/members/:id/cancel-subscription` (button on `/admin/members/:id`)

Both endpoints set `cancel_at_period_end = true` on Stripe and stamp `cancelledAt` locally, but **do not** flip `user_subscriptions.status`. The status stays `active`/`trialing` so the hard subscription gate (§4a) keeps the member in the app until the period actually ends. The flip to `expired`/`cancelled` happens **only** on the real `customer.subscription.deleted` event.

The corresponding `…/resume-subscription` endpoint clears `cancel_at_period_end` and `cancelledAt`. UI "pending-cancel" detection requires entitled status AND a future period end so IAP refund/expiry rows (which legitimately set `status='cancelled'`) aren't mislabeled "cancels soon".

IAP-source rows are intentionally rejected by both cancel/resume endpoints with 400 — Apple and Google own that lifecycle and the member uses the platform-store deep link instead.

### Apple IAP Flow
1. Member purchases in-app → app sends receipt to `POST /billing/iap/verify`
2. Server validates receipt with Apple's verifyReceipt endpoint (or App Store Server API v2)
3. On valid purchase → create/update `user_subscriptions` (source: 'apple') + sync `user_entitlements`
4. Apple Server-to-Server v2 notifications → `POST /billing/iap/webhook` → JWS verified (incl. bundle ID + Production/Sandbox env claim) → sync entitlements on renewal/cancel/refund/expire/billing-retry/recover

### Google Play IAP Flow
1. Member purchases in-app → app verifies purchase via `POST /billing/iap/verify` (Android)
2. Google Real-Time Developer Notifications fan out via Pub/Sub push → `POST /billing/iap/google/notifications`
3. Endpoint requires `GOOGLE_RTDN_VERIFICATION_TOKEN` (and optionally validates the OIDC bearer audience `GOOGLE_RTDN_OIDC_AUDIENCE`)
4. Server fetches the latest subscription state from Android Publisher API and syncs `user_subscriptions` + `user_entitlements`

### Subscription Renewal-Failure (Billing Retry / Grace)
- Apple `DID_FAIL_TO_RENEW` and Google `SUBSCRIPTION_IN_GRACE_PERIOD` / `SUBSCRIPTION_ON_HOLD` set `user_subscriptions.inBillingRetry = true` while keeping `status = 'active'` so paid features remain accessible during the grace window.
- The member billing page surfaces an IAP-specific banner with a deep link to the App Store / Play Store subscription management screen.
- On `DID_RENEW` / `DID_RECOVER` / Google `SUBSCRIPTION_RECOVERED` → `inBillingRetry` and `cancelledAt` are cleared and purchase-roles are reassigned.
- On terminal `EXPIRED` / `REVOKE` / `SUBSCRIPTION_EXPIRED` → entitlements and purchase-roles are revoked.
- Webhook handlers return HTTP **503** on transient processing failures so Apple/Pub-Sub redeliver; the reserved idempotency row is released so the retry isn't dropped by the unique-key dedupe.

### iOS Checkout Routing (Apple Guideline 3.1.1)

Apple prohibits directing iOS users to external payment processors for in-app purchases. The billing page enforces a hard platform split:

- **iOS native (Capacitor)**: Tapping "Get Started" on any plan routes to `/checkout?forceIosPaywall=1&planId=…&interval=…`, which renders the StoreKit/IAP native checkout form via `cordova-plugin-purchase`. Stripe is never invoked.
- **Web**: Tapping "Get Started" calls `POST /billing/checkout` → Stripe Checkout Session as normal.

This split is enforced in `handleCheckout()` in `artifacts/communitas/src/pages/app/billing.tsx` using the `isIosNative` flag (`isNativePlatform && platform === "ios"`).

### Complimentary Access — Billing Page UI

Admin and comped accounts bypass the subscription gate server-side (§4a), but the billing page (`/app/billing`) has its own data-loading path. To ensure these users never see a paywall:

- When `user.role === 'admin'` OR `user.complimentaryAccess === true` (from `/auth/me`) OR `entitlements.source === 'complimentary'` with a non-expired `expiresAt`, the page renders a "Complimentary Access" card instead of the plan list.
- The "No active subscription" banner and "Available Plans" section are hidden entirely for these accounts.
- This prevents Apple reviewers (who receive comped accounts) from seeing Stripe on iOS, which would trigger a guideline 3.1.1 rejection.

### Referral Discount Application
- Before charging the next billing cycle, calculate active referral discounts
- For Stripe: create a coupon/promotion code or adjust the invoice amount
- For Apple IAP: discounts cannot be applied directly (Apple controls pricing) — consider offering Apple IAP at full price and Stripe with discount eligibility, or track credits for future use

## 8a. Streaming — AI Summary Regeneration

### Access Control
- **Member auto-fallback** (`POST /api/streaming/recordings/:id/refresh-summary`, no `force` flag): Any authenticated user. Returns the cached summary if present; otherwise pulls from 100ms once and caches. 5-minute per-session cooldown.
- **Admin force regenerate** (same endpoint with `?force=1` or `?force=true`): Admins only — non-admins receive `403`. Bypasses the "summary already exists" cache so a stale or wrong summary can be replaced. 30-second per-session cooldown, tracked independently of the member cooldown so neither path can lock out the other.
- **Frontend visibility**: The "Regenerate" button on Past Streams is rendered only when `user.role === 'admin'`. Members never see it.

### Cost Guardrails
- Both cooldowns exist to cap 100ms billing; the 30-second admin cooldown still allows hundreds of regenerations per day per recording, which is well within expected admin usage and cheap compared to the original transcription cost.

## 9. AI Agent System

### Access Control
- **Templates**: Managed by admin; visible to admin only
- **Agent instances**: Admin creates and configures agents
- **System templates**: Cannot be deactivated or deleted (`isSystem = true`)

### Rate Limiting
- Each agent has a `maxCardsPerDay` limit (default 10, max 100)
- Counter resets daily via background job
- Agents that exceed their daily limit are skipped during processing

### Agent Status Lifecycle
- `active` → can process tasks and create cards
- `paused` → manually paused, skipped during processing
- `error` → set automatically on failure
- `disabled` → soft-deleted

### Feed Integration
- Agent-generated cards include metadata: `{ isAgentGenerated: true, agentId, agentCapability }`
- Cards are posted with the agent's designated bot user as author
- The feed renders an "AI" badge on agent-generated cards for transparency

### Capabilities
- `content_summary`: Generates community digest posts from recent activity
- `moderation`: Evaluates posts for policy violations
- `welcome_message`: Auto-greets new members
- `faq_responder`: Answers common questions
- `engagement_prompt`: Generates discussion starters
- `content_tagging`: Auto-tags content

## 10. LMS Access Control

- Courses can be gated by subscription plan (requires specific entitlement)
- Courses can be gated by direct purchase (`priceType` = `one_time`)
- Free courses are accessible to all members
- Enrollment is required to track progress and access quiz/certificate features
- Lesson access within a course is controlled by `releaseMode`:
  - `all_at_once`: All lessons visible immediately on enrollment
  - `lesson_by_completion`: Next lesson unlocks only after completing the previous
  - `time_drip`: Lessons unlock on a schedule (`dripIntervalDays` after enrollment)

## 11. Live Streaming

- Single persistent 100ms room — no room CRUD, no plan-based template gating
- Admin configures HMS credentials (access key + secret) in app settings
- Admin creates one room in the 100ms dashboard and stores the room ID in settings
- When going live: create a stream session record, generate host/guest tokens
- When ending: mark session as ended, record peak viewers
- Recording: automated via HMS webhook (`beam.recording.success`) — creates a recording card
- Any member with the `go_live` capability can start a stream
- All members can view streams as guests

### Native Stream Permissions (Capacitor)
- On native platforms, camera and microphone permissions are requested before entering the stream room
- Camera uses `@capacitor/camera` native API; microphone uses `getUserMedia()` through the Capacitor WebView bridge
- Both permissions are required for hosts (Go Live) and guests (Join Stream)
- Denial shows a descriptive toast listing the specific missing permissions
- Screen stays awake during active stream via `@capacitor-community/keep-awake`
- When the app enters background or a phone call interrupts, video tracks are disabled while audio continues
- Fullscreen stream container uses safe area insets for notch/Dynamic Island/home indicator on iOS

## 12. Inbound Subscription API

- External platforms can push lifecycle events to manage member access
- API keys are app-wide (no tenant scoping)
- 7 supported event types: `account.created`, `subscription.started`, `subscription.cancelled`, `subscription.past_due`, `subscription.payment_recovered`, `subscription.upgraded`, `subscription.downgraded`
- Idempotency enforced via DB unique constraint on `external_id`
- `account.created` creates user with a temporary password (NEVER exposed in API response)
- API key validated from `X-API-Key` header

## 13. Broadcast Center (Admin Communications)

### Access Control
- Only users with `admin` system role can access broadcast endpoints
- Admin is always excluded from the recipient list (never messages self)

### Audience Targeting
- **Everyone**: All active non-admin members (default)
- **Targeted**: Filters applied with AND/intersection logic — each active filter narrows the audience
- Available filters:
  - **Plan**: Users with active subscriptions on selected plans
  - **Role**: Users with active community role assignments
  - **Location**: Case-insensitive partial match on profile location text (e.g., "Texas" matches "Austin, Texas")
  - **Activity**: Users who posted or commented within N days (7, 30, or 90). Uses `cards` + `card_comments` tables since there is no `lastLoginAt` field
  - **Inactivity**: Inverse of activity — users who have NOT posted or commented within N days
  - **Joined within**: Users registered within the last N days

### Delivery Modes
- **Notification**: Creates `system` notifications in the bell dropdown, pushed via WebSocket in real-time
- **Direct Message**: Creates/reuses DM conversations, sends a text message per recipient, triggers `new_message` + `unread_count_update` WebSocket events

### DM Delivery Rules
- Existing DM conversations between admin and each recipient are reused (DM deduplication)
- New conversations are created only when no existing DM exists
- Admin's `lastReadAt` is updated on send so the conversation doesn't appear unread for the admin
- Each DM also creates a `message` notification for the recipient
- Errors on individual recipients are silently skipped — remaining recipients still receive the message

## 14. Storage Auth

Private object storage files (`GET /storage/objects/*`) use `requireAuthWithQueryToken` middleware — accepts both:
- Standard `Authorization: Bearer <JWT>` header
- Query parameter `?token=<JWT>` (for `<img>` and `<video>` tags that cannot set headers)

All other authenticated routes use `requireAuth` (Bearer-only). The query token pattern is scoped exclusively to storage object GET requests.

The frontend utility `getAuthenticatedMediaUrl(url)` appends `?token=<JWT>` to media URLs so they render correctly in HTML media elements.

## 15. Webhook Dispatcher

- Admin configures outbound webhook endpoints
- Events: `member.joined`, `member.left`, `card.published`, `card.deleted`, `purchase.completed`, `enrollment.created`, `enrollment.completed`, `comment.created`, `stream.started`, `stream.ended`
- Payloads signed with HMAC SHA-256
- Retry: 3 attempts with exponential backoff
- Circuit breaker: auto-disable after 10 consecutive failures
- Primary use case: notify GHL when a new user signs up

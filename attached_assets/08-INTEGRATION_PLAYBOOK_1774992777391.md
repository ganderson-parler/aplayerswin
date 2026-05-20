# Integration Playbook — Communitas AI (Single App)

## Stripe (Direct Subscriptions)

**Module**: `server/modules/billing/`
**Schema**: `shared/schema/billing.ts`

### Setup
- Requires `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY` environment variables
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

### Referral Discounts with Stripe
- When calculating the next invoice, check the user's active referral discounts
- Option A: Create a Stripe Coupon/Promotion Code for the discount percentage and apply to the subscription
- Option B: Use Stripe's `invoice.upcoming` + manual invoice item adjustments
- Discount recalculation happens when referral status changes (new referral, referred user cancels)

### Key Implementation Details
- No Stripe Connect — all payments go directly to the platform's Stripe account
- No application fees — simple subscription billing
- Prices are in cents (matching plan's `priceMonthly` / `priceAnnual` fields)
- Checkout session includes `client_reference_id` = userId for attribution

## Apple In-App Purchase (IAP)

**Module**: `server/modules/billing/` (same module, separate service file)

### Setup
- Requires Apple App Store Connect credentials:
  - `APPLE_SHARED_SECRET` (for verifyReceipt endpoint)
  - `APPLE_BUNDLE_ID` (app bundle identifier)
- For App Store Server API v2 (recommended):
  - `APPLE_KEY_ID`, `APPLE_ISSUER_ID`, `APPLE_PRIVATE_KEY` (for JWT-based auth)
- Server-to-server notification URL configured in App Store Connect

### Receipt Validation Flow
1. User purchases subscription in iOS app
2. iOS app sends receipt data to `POST /billing/iap/verify`
3. Server validates receipt with Apple:
   - **Legacy**: `POST https://buy.itunes.apple.com/verifyReceipt` (or sandbox URL)
   - **V2 (preferred)**: App Store Server API `/inApps/v1/transactions/{transactionId}`
4. On valid purchase → create/update `user_subscriptions` (source: `'apple'`, `appleOriginalTransactionId`) + sync `user_entitlements`
5. Return entitlement status to the app

### Server-to-Server Notifications (V2)
- **URL**: `{APP_URL}/api/billing/iap/webhook`
- Apple sends signed JWS notifications for subscription lifecycle events:
  - `SUBSCRIBED` — new subscription
  - `DID_RENEW` — successful renewal
  - `DID_FAIL_TO_RENEW` — renewal failed (grace period)
  - `EXPIRED` — subscription expired
  - `DID_CHANGE_RENEWAL_PREF` — plan upgrade/downgrade
  - `REFUND` — Apple issued a refund
  - `REVOKE` — family sharing revoked
- Verify the signed JWS payload using Apple's public certificates
- Update `user_subscriptions` and sync `user_entitlements` accordingly

### Entitlement Unification
- Both Stripe and Apple subscriptions write to the same `user_entitlements` table
- The entitlement record stores: `userId`, `planLevel`, `features`, `expiresAt`, `source` ('stripe' | 'apple')
- All feature gates check `user_entitlements`, never Stripe or Apple directly
- If a user has both a Stripe and Apple subscription (edge case), use the higher-tier entitlement

### Product ID Mapping
- Apple product IDs (e.g., `com.communitas.pro.monthly`) must map to internal plan IDs
- Maintain a mapping table or config: `{ appleProductId → internalPlanId }`
- This mapping is used during receipt validation to determine which plan the user purchased

### Key Implementation Details
- Apple IAP does NOT support programmatic discounts — referral discounts only apply to Stripe billing
- Consider displaying a note in the iOS app: "Subscribe on the web to use referral discounts"
- Apple takes a 30% commission (15% for small businesses) — price accordingly
- Subscription management (cancel/upgrade) happens through Apple's subscription management UI, not your app
- Grace period and billing retry are managed by Apple

## 100ms HMS (Live Streaming)

**Module**: `server/modules/streaming/`

### Setup
- Requires `HMS_ACCESS_KEY` and `HMS_SECRET` environment variables
- Store in app settings (admin configures via Settings page)
- HMS webhook URL: `{APP_URL}/api/streaming/webhook` — configure in 100ms dashboard

### Single Room Architecture

Unlike the multi-tenant version (which had room CRUD, plan-gated templates, pre-staging dialogs), this app uses a **single persistent room**:

1. Admin creates ONE room in the 100ms Dashboard
2. Admin enters the room ID in app settings
3. That room is used for ALL streams
4. No room management UI needed

### Stream Flow
1. Member with `go_live` capability clicks "Go Live"
2. `POST /streaming/start`:
   - Creates a `stream_sessions` record
   - Creates a `live_stream` card in the feed
   - Returns HMS auth token with `host` role
3. Other members see the live stream card in the feed
4. `GET /streaming/token` — generates `guest` role token for viewers
5. Stream ends → `POST /streaming/end`:
   - Updates card status to `ended`
   - Updates session with `endedAt`, `peakViewers`

### Token Generation
- **Management tokens**: Short-lived JWTs (24h) for backend API calls to 100ms
  ```
  Header: { alg: 'HS256', typ: 'JWT' }
  Payload: { access_key, type: 'management', version: 2, iat, exp, jti }
  Sign with: HMS_SECRET
  ```
- **Auth tokens**: Generated for users joining a room
  ```
  Payload: { access_key, room_id, user_id, role: 'host'|'guest', type: 'app', version: 2 }
  ```

### Recording Pipeline (Webhook)
- `POST /streaming/webhook` — receives HMS events (raw body, before `express.json()`)
- Signature verified via HMAC SHA-256 using HMS secret (`x-100ms-signature` header)
- **`beam.recording.success`**: Creates a `recording` card in the feed, updates origin stream card with recording URL
- **`session.close.success`**: Marks stream as ended if not already
- **`peer.join.success`**: Increments viewer count, tracks peak
- **`peer.leave.success`**: Decrements viewer count (floor at 0)

### Key Implementation Details
- Only ONE stream can be live at a time (single room)
- Recording cards are auto-published (no manual approval)
- Viewer count tracking only counts `guest` role peers, not `host`
- Stream status tracked on the card metadata: `live` | `ended`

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

# Features — Communitas AI (Single App)

## Build Phases

### Phase 1 — Foundation + Core Community

| Feature | Priority | Description |
|---------|----------|-------------|
| Auth system | P0 | Login, register, JWT, TOTP 2FA, password change |
| User profiles | P0 | Bio, avatar, location, website |
| App settings | P0 | Single-row config for branding, feature toggles |
| Admin portal shell | P0 | AdminShell with sidebar navigation, dashboard |
| Member app shell | P0 | AppShell with header, navigation, user controls |
| Unified feed | P0 | Cards (post, event, poll), topics/channels, cursor pagination |
| Content state machine | P0 | draft → processing → published → deleted lifecycle |
| Comments & mentions | P0 | Threaded comments, @mention detection and notification |
| Likes & interactions | P0 | Toggle likes with denormalized counts |
| Member roles | P0 | Role definitions, assignments, capabilities, audit log |
| Content gating | P0 | Visibility levels (public/members/paid/private), server + frontend enforcement |
| Member management | P0 | Admin view of all members, activate/deactivate, role assignment |
| Admin member detail | P0 | Enriched single-member view with billing, roles, activity, courses, referrals |
| Member profile view | P0 | Public member profile at `/app/members/:id` with avatar, bio, roles, recent posts |
| Role badges | P0 | Reusable `RoleBadges` component on directory cards, feed posts, profile pages |

### Phase 2 — Communication

| Feature | Priority | Description |
|---------|----------|-------------|
| Direct messaging | P0 | 1:1 DMs with DM deduplication |
| Group messaging | P0 | Group conversations with participants |
| Threads & reactions | P0 | Threaded replies, emoji reactions (JSONB) |
| WebSocket real-time | P0 | Live message delivery, typing indicators |
| Notification system | P0 | 10 types, real-time WS push, bell dropdown, preferences |

### Phase 3 — Learning

| Feature | Priority | Description |
|---------|----------|-------------|
| Course builder | P0 | Admin creates courses (topics with type=course) |
| Lesson management | P0 | Lessons as cards, ordering, 3 release modes |
| Enrollments | P0 | Enroll/unenroll, progress tracking, auto-completion |
| Quizzes | P0 | Auto-graded quizzes (multiple choice, true/false, short answer) |
| Certificates | P0 | Auto-issued on course completion |
| Course catalog | P0 | Member-facing course listing with enrollment status |

### Phase 4 — Monetization

| Feature | Priority | Description |
|---------|----------|-------------|
| Subscription plans | P0 | Admin-defined plans with pricing and feature limits |
| Stripe billing | P0 | Checkout, webhooks, subscription lifecycle |
| Apple IAP | P0 | Receipt validation, JWS-verified Server-to-Server v2 notifications (bundle/env claim checks, subtype-aware mapping, billing retry/grace), entitlement sync ✅ |
| Google Play IAP | P0 | Purchase validation, Real-Time Developer Notifications via Pub/Sub (shared-secret + optional OIDC), billing retry/grace, entitlement sync ✅ |
| IAP webhook health | P1 | Idempotent `iap_webhook_events` audit log + admin health tile (last event, 30-day totals, recent failures), 503 transient-retry semantics ✅ |
| Entitlement layer | P0 | Unified access rights from any payment source |
| Referral program | P1 | Invite codes, click tracking, discount ledger |
| Referral admin | P1 | Settings, stats, ledger view |

### Phase 5 — Streaming & Media

| Feature | Priority | Description |
|---------|----------|-------------|
| Live streaming | P1 | Single 100ms room, go live/stop, viewer tracking |
| Past Streams + AI summaries | P1 | Searchable list of past recordings with 100ms-generated summary, key topics, action items; member auto-fallback fetch + admin in-place "Regenerate" button |
| Stream recording | P1 | Automated via HMS webhook, recording cards |
| Product cards | P2 | Purchasable content in the feed ✅ |

### Phase 7 — Member App Polish

| Feature | Priority | Description |
|---------|----------|-------------|
| Member profile view | P0 | Public `/app/members/:id` profile with avatar, bio, roles, posts ✅ |
| Role badges | P0 | Reusable RoleBadges component on directory, feed, profile ✅ |
| Feed infinite scroll | P0 | Cursor-based load-more pagination with frosted glass header ✅ |
| Avatar file upload | P0 | Object storage uploader replacing URL text input ✅ |
| Member map | P0 | Interactive Leaflet map with clustering, filters, proximity, heat map, split view ✅ |
| Enhanced profiles | P0 | Intro video, interests, lookingFor, haveToOffer, social links (Instagram, Twitter, LinkedIn) ✅ |
| Location autocomplete | P0 | Nominatim-powered city search with dropdown suggestions on profile page ✅ |
| Membership nav cleanup | P1 | Membership link moved to avatar dropdown (desktop) / below Settings (mobile) ✅ |
| Signed URL media serving | P0 | Private object storage files served via time-limited GCS signed URLs (1-hour TTL) ✅ |

### Phase 6 — Intelligence & Integrations

| Feature | Priority | Description |
|---------|----------|-------------|
| AI content generation | P1 | Anthropic-powered content suggestions and moderation ✅ |
| AI agents | P2 | Templates, instances, content summary, moderation ✅ |
| Webhook dispatcher | P1 | Outbound webhooks (GHL integration for new signups) ✅ |
| Inbound API | P2 | External systems push subscription events ✅ |
| Email monitoring | P2 | SendGrid activity/stats/senders dashboard ✅ |
| Transactional email | P1 | SendGrid invite emails, verification ✅ |

## Notification Types

All 10 types from the existing system carry forward:

| Type | Trigger | Description |
|------|---------|-------------|
| `like` | User likes a card | "X liked your post" |
| `comment` | User comments on a card | "X commented on your post" |
| `reply` | User replies to a comment | "X replied to your comment" |
| `mention` | User @mentions another in a comment | "X mentioned you" |
| `message` | New DM/group message (suppressed if recipient has conversation open) | "X sent you a message" |
| `course_enrolled` | User enrolls in a course | "You enrolled in X" |
| `quiz_result` | Quiz attempt graded | "You scored X% on quiz" |
| `certificate` | Certificate issued | "Certificate earned for X" |
| `referral` | Someone signs up via referral link | "X joined via your invite" |
| `system` | Admin sends system announcement | Broadcast to all members |
| `broadcast_dm` | Admin sends targeted DM | Direct message via Broadcast Center |

## Broadcast Center

Admin-only feature for targeted communications:

| Capability | Description |
|------------|-------------|
| Delivery modes | Notification (bell icon) or Direct Message (inbox) |
| Audience: Everyone | Sends to all active members |
| Audience: Targeted | Filter by plan, role, location, activity, inactivity, join date |
| Filter intersection | Multiple filters narrow the audience (AND logic) |
| Live preview | Real-time recipient count as filters are adjusted |
| Two-step send | Compose → Review summary → Confirm & send |
| DM deduplication | Reuses existing DM conversations with recipients |
| Batch inserts | Notifications inserted in batches of 100 for performance |

### Phase 8 — Native Mobile (Capacitor)

| Feature | Priority | Description |
|---------|----------|-------------|
| Capacitor shell | P0 | Native iOS/Android wrapper with splash screen, status bar, keyboard handling ✅ |
| Push notifications | P0 | FCM (Android) + APNs HTTP/2 JWT (iOS), device token management, tap routing ✅ |
| API base URL fix | P0 | `getApiBaseUrl()` for native/web, prevents `capacitor://localhost` failures ✅ |
| WebSocket native fix | P0 | WSS URL construction from `getApiBaseUrl()` for native builds ✅ |
| Push token cleanup | P0 | Logout deactivates device push tokens server-side ✅ |
| Push tap routing | P0 | Deep-link to correct page based on notification type + `relatedId` ✅ |
| iOS badge count | P0 | Unread count sent with each APNs push, token invalidation on 410 ✅ |
| Admin "Send Test Push" | P1 | Admin button on Overview page that fires a test push to the calling admin's own device tokens via `POST /notifications/test-self`; bypasses the don't-notify-yourself rule. Used to verify end-to-end APNs delivery without needing a second account ✅ |
| Robust APNs key parsing | P1 | `normalizeApnsKey()` accepts the `.p8` key in raw PEM, base64, single-line space-separated, escaped `\n`, CRLF, BOM, or quoted forms — pasting via the Replit Secrets pane survives every common copy/paste mangling ✅ |
| Native video player | P1 | `@capgo/capacitor-video-player` for fullscreen HLS/MP4 playback ✅ |
| Native media upload | P0 | Camera (`@capacitor/camera`), video picker (`@capawesome/capacitor-file-picker`), video recording (`input[capture]`) ✅ |
| Stream native optimizations | P1 | Keep-awake, permission pre-check, background handler, safe area CSS ✅ |

### Phase 9 — Security & Polish

| Feature | Priority | Description |
|---------|----------|-------------|
| Security hardening | P0 | Helmet, rate limiting, CORS, error handler ✅ |
| Email verification | P0 | SHA-256 hashed tokens, 24h expiry, resend cooldown ✅ |
| Password reset | P0 | SendGrid email, SHA-256 token, 1-hour expiry ✅ |
| Graceful shutdown | P1 | SIGTERM/SIGINT handlers, WS cleanup, DB drain ✅ |
| Admin settings expansion | P0 | Feature toggles, brand identity, registration, content defaults ✅ |
| Dynamic branding | P1 | Frontend applies admin-configured colors, gradients, fonts ✅ |
| Admin pagination | P1 | Cursor-based pagination on admin members + content pages ✅ |
| Storage auth fix | P0 | `requireAuthWithQueryToken` for media `<img>`/`<video>` tags ✅ |
| Hard subscription gate | P0 | Server `requireActiveSubscription` on member-facing routes returns `403 SUBSCRIPTION_REQUIRED` (with a `reason` of `needs_signup` or `needs_recovery`); client `useSubscriptionAccess` redirects to `/checkout` (never paid) or `/app/billing?recover=1` (lapsed); `AppShell` collapses to a minimal recovery shell; whitelist is `/app/billing` and `/app/account-delete` only — logout is a button on the recovery banner, not a whitelisted route. Admin/comp/active/trialing bypass. 30s TTL cache, invalidated by every `markUserSignupActive` call. ✅ |
| `pending_payment` lifecycle | P0 | New signups start as `users.signup_status='pending_payment'`; flipped to `'active'` (one-way) on first Stripe / Apple / Google payment OR admin comp grant. Daily sweep hard-deletes 7-day-old pending accounts with no subscription, no purchases, no comp. Admin Members page: Active / Pending Payment / Inactive tabs with per-row Delete now and "Run sweep now". `itms-apps://` deep link to App Store subscription management on iOS. ✅ |
| In-app cancel / resume (Stripe) | P0 | Member `POST /billing/cancel`/`/billing/resume` and admin `POST /admin/members/:id/cancel-subscription`/`/resume-subscription` set `cancel_at_period_end` on Stripe without flipping local `status` — entitlement is preserved through period end. Webhook downgraded-on-schedule bug (would have kicked members out the moment they cancelled) fixed in the same pass. Stripe-source only; IAP returns 400. Audit logs on admin actions. ✅ |
| Web checkout legal acceptance | P0 | Stripe (web) checkout form now collects + persists Code of Conduct / Terms / Privacy version acceptance via `pending_checkouts.accepted_*_version` columns and `provisionUserFromPendingCheckout` inserts `legal_document_acceptances` rows alongside user creation, matching the native IAP `/auth/register` path. Eliminates the first-login CoC re-prompt for new web subscribers. ✅ |
| iOS sticky `Sign in` header | P1 | `/checkout` shows a sticky top bar with `ChevronLeft` + "Sign in" (renders only on Capacitor native) since the WKWebView shell has no system back gesture and the wordmark sits behind the iOS notch. `padding-top: env(safe-area-inset-top)` clears the notch; tap calls `auth.logout()` then routes to `/auth`. ✅ |
| iOS edge-swipe-back gesture | P1 | `useIosEdgeSwipeBack` synthesizes the native iOS interactive pop gesture inside the single-WKWebView Capacitor app: touch within 24 px of left edge translates a `[data-ios-edge-swipe-target]` wrapper over a dim overlay; commit threshold is 50 % drag OR 0.5 px/ms flick velocity. Suppressed on root paths and when `history.length <= 1`. Vertical-dominant moves bail so page scrolling still works. iOS-native only. ✅ |
| IAP Restore Purchases + paywall screenshot | P0 | App Review 3.1.1 / 3.1.2 compliance. `restoreIapPurchases()` (`src/lib/iap-restore.ts`) drives `cordova-plugin-purchase`'s `store.restorePurchases()` and re-verifies each receipt via the existing `/api/billing/iap/apple/verify` (or Google) endpoint. **Restore Purchases** button rendered on the paywall (`/checkout`, native variant) and on the billing page header (`/app/billing`, iOS / Android only). Paywall now also shows the Apple-style auto-renewal disclosure paragraph + Terms / Privacy links inside the form footer. `?forceIosPaywall=1` URL escape hatch on `/checkout` flips the page to the App Store variant in a desktop browser so `screenshots-appstore.ts` can produce `app-store-assets/screenshots/06-paywall-ios.png` (uploaded into each IAP product Review Information slot in App Store Connect). ✅ |
| iOS paywall: comped access + StoreKit routing | P0 | Billing page (`/app/billing`) detects complimentary/admin access via `user.complimentaryAccess`, `user.role === 'admin'`, or `entitlements.source === 'complimentary'` — shows a "Complimentary Access" card and hides all plan/paywall UI. iOS native `handleCheckout` routes to `/checkout?forceIosPaywall=1` (StoreKit) instead of Stripe, satisfying Apple guideline 3.1.1. Required before App Store re-submission. ✅ |
| App Store marketing screenshots | P1 | `scripts/overlay-appstore-screenshots.ts` composites 1290×2796 Playwright screenshots with branded dark headers (red accent bar, wordmark, per-screen headline, subtext). Output in `app-store-assets/screenshots-marketing/` (6 files). Run via `pnpm ts-node scripts/overlay-appstore-screenshots.ts`. ✅ |
| Media signed-URL refresh (feed, messaging, profiles) | P0 | Signed R2/object-storage URLs (1-hour TTL) were expiring in long-open sessions, breaking feed images, message attachments, voice notes, and profile avatars. `AdaptiveMedia`, `MediaMessage`, `VoicePlayer`, and `ConversationItem` now intercept `onError`, re-fetch fresh signed URLs via `getAuthenticatedMediaUrl()`, and retry without user action. A "Tap to retry" prompt covers the brief re-fetch window. ✅ |
| Video composer preview + upload progress | P1 | Authors see an inline preview of the selected video (`URL.createObjectURL`) before uploading. File and video uploaders show a live progress bar from `XMLHttpRequest` `progress` events on the presigned R2 PUT. Previously uploads appeared to hang at 0%. ✅ |
| Native video player UX: retry, buffering, shimmer | P1 | Three native video polish items: (1) descriptive error card + "Try in browser" fallback when `@capgo/capacitor-video-player` fails; (2) buffering spinner overlay on HTML5 `waiting`/stalled events; (3) animated shimmer skeleton on recording/lesson feed cards while metadata loads. ✅ |
| Admin role badge ↔ system role sync | P0 | Admin badge in the member directory now reflects `user.role === 'admin'` (not a custom `member_roles` entry). Removing the admin badge now also demotes `users.role` back to `'member'` regardless of how admin was originally granted, closing a privilege escalation gap. ✅ |
| Conversation list avatar refresh | P0 | Participant profile photos in the conversation list were going stale when signed URLs expired in long sessions. List now re-fetches avatar URLs on focus/visibility-change and invalidates the relevant query cache. ✅ |

## Tech Debt to Avoid

- Do NOT add `tenantId` to any table — this is a single-community app
- Do NOT build room management CRUD — single persistent room only
- Do NOT build Stripe Connect — direct payments only
- Do NOT build corporate team management — single admin, use member roles for moderators
- Do NOT build CRM connectors — use webhook dispatcher for GHL integration instead
- The streaming endpoints (`/api/streaming/*`, including `/recordings` and `/recordings/:id/refresh-summary`) are NOT yet described in `lib/api-spec/openapi.yaml`. The Past Streams page calls them through a hand-written `streamingApi` client in `artifacts/communitas/src/lib/streaming-api.ts` rather than the generated orval client. Adding them to the spec is a worthwhile follow-up so request/response shapes (including the `?force=1` admin query param) are typed end-to-end.

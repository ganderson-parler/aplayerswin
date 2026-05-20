# API Context — Communitas AI (Single App)

## API Endpoints

All endpoints are prefixed with `/api/`.

### Auth (`/api/auth`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /auth/login | No | Login with email/password |
| POST | /auth/register | No | Register new user (reads referral cookie for attribution) |
| GET | /auth/me | JWT | Get current user with profile. Response includes `complimentaryAccess` so the client subscription gate can mirror the comp-bypass without waiting for `/billing/subscription`. (`signupStatus` is NOT exposed here — the client derives `needsSignup` vs `needsRecovery` from the gate's 403 `reason` field instead.) |
| POST | /auth/logout | No | Clear auth state |
| POST | /auth/2fa/setup | JWT | Generate TOTP secret |
| POST | /auth/2fa/verify | JWT | Verify TOTP code |
| DELETE | /auth/2fa | JWT | Disable 2FA |
| POST | /auth/2fa/challenge | Rate-limited | Verify 2FA during login |
| POST | /auth/change-password | JWT | Change password (current + new) |
| GET | /auth/invite/:token | No | Validate invite token |
| GET | /auth/verify-email | No | Verify email via token (query param) |
| POST | /auth/resend-verification | JWT | Resend verification email (with cooldown) |
| POST | /auth/forgot-password | No | Send password reset email |
| POST | /auth/reset-password | No | Reset password with token |

### Feed (`/api/feed`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /feed/topics | JWT | List topics |
| POST | /feed/topics | JWT + Admin | Create topic |
| PATCH | /feed/topics/:id | JWT + Admin | Update topic |
| DELETE | /feed/topics/:id | JWT + Admin | Delete topic |
| GET | /feed | JWT | Paginated feed (cursor, limit, topicId, authorId, type) |
| GET | /feed/cards/:id | No | Get single card (with gating applied) |
| POST | /feed/cards | JWT | Create card |
| PATCH | /feed/cards/:id | JWT | Update card (author or admin) |
| PATCH | /feed/cards/:id/status | JWT | Transition card status (state machine) |
| DELETE | /feed/cards/:id | JWT | Soft-delete card (author or admin) |
| POST | /feed/cards/:id/like | JWT | Toggle like |
| POST | /feed/cards/:id/vote | JWT | Vote on a poll option |
| GET | /feed/cards/:id/comments | No | Paginated comments (cursor, limit) |
| POST | /feed/cards/:id/comments | JWT | Add comment (with @mention detection) |
| GET | /feed/stats | JWT | Feed content statistics |

### Users (`/api/users`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /users | No | Paginated member list (search, cursor, limit) |
| GET | /users/map | JWT | Members with map coordinates + roles (for member map) |
| GET | /users/:id | No | Single member profile with role badges |
| PATCH | /users/me/profile | JWT | Update own profile (auto-geocodes location) |
| POST | /users/invite | JWT + Admin | Send invite email |

### Admin (`/api/admin`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /admin/dashboard | Admin | Dashboard stats (members, revenue, content, streams) |
| GET | /admin/members | Admin | Paginated member list with subscription status. Filter `?status=active\|inactive\|pending\|all` (default `active`). Each row includes `signupStatus`. |
| GET | /admin/members/pending-count | Admin | `{ count, sweepEligibleCount }` for the Pending Payment tab badge — total pending vs the subset the next nightly sweep will hard-delete |
| POST | /admin/members/pending/sweep | Admin | Manually trigger the pending-payment hard-delete sweep; returns `{ processed }` |
| DELETE | /admin/members/:id/pending | Admin | "Delete now" — hard-delete a single pending account (returns 409 if user has paid / been comped / already gone). The two literal `pending-count` and `pending/sweep` paths above are registered BEFORE `/admin/members/:id` so `parseInt(":id") = NaN → 400` collisions are avoided. |
| GET | /admin/members/:id | Admin | Detailed member view (profile, billing, roles, activity, courses, referrals). Includes `signupStatus`. |
| PATCH | /admin/members/:id | Admin | Activate/deactivate/update member |
| POST | /admin/members/:id/cancel-subscription | Admin | Schedule cancel-at-period-end on a member's Stripe sub on their behalf. Stripe-source only (IAP rejected — admins must use App Store / Play Store dashboards). Mirrors the `/billing/cancel` entitlement-preservation contract. Writes a structured audit log line with `adminId`, `targetUserId`, `subscriptionId`. |
| POST | /admin/members/:id/resume-subscription | Admin | Clear cancel-at-period-end on a member's Stripe sub. Stripe-source only. Audited like cancel. |
| GET | /admin/settings | Admin | App settings (branding, features, HMS config) |
| PATCH | /admin/settings | Admin | Update app settings |
| GET | /admin/plans | Admin | List subscription plans |
| GET | /admin/plans/:id | Admin | Get single plan |
| POST | /admin/plans | Admin | Create plan |
| PATCH | /admin/plans/:id | Admin | Update plan |
| DELETE | /admin/plans/:id | Admin | Archive plan (soft delete) |
| POST | /admin/plans/:id/sync-stripe | Admin | Sync plan to Stripe product + prices |

### Billing (`/api/billing`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /billing/config | No | Get Stripe publishable key + connected account ID |
| GET | /billing/plans | No | List active subscription plans (public pricing page) |
| GET | /billing/subscription | JWT | Current user's subscription + entitlements |
| POST | /billing/checkout | JWT | Create Stripe Checkout Session (subscription) |
| POST | /billing/cancel | JWT | Schedule cancel-at-period-end on the caller's Stripe sub. Stripe-source only (IAP returns 400 — store-only). Status stays `active`/`trialing` until the actual `customer.subscription.deleted` event so entitlement is preserved through period end. Optimistic local DB update; webhook reconciles authoritatively. |
| POST | /billing/resume | JWT | Clear cancel-at-period-end and local `cancelledAt` for the caller's Stripe sub. |
| POST | /billing/product-checkout | JWT | Create Stripe Checkout Session (one-time product purchase) |
| GET | /billing/product-purchases | JWT | List current user's completed product purchases |
| POST | /billing/webhook | Stripe signature | Stripe webhook (checkout.session.completed, subscription.updated/deleted) |
| POST | /billing/checkout-intent | Optional JWT | Create checkout intent for embedded Stripe Elements (new member acquisition) |
| POST | /billing/checkout-confirm | No | Confirm checkout intent with server-signed token |
| POST | /billing/iap/verify | JWT | Validate Apple IAP receipt + sync entitlements |
| POST | /billing/iap/webhook | Apple JWS signature | Apple App Store Server-to-Server v2 notifications (verifies bundle ID + Production/Sandbox env claim; returns 503 on transient processing failures so Apple retries) |
| POST | /billing/iap/google/notifications | Pub/Sub shared-secret token (+ optional OIDC audience) | Google Play Real-Time Developer Notifications via Pub/Sub push (returns 503 on transient processing failures so Pub/Sub retries) |
| GET | /admin/iap/health | JWT + Admin | IAP webhook health: last event per platform, 30-day totals/error counts, 20 most recent `iap_webhook_events` rows |

### Messaging (`/api/messaging`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /messaging/conversations | JWT | List user's conversations (cursor, limit) |
| POST | /messaging/conversations | JWT | Create DM or group conversation |
| GET | /messaging/conversations/:id | JWT | Get conversation with participants |
| POST | /messaging/conversations/:id/read | JWT | Mark conversation as read |
| GET | /messaging/conversations/:id/messages | JWT | Paginated messages (cursor, limit) |
| POST | /messaging/conversations/:id/messages | JWT | Send message (broadcasts via WebSocket) |
| GET | /messaging/conversations/:cId/messages/:mId/thread | JWT | Thread replies (cursor, limit) |
| POST | /messaging/messages/:id/reactions | JWT | Toggle emoji reaction |
| GET | /messaging/unread-count | JWT | Get total unread conversation count |
| GET | /messaging/link-preview | JWT | Fetch Open Graph preview for a URL |

### LMS — Public (`/api/lms`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /lms/courses/count | No | Total course count |
| GET | /lms/courses | No | List courses (with enrollment status if logged in) |
| GET | /lms/courses/:courseId | No | Course detail with lessons, enrollment, stats |
| POST | /lms/courses/:courseId/enroll | JWT | Enroll in a course |
| POST | /lms/courses/:courseId/unenroll | JWT | Unenroll from a course |
| POST | /lms/lessons/:lessonId/start | JWT | Start a lesson (marks in_progress) |
| POST | /lms/lessons/:lessonId/complete | JWT | Complete a lesson |
| POST | /lms/lessons/:lessonId/time | JWT | Record time spent on a lesson |
| GET | /lms/quizzes/:quizId | JWT | Get quiz with questions (answers hidden) + attempts |
| POST | /lms/quizzes/:quizId/submit | JWT | Submit quiz attempt (auto-graded) |
| GET | /lms/certificates | JWT | List user's certificates |
| GET | /lms/certificates/:enrollmentId | JWT | Get specific certificate |

### LMS — Admin Management (`/api/lms/manage`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /lms/manage/courses | JWT + Admin | Create course |
| PATCH | /lms/manage/courses/:courseId | JWT + Admin | Update course |
| DELETE | /lms/manage/courses/:courseId | JWT + Admin | Delete course |
| POST | /lms/manage/courses/:courseId/lessons | JWT + Admin | Add lesson to course |
| PATCH | /lms/manage/lessons/:lessonId | JWT + Admin | Update lesson |
| DELETE | /lms/manage/lessons/:lessonId | JWT + Admin | Delete lesson |
| POST | /lms/manage/courses/:courseId/reorder | JWT + Admin | Reorder lessons |
| GET | /lms/manage/courses/:courseId/students | JWT + Admin | List enrolled students with progress |
| POST | /lms/manage/quizzes | JWT + Admin | Create quiz |
| PATCH | /lms/manage/quizzes/:quizId | JWT + Admin | Update quiz |
| DELETE | /lms/manage/quizzes/:quizId | JWT + Admin | Delete quiz |
| GET | /lms/manage/quizzes/:quizId/questions | JWT + Admin | List questions (with answers) |
| POST | /lms/manage/quizzes/:quizId/questions | JWT + Admin | Add question |
| PATCH | /lms/manage/questions/:questionId | JWT + Admin | Update question |
| DELETE | /lms/manage/questions/:questionId | JWT + Admin | Delete question |

### Streaming (`/api/streaming`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /streaming/start | JWT (go_live capability) | Start stream in the single room, create session |
| GET | /streaming/token | JWT | Get viewer/host token for the active stream |
| POST | /streaming/end | JWT + Admin/host | End current stream |
| GET | /streaming/status | No | Check if a stream is currently live |
| GET | /streaming/room-code | JWT | Get host or guest room code based on user capabilities |
| GET | /streaming/breakout/peers | JWT | Get peer list for breakout assignment |
| POST | /streaming/breakout/start | JWT | Start breakout rooms (splits viewers into groups) |
| POST | /streaming/breakout/end | JWT | End breakout rooms (return all to main room) |
| POST | /streaming/breakout/message | JWT | Broadcast message to all breakout groups |
| POST | /streaming/webhook | HMS signature | HMS webhook (recording, session close, peer join/leave) |
| GET | /streaming/recordings | JWT | Paginated past-stream recordings (cursor, q, topic) |
| GET | /streaming/recordings/topics | JWT | Distinct AI key-topic chips, ordered by frequency |
| POST | /streaming/recordings/:id/refresh-summary | JWT (force=1 → Admin) | Re-pull AI summary from 100ms. Without `?force=1`: cached, 5-min cooldown, member auto-fallback. With `?force=1`: admin-only, bypasses cache, 30-sec cooldown |
| GET | /streaming/recordings/:id/playback | JWT (token query) | Authenticated redirect to recording playback URL |

### Roles (`/api/roles`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /roles | JWT | List role definitions |
| POST | /roles | JWT + Admin | Create role |
| PATCH | /roles/:id | JWT + Admin | Update role |
| DELETE | /roles/:id | JWT + Admin | Soft-delete role + deactivate assignments |
| POST | /roles/assign | JWT + Admin | Assign role to user |
| POST | /roles/unassign | JWT + Admin | Remove role from user |
| GET | /roles/user/:userId | JWT | Get user's active roles |
| GET | /roles/:id/members | JWT + Admin | Paginated list of role members |
| GET | /roles/audit | JWT + Admin | Paginated role audit log |

### Referral (`/api/referral`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /referral/me | JWT | Get own referral code, stats, discount summary |
| GET | /referral/invite/:code | No | Track click, set cookie, redirect to signup |
| GET | /referral/leaderboard | JWT | Top referrers (optional, gamification) |

### Admin Referral (`/api/admin/referral`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /admin/referral/settings | Admin | Get referral program settings |
| PATCH | /admin/referral/settings | Admin | Update settings (discount %, max cap, etc.) |
| GET | /admin/referral/stats | Admin | Platform referral stats |
| GET | /admin/referral/ledger | Admin | Paginated discount ledger across all users |

### Notifications (`/api/notifications`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /notifications | JWT | Paginated notifications (cursor, limit) + unread count |
| POST | /notifications/:id/read | JWT | Mark single notification as read |
| POST | /notifications/read-all | JWT | Mark all notifications as read |
| GET | /notifications/preferences | JWT | Get notification preferences |
| PATCH | /notifications/preferences | JWT | Update notification preferences |
| POST | /notifications/system | Admin | Send system announcement to all members |
| POST | /notifications/register-device | JWT | Register a device push token (FCM/APNs) |
| DELETE | /notifications/unregister-device | JWT | Deactivate a device push token |
| POST | /notifications/test-self | Admin | Send a canned test push to the calling admin's own active device tokens (bypasses the don't-notify-yourself rule); returns `{ sent, failed, deviceCount }` |
| POST | /admin/broadcast | Admin | Targeted broadcast (notification or DM) with audience filters |
| POST | /admin/broadcast/preview | Admin | Preview recipient count for audience filters |
| GET | /admin/broadcast/filters | Admin | List available plans and roles for filter UI |

### AI (`/api/ai`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /ai/status | No | AI feature availability |
| POST | /ai/suggest | JWT | Generate content suggestions |
| POST | /ai/moderate | JWT + Admin | Moderate content |

### Agents (`/api/agents`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /agents/templates | JWT + Admin | List agent templates |
| GET | /agents/templates/:id | JWT + Admin | Get single template |
| POST | /agents/templates | JWT + Admin | Create agent template |
| PATCH | /agents/templates/:id | JWT + Admin | Update template |
| DELETE | /agents/templates/:id | JWT + Admin | Soft-delete template |
| GET | /agents | JWT + Admin | List active agent instances |
| GET | /agents/:id | JWT + Admin | Get single agent |
| POST | /agents | JWT + Admin | Create agent from template |
| PATCH | /agents/:id | JWT + Admin | Update agent config |
| DELETE | /agents/:id | JWT + Admin | Disable agent |
| GET | /agents/:id/activity | JWT + Admin | Paginated activity log |
| POST | /agents/process | JWT + Admin | Trigger agent task processing |

### Integrations (`/api/integrations`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /integrations/webhooks | JWT + Admin | List webhook subscriptions |
| POST | /integrations/webhooks | JWT + Admin | Create webhook subscription |
| PATCH | /integrations/webhooks/:id | JWT + Admin | Update webhook |
| DELETE | /integrations/webhooks/:id | JWT + Admin | Soft-delete webhook |
| POST | /integrations/webhooks/:id/test | JWT + Admin | Send test webhook |
| GET | /integrations/webhooks/:id/deliveries | JWT + Admin | Paginated delivery log for a webhook |

### Inbound API (`/api/inbound`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /inbound/events | X-API-Key | Process an inbound lifecycle event |

### Inbound API — Admin (`/api/admin/inbound`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /admin/inbound/keys | Admin | List API keys |
| POST | /admin/inbound/keys | Admin | Generate a new API key (raw key returned once) |
| DELETE | /admin/inbound/keys/:id | Admin | Revoke an API key |
| GET | /admin/inbound/events | Admin | List recent inbound events |
| GET | /admin/inbound/stats | Admin | Event counts by status |

### Email Admin (`/api/email/admin`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /email/admin/activity | Admin | Recent email activity from SendGrid |
| GET | /email/admin/stats | Admin | Aggregate delivery stats |
| GET | /email/admin/templates | Admin | List SendGrid dynamic templates |
| GET | /email/admin/senders | Admin | List verified sender identities |

### App Settings (`/api/app`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /app/settings | No | Public app settings (enabled features, branding) |
| GET | /app/brand-logo | No | Serve brand logo image |

### Admin (`/api/admin`) — Additional

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /admin/activity | Admin | Recent admin activity log |

### Object Storage (`/api/storage`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /storage/uploads/request-url | JWT | Request a presigned upload URL (returns objectPath + signed PUT URL) |
| POST | /storage/uploads/verify | JWT | Verify an upload completed successfully |
| GET | /storage/public-objects/*filePath | No | Serve a public object (streams bytes, no auth) |
| GET | /storage/objects/*path | JWT or ?token= | Serve a private object (streams bytes, Bearer or query token) |

### WebSocket (`/ws`)

| Type | Direction | Description |
|------|-----------|-------------|
| `connected` | Server → Client | Confirms auth + connection |
| `subscribe` | Client → Server | Subscribe to conversation updates |
| `unsubscribe` | Client → Server | Unsubscribe from conversation |
| `typing` | Client → Server | Broadcast typing indicator |
| `typing` | Server → Client | Typing indicator from another user |
| `new_message` | Server → Client | New message in subscribed conversation |
| `reaction_update` | Server → Client | Reaction changed on a message |
| `notification` | Server → Client | New notification pushed to user |
| `unread_count_update` | Server → Client | Unread DM count changed (triggers badge refresh) |

## Hard Subscription Gate (403 Response)

Member-facing data routes (full `feed/*` member surface, `users/*` directory, all `messaging/*`, the entire member-facing `streaming/*` surface including `/streaming/status`/`start`/`end`/breakout/recordings/playback, and member `notifications/*`) are wrapped in the `requireActiveSubscription` middleware. A user who is not admin, not complimentary, and whose latest `user_subscriptions.status` is not `active`/`trialing` receives:

```json
HTTP/1.1 403 Forbidden
{
  "error": "Active subscription required",
  "code": "SUBSCRIPTION_REQUIRED",
  "requiresSubscription": true,
  "subscriptionStatus": null,
  "signupStatus": "pending_payment",
  "reason": "needs_signup"
}
```

`reason` is `"needs_signup"` when there is no `user_subscriptions` row at all and `"needs_recovery"` when one exists in any non-entitled state. The client picks between `/checkout` and `/app/billing?recover=1` from this field.

Skipped: `/auth/*`, `/billing/*`, `/legal/*`, `/safety/account/*`, profile self (`PATCH /users/me/*`, onboarding), every `requireRole("admin")` route. The 100ms webhook `/streaming/webhook` is HMS-signed and not user-authenticated, so it bypasses the gate entirely. See `docs/02-BUSINESS_RULES.md` §4a for the full bypass rules.

## Pagination

All list endpoints use cursor-based pagination:
- Query params: `?limit=20&cursor=<base64url_encoded_cursor>`
- Response shape: `{ data: T[], nextCursor: string | null, hasMore: boolean }`
- Cursor encodes `{ c: "<ISO timestamp>" }` as base64url
- Default limit: 20 (feed, admin), 30 (users), 50 (comments)
- Max limit: 100

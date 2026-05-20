# Data Model — Communitas AI (Single App)

## Overview

This document defines the complete database schema for the single-community app. There are approximately 30 tables organized into 9 domains. No table has a `tenantId` column — this is a single-community application.

All schemas are defined in `shared/schema/*.ts` using Drizzle ORM and applied via `npm run db:push`.

## ID Conventions

- **Serial IDs**: Used for tables where IDs are internal-only (roles, assignments, settings, progress tracking)
- **Nanoid text IDs**: Used for user-facing entities that may appear in URLs or API responses (cards, topics, conversations, messages, enrollments, certificates, quizzes)
- **Generated format**: `nanoid(21)` — 21-char URL-safe string

## Schema Files

```
lib/db/src/schema/
  users.ts          Users, profiles, invites
  feed.ts           Topics, cards, comments, interactions, notifications
  messaging.ts      Conversations, participants, messages
  lms.ts            Enrollments, progress, quizzes, questions, attempts, certificates
  billing.ts        Plans, subscriptions, entitlements, product purchases
  roles.ts          Role definitions, assignments, audit log
  referral.ts       Codes, clicks, ledger, settings
  agents.ts         Templates, instances, activity log
  integrations.ts   Webhook subscriptions, delivery log, inbound API keys, inbound events
  streaming.ts      Stream sessions
```

## Domain: Users

### `users`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | Internal user ID |
| `email` | text | unique, not null | Login email (case-insensitive uniqueness) |
| `username` | text | unique | Display username |
| `passwordHash` | text | not null | bcrypt hashed password |
| `role` | text | not null, default 'member' | `'admin'` or `'member'` |
| `firstName` | text | | First name |
| `lastName` | text | | Last name |
| `isActive` | boolean | default true | Soft-delete flag |
| `twoFactorSecret` | text | | TOTP secret (if 2FA enabled) |
| `twoFactorEnabled` | boolean | default false | Whether 2FA is active |
| `complimentaryAccess` | boolean | default false | Admin-granted bypass for the paid-content gate AND the hard subscription gate |
| `signupStatus` | text | not null, default 'active' | `'active' \| 'pending_payment' \| 'inactive'`. Self-registration sets `'pending_payment'`; first successful payment OR admin comp-grant flips to `'active'` (one-way). Drives the hard subscription gate (see `docs/02-BUSINESS_RULES.md` §4a). Migration: `lib/db/migrations/008_add_signup_status.sql` (idempotent, backfills NULLs to `'active'`). |
| `createdAt` | timestamp | default now() | Registration date |

### `user_profiles`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `userId` | integer | FK → users, unique | One profile per user |
| `bio` | text | | User biography |
| `avatarUrl` | text | | Profile picture URL |
| `location` | text | | City/region (free text) |
| `website` | text | | Personal website |
| `latitude` | real | nullable | Geocoded latitude (city-level, via Nominatim) |
| `longitude` | real | nullable | Geocoded longitude (city-level, via Nominatim) |
| `showOnMap` | boolean | not null, default true | Opt-in to appear on member map |
| `notificationPreferences` | jsonb | default all-true | Per-type notification toggles |
| `introVideoUrl` | text | nullable | Intro video URL |
| `interests` | text | nullable | Comma-separated interests (stored as text, parsed as array) |
| `lookingFor` | text | nullable | What the member is looking for |
| `haveToOffer` | text | nullable | What the member has to offer |
| `instagramUrl` | text | nullable | Instagram profile URL |
| `twitterUrl` | text | nullable | Twitter/X profile URL |
| `linkedinUrl` | text | nullable | LinkedIn profile URL |
| `updatedAt` | timestamp | | Last profile update |

## Domain: Feed

### `topics`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | Topic ID |
| `name` | text | not null | Display name |
| `slug` | text | unique | URL-friendly identifier |
| `description` | text | | Topic description |
| `type` | text | not null, default 'general' | `'general'`, `'course'`, `'group'`, `'channel'` |
| `privacy` | text | default 'public' | `'public'`, `'private'`, `'invite_only'` |
| `metadata` | jsonb | | Type-specific data (course config for type='course') |
| `memberCount` | integer | default 0 | Denormalized count |
| `createdBy` | integer | FK → users | Topic creator |
| `isActive` | boolean | default true | Soft-delete |
| `createdAt` | timestamp | default now() | |

### `topic_memberships`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `topicId` | text | FK → topics | |
| `userId` | integer | FK → users | |
| `role` | text | default 'member' | `'owner'`, `'admin'`, `'member'` |
| `joinedAt` | timestamp | default now() | |

Unique constraint on `(topicId, userId)`.

### `cards`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | Card ID |
| `topicId` | text | FK → topics | Which topic this card belongs to |
| `authorId` | integer | FK → users | Who created it |
| `type` | text | not null | `'post'`, `'lesson'`, `'event'`, `'product'`, `'live_stream'`, `'poll'`, `'recording'`, `'course'` |
| `title` | text | | Card title |
| `content` | text | | Card body (rich text / markdown) |
| `mediaUrls` | text[] | | Attached media |
| `visibility` | text | default 'members' | `'public'`, `'members'`, `'paid'`, `'private'` |
| `status` | text | default 'draft' | State machine: `'draft'`, `'processing'`, `'published'`, `'rejected'`, `'deleted'` |
| `metadata` | jsonb | | Type-specific data (validated by per-type Zod schemas) |
| `likeCount` | integer | default 0 | Denormalized |
| `commentCount` | integer | default 0 | Denormalized |
| `shareCount` | integer | default 0 | Denormalized |
| `viewCount` | integer | default 0 | Denormalized |
| `rankScore` | real | default 0 | For algorithmic feed sorting |
| `createdAt` | timestamp | default now() | |
| `updatedAt` | timestamp | | |

### `card_comments`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `cardId` | text | FK → cards | Which card |
| `authorId` | integer | FK → users | Who commented |
| `content` | text | not null | Comment text |
| `parentCommentId` | integer | FK → card_comments | For threaded replies (NULL = top-level) |
| `createdAt` | timestamp | default now() | |

### `card_interactions`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `cardId` | text | FK → cards | |
| `userId` | integer | FK → users | |
| `type` | text | not null | `'like'`, `'bookmark'`, `'rsvp'`, `'vote'` |
| `metadata` | jsonb | | Type-specific (e.g., poll option for votes) |
| `createdAt` | timestamp | default now() | |

Unique constraint on `(cardId, userId, type)`.

### `user_notifications`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `userId` | integer | FK → users | Recipient |
| `type` | text | not null | Notification type (10 types) |
| `title` | text | not null | Short title |
| `body` | text | | Detail text |
| `relatedId` | text | | ID of related entity (card, conversation, etc.) |
| `relatedType` | text | | Type of related entity |
| `actorId` | integer | FK → users | Who triggered it |
| `isRead` | boolean | default false | Read state |
| `createdAt` | timestamp | default now() | |

## Domain: Messaging

### `conversations`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | |
| `type` | text | not null | `'dm'` or `'group'` |
| `name` | text | | Group name (NULL for DMs) |
| `createdBy` | integer | FK → users | |
| `lastMessageAt` | timestamp | | Denormalized for sort |
| `lastMessagePreview` | text | | Denormalized for list display |
| `messageCount` | integer | default 0 | Denormalized |
| `createdAt` | timestamp | default now() | |

### `conversation_participants`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `conversationId` | text | FK → conversations | |
| `userId` | integer | FK → users | |
| `role` | text | default 'member' | `'owner'`, `'admin'`, `'member'` |
| `lastReadAt` | timestamp | | For unread calculation |
| `joinedAt` | timestamp | default now() | |

### `messages`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | |
| `conversationId` | text | FK → conversations | |
| `senderId` | integer | FK → users | |
| `content` | text | | Message text |
| `type` | text | default 'text' | `'text'`, `'image'`, `'file'`, `'system'` |
| `mediaUrl` | text | | Attachment URL |
| `parentMessageId` | text | FK → messages | Thread parent |
| `replyCount` | integer | default 0 | Denormalized thread count |
| `reactions` | jsonb | default {} | `{ "👍": [1, 2], "❤️": [3] }` |
| `createdAt` | timestamp | default now() | |

## Domain: LMS

### `enrollments`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | |
| `courseId` | text | FK → topics | Course topic |
| `userId` | integer | FK → users | |
| `status` | text | default 'active' | `'active'`, `'completed'`, `'suspended'`, `'expired'` |
| `progress` | real | default 0 | 0.0 to 100.0 percentage |
| `completedAt` | timestamp | | When course was finished |
| `createdAt` | timestamp | default now() | Enrollment date |

Unique constraint on `(courseId, userId)`.

### `lesson_progress`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `enrollmentId` | text | FK → enrollments | |
| `lessonId` | text | FK → cards | Lesson card |
| `userId` | integer | FK → users | |
| `status` | text | default 'not_started' | `'not_started'`, `'in_progress'`, `'completed'` |
| `timeSpent` | integer | default 0 | Seconds spent on lesson |
| `completedVia` | text | | `'view'`, `'quiz_pass'`, `'manual'` |
| `completedAt` | timestamp | | |
| `updatedAt` | timestamp | | |

### `quizzes`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | |
| `lessonId` | text | FK → cards | Linked lesson |
| `title` | text | not null | |
| `description` | text | | |
| `passingScore` | integer | default 70 | Minimum % to pass |
| `maxAttempts` | integer | default 3 | 0 = unlimited |
| `timeLimitMinutes` | integer | | NULL = no time limit |
| `createdAt` | timestamp | default now() | |

### `quiz_questions`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | |
| `quizId` | text | FK → quizzes | |
| `type` | text | not null | `'multiple_choice'`, `'true_false'`, `'short_answer'` |
| `question` | text | not null | Question text |
| `options` | jsonb | | Answer options (for MC/TF) |
| `correctAnswer` | text | not null | Correct answer |
| `points` | integer | default 1 | Point value |
| `orderIndex` | integer | not null | Display order |

### `quiz_attempts`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | |
| `quizId` | text | FK → quizzes | |
| `userId` | integer | FK → users | |
| `answers` | jsonb | not null | User's submitted answers |
| `score` | real | not null | Percentage score |
| `passed` | boolean | not null | Whether score >= passingScore |
| `startedAt` | timestamp | not null | |
| `completedAt` | timestamp | not null | |

### `certificates`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | |
| `enrollmentId` | text | FK → enrollments | |
| `userId` | integer | FK → users | |
| `courseId` | text | FK → topics | |
| `certificateNumber` | text | unique | `CERT-YYYY-XXXX` format |
| `issuedAt` | timestamp | default now() | |

## Domain: Billing

### `subscription_plans`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `name` | text | not null | Plan name |
| `description` | text | | Plan description |
| `priceMonthly` | integer | not null | Monthly price in cents |
| `priceAnnual` | integer | not null | Annual price in cents |
| `features` | text[] | | Feature list for display |
| `limits` | jsonb | | `{ maxStorage, aiRequests, etc. }` |
| `stripeProductId` | text | | Synced Stripe product |
| `stripePriceIdMonthly` | text | | Synced Stripe monthly price |
| `stripePriceIdAnnual` | text | | Synced Stripe annual price |
| `appleProductIdMonthly` | text | | Apple IAP product ID (monthly) |
| `appleProductIdAnnual` | text | | Apple IAP product ID (annual) |
| `sortOrder` | integer | default 0 | Display order |
| `isActive` | boolean | default true | Soft-delete |
| `isFeatured` | boolean | default false | Highlighted plan |
| `createdAt` | timestamp | default now() | |

### `user_subscriptions`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `userId` | integer | FK → users, unique | One active sub per user |
| `planId` | integer | FK → subscription_plans | |
| `source` | text | not null | `'stripe'` or `'apple'` |
| `status` | text | not null | `'active'`, `'past_due'`, `'cancelled'`, `'expired'` |
| `billingInterval` | text | | `'monthly'` or `'annual'` |
| `stripeSubscriptionId` | text | | Stripe subscription ID |
| `stripeCustomerId` | text | | Stripe customer ID |
| `appleOriginalTransactionId` | text | | Apple IAP original transaction |
| `googleOrderId` | text | | Google Play order ID |
| `currentPeriodStart` | timestamp | | |
| `currentPeriodEnd` | timestamp | | |
| `cancelledAt` | timestamp | | Cleared on renewed/recovered transitions |
| `inBillingRetry` | boolean | default false | True during Apple/Google billing retry/grace; UI surfaces banner; `status` stays `'active'` so paid features remain accessible |
| `createdAt` | timestamp | default now() | |

### `iap_webhook_events`

Audit log + idempotency table for Apple App Store and Google Play webhook deliveries. Migration: `lib/db/migrations/004_add_iap_webhook_events.sql`.

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `platform` | text | not null | `'apple'` or `'google'` |
| `eventId` | text | not null | Apple `notificationUUID` / Google Pub/Sub `messageId` |
| `notificationType` | text | | e.g. `DID_RENEW`, `SUBSCRIPTION_IN_GRACE_PERIOD` |
| `notificationSubtype` | text | | e.g. `GRACE_PERIOD`, `BILLING_RETRY`, `AUTO_RENEW_DISABLED` |
| `userId` | integer | FK → users | Resolved subscriber (nullable until matched) |
| `subscriptionId` | text | | Apple `originalTransactionId` / Google `purchaseToken` |
| `appliedStatus` | text | | Subscription status applied as a result of this event |
| `errorMessage` | text | | Set when processing failed (visible in admin health) |
| `rawPayload` | jsonb | | Verified payload for debugging |
| `receivedAt` | timestamp | default now() | |
| — | unique | `(platform, event_id)` | Idempotency; reserved row is **deleted** before returning HTTP 503 so provider redeliveries aren't silently dropped |

### `pending_checkouts`

Pre-account row created when an unauthenticated web visitor starts the embedded Stripe Elements checkout (`POST /billing/checkout-intent`). Drained by `provisionUserFromPendingCheckout` (called from `/billing/checkout-confirm` and the `customer.subscription.updated` / `invoice.payment_succeeded` webhook backstops) which creates the actual `users` row idempotently. Race-safe via `users.email` UNIQUE + 23505 retry.

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `email` | text | not null | Visitor email (will become `users.email`) |
| `firstName` / `lastName` | text | | Captured on the checkout form |
| `stripeCustomerId` | text | | Created up-front so the Stripe Elements flow has a customer to attach |
| `stripeSubscriptionId` | text | | Created with `payment_behavior: default_incomplete` |
| `confirmToken` | text | | Server-signed token returned to the browser; replayed on `/billing/checkout-confirm` |
| `acceptedCocVersion` | text | nullable | CoC version string the visitor accepted on the form. Validated against `legal_document_versions` BEFORE Stripe customer creation. Persisted into `legal_document_acceptances` on provisioning. Migration: `ensurePendingCheckoutAcceptanceColumns()` safety net (`ADD COLUMN IF NOT EXISTS`). |
| `acceptedTermsVersion` | text | nullable | Terms version (same flow as `acceptedCocVersion`) |
| `acceptedPrivacyVersion` | text | nullable | Privacy version (same flow as `acceptedCocVersion`) |
| `createdAt` | timestamp | default now() | |

### `user_entitlements`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `userId` | integer | FK → users, unique | One entitlement record per user |
| `planLevel` | text | not null | Plan tier name (or 'free') |
| `features` | jsonb | not null | Resolved feature flags |
| `limits` | jsonb | not null | Resolved limits |
| `source` | text | not null | `'stripe'`, `'apple'`, `'inbound'`, `'free'` |
| `expiresAt` | timestamp | | When access expires (NULL = no expiry) |
| `updatedAt` | timestamp | default now() | Last sync |

### `product_purchases`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `userId` | integer | FK → users, not null | Buyer |
| `cardId` | text | not null | Product card ID |
| `stripeSessionId` | text | | Stripe Checkout session ID |
| `stripePaymentIntentId` | text | | Stripe payment intent ID |
| `amount` | integer | not null | Price in cents at time of purchase |
| `status` | text | not null, default 'pending' | `'pending'`, `'completed'`, `'expired'` |
| `createdAt` | timestamp | default now() | |

## Domain: Roles

### `member_roles`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `name` | text | not null | Display name |
| `slug` | text | unique | URL-safe identifier |
| `type` | text | not null | `'capability'`, `'product'`, `'label'`, `'admin'` |
| `capabilities` | text[] | | Array of capability strings |
| `color` | text | | Badge color |
| `isDefault` | boolean | default false | Auto-assign to new users |
| `autoAssignOnPurchase` | boolean | default false | |
| `purchaseProductIds` | text[] | | Product IDs that trigger auto-assign |
| `isActive` | boolean | default true | Soft-delete |
| `createdAt` | timestamp | default now() | |

### `user_role_assignments`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `userId` | integer | FK → users | |
| `roleId` | integer | FK → member_roles | |
| `assignedBy` | text | not null | `'manual'`, `'purchase'`, `'achievement'`, `'api'` |
| `assignedByUserId` | integer | FK → users | Who assigned (NULL for system) |
| `expiresAt` | timestamp | | Optional expiration |
| `isActive` | boolean | default true | |
| `createdAt` | timestamp | default now() | |

Unique constraint on `(userId, roleId)` where `isActive = true`.

### `role_audit_log`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `roleId` | integer | FK → member_roles | |
| `userId` | integer | FK → users | Affected user |
| `action` | text | not null | `'assigned'`, `'unassigned'`, `'expired'`, `'role_created'`, `'role_updated'`, `'role_deleted'` |
| `performedBy` | integer | FK → users | Who performed the action |
| `metadata` | jsonb | | Additional context |
| `createdAt` | timestamp | default now() | |

## Domain: Referral

### `referral_codes`

See REFERRAL_PROGRAM.md for full schema.

### `referral_clicks`

See REFERRAL_PROGRAM.md for full schema.

### `referral_ledger`

See REFERRAL_PROGRAM.md for full schema.

### `referral_settings`

See REFERRAL_PROGRAM.md for full schema.

## Domain: Push Notifications

### `device_push_tokens`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `userId` | integer | FK → users, not null | Token owner |
| `token` | text | not null | FCM or APNs device token |
| `platform` | text | not null | `'ios'`, `'android'`, or `'web'` |
| `isActive` | boolean | not null, default true | Deactivated on logout or invalid token |
| `createdAt` | timestamp | default now() | |
| `updatedAt` | timestamp | default now() | |

## Domain: Streaming

### `stream_sessions`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `cardId` | text | FK → cards | The live_stream card |
| `startedBy` | integer | FK → users | Who went live |
| `viewerCount` | integer | default 0 | Current viewers |
| `peakViewers` | integer | default 0 | Maximum concurrent viewers |
| `recordingUrl` | text | | URL of the recording (set via webhook) |
| `breakoutCount` | integer | default 0 | Number of breakout sessions held |
| `startedAt` | timestamp | default now() | |
| `endedAt` | timestamp | | When the stream ended |

### `breakout_sessions`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `streamSessionId` | integer | FK → stream_sessions, not null | Parent stream |
| `groupCount` | integer | not null | Number of breakout groups |
| `assignments` | jsonb | default {} | `{ groups: { "1": ["peerId1", ...] }, userGroupMap: { "peerId1": 1 } }` |
| `startedAt` | timestamp | default now() | |
| `endedAt` | timestamp | | When breakout ended |

## Domain: AI Agents

### `ai_agent_templates`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | |
| `name` | text | not null | Template name |
| `description` | text | | What this agent does |
| `capabilities` | text[] | | `['content_summary', 'moderation', ...]` |
| `defaultSystemPrompt` | text | | Default system prompt |
| `isSystem` | boolean | default false | Cannot be deleted if true |
| `isActive` | boolean | default true | |
| `createdAt` | timestamp | default now() | |

### `ai_agents`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | |
| `templateId` | text | FK → ai_agent_templates | |
| `name` | text | not null | Instance name |
| `systemPrompt` | text | | Custom prompt override |
| `config` | jsonb | | Instance-specific config |
| `watchedTopicIds` | text[] | | Topics this agent monitors |
| `status` | text | default 'active' | `'active'`, `'paused'`, `'error'`, `'disabled'` |
| `maxCardsPerDay` | integer | default 10 | Rate limit |
| `cardsCreatedToday` | integer | default 0 | Daily counter |
| `botUserId` | integer | FK → users | The "user" that posts for this agent |
| `createdAt` | timestamp | default now() | |

### `ai_agent_activity_log`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `agentId` | text | FK → ai_agents | |
| `action` | text | not null | `'create_card'`, `'moderate'`, etc. |
| `input` | text | | Summary of input |
| `output` | text | | Summary of output |
| `tokensUsed` | integer | | API token consumption |
| `durationMs` | integer | | Processing time |
| `success` | boolean | default true | |
| `createdAt` | timestamp | default now() | |

## Domain: Integrations

### `webhook_subscriptions`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | text | PK (nanoid) | |
| `url` | text | not null | Endpoint URL |
| `events` | text[] | not null | Subscribed event types |
| `signingSecret` | text | not null | HMAC SHA-256 secret |
| `isActive` | boolean | default true | |
| `failureCount` | integer | default 0 | Consecutive failures |
| `maxFailures` | integer | default 10 | Circuit breaker threshold |
| `lastDeliveryAt` | timestamp | | |
| `lastDeliveryStatus` | integer | | HTTP status code |
| `createdAt` | timestamp | default now() | |

### `webhook_delivery_log`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `subscriptionId` | text | FK → webhook_subscriptions | |
| `event` | text | not null | Event type |
| `payload` | jsonb | not null | Sent payload |
| `responseStatus` | integer | | HTTP response status |
| `responseBody` | text | | Response body (truncated) |
| `durationMs` | integer | | Request duration |
| `attempt` | integer | default 1 | Retry attempt number |
| `success` | boolean | | |
| `createdAt` | timestamp | default now() | |

### `inbound_api_keys`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `label` | text | not null | Human-readable label |
| `keyHash` | text | not null | SHA-256 hash of the API key |
| `keyPrefix` | text | not null | First 8 chars for identification |
| `lastUsedAt` | timestamp | | |
| `expiresAt` | timestamp | | Optional expiration |
| `revokedAt` | timestamp | | NULL = active |
| `createdAt` | timestamp | default now() | |

### `inbound_events`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `apiKeyId` | integer | FK → inbound_api_keys | Which key was used |
| `eventType` | text | not null | Event type |
| `externalId` | text | | For idempotency |
| `payload` | jsonb | not null | Raw event payload |
| `status` | text | default 'pending' | `'pending'`, `'processed'`, `'failed'`, `'skipped'` |
| `errorMessage` | text | | Error details if failed |
| `processedAt` | timestamp | | |
| `createdAt` | timestamp | default now() | |

Unique constraint on `externalId` where `externalId IS NOT NULL`.

## Domain: App Settings

### `app_settings`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | Single row (id=1) |
| `appName` | text | default 'Communitas' | Community name |
| `primaryColor` | text | | Brand primary color |
| `gradientStart` | text | | Header gradient start |
| `gradientEnd` | text | | Header gradient end |
| `logoUrl` | text | | Community logo |
| `fontFamily` | text | | Custom font |
| `hmsAccessKey` | text | | 100ms access key |
| `hmsSecret` | text | | 100ms secret |
| `hmsRoomId` | text | | Single persistent room ID |
| `hmsTemplateId` | text | | Room template ID |
| `enabledSections` | jsonb | | Feature toggles (feed, messaging, lms, streaming, referral, agents) |
| `updatedAt` | timestamp | | |

## Email Verification

### `email_verifications`

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | serial | PK | |
| `userId` | integer | FK → users | |
| `token` | text | unique | Verification/invite token (nanoid) |
| `type` | text | not null | `'invite'`, `'verification'` |
| `expiresAt` | timestamp | not null | Token expiration |
| `usedAt` | timestamp | | When token was consumed |
| `createdAt` | timestamp | default now() | |

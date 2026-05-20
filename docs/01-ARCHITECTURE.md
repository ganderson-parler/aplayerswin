# Architecture — Communitas AI (Single App)

## System Overview

Communitas AI is a single-community management platform. One community, one brand, two user tiers (Admin + Member). All community features — feed, messaging, courses, streaming, referrals — run under a single deployment.

## Stack

- **Frontend**: React + Vite (TypeScript), port 5000
- **Backend**: Express.js (TypeScript), port 3000
- **Database**: PostgreSQL (Drizzle ORM, node-postgres adapter). IAP renewal events persist in `iap_webhook_events` (unique `(platform, event_id)` for idempotent processing); `user_subscriptions.inBillingRetry` flag preserves entitlement during App Store / Play Store grace periods.
- **Cache**: Redis/Upstash (optional, no-op fallback)
- **Real-Time**: WebSocket (ws library, attached to HTTP server)
- **Build**: Replit artifact-managed — backend artifact on port 3000, frontend artifact on port 5000. Do NOT use `concurrently` or manual Start Backend/Start Frontend workflows in Replit (see Replit Setup section in `00-INITIAL_PROMPT.md`)
- **UI Library**: shadcn/ui (Radix primitives + Tailwind CSS)

## 2-Tier Auth Model

| Role | Scope | Purpose |
|------|-------|---------|
| `admin` | App-wide | Community owner — manages members, content, billing, courses, streaming, integrations, settings |
| `member` | App-wide | Community participant — posts, comments, messages, enrolls in courses, streams, earns referral discounts |

JWT tokens include `userId`, `email`, `role`. Optional TOTP 2FA via `otplib`.

There is NO multi-tenancy. No `tenantId` columns. No subdomain routing. No white-label branding resolution. The app serves a single community with its own fixed branding.

## Data Model

### Core Tables

| Table | Key | Purpose |
|-------|-----|---------|
| `users` | serial PK | All users (admin + members). Includes `signupStatus` (`'active' \| 'pending_payment' \| 'inactive'`) — set to `'pending_payment'` on self-registration and flipped to `'active'` on first successful payment / IAP receipt / admin comp-grant. Drives the hard subscription gate. |
| `user_profiles` | FK→users | Bio, avatar, location, website, notification preferences (JSONB) |
| `app_settings` | serial PK | Single-row global config (branding, feature toggles, HMS credentials, etc.) |
| `topics` | text PK (nanoid) | Content containers (general, course, group, channel) |
| `topic_memberships` | serial PK | User-topic associations with roles |
| `cards` | text PK (nanoid) | Unified content (post, lesson, event, product, live_stream, poll, recording, course) |
| `card_comments` | serial PK | Threaded comments on cards |
| `card_interactions` | serial PK | Likes, bookmarks, RSVPs, votes |
| `user_notifications` | serial PK | In-app notifications (10 types) |

### Unified Feed Model

All content types share the `cards` table. Type-specific data lives in the `metadata` JSONB column, validated by per-type Zod schemas:

- `postMetadataSchema` — Announcements, link previews
- `lessonMetadataSchema` — Course ordering, video URL, completion criteria
- `eventMetadataSchema` — Date/time, location, RSVP
- `productMetadataSchema` — Price, inventory, Stripe price ID
- `liveStreamMetadataSchema` — HMS room ID, stream status, viewer count
- `recordingMetadataSchema` — Duration, thumbnail, origin stream reference
- `pollMetadataSchema` — Options, votes, end date
- `courseMetadataSchema` — Stored in topic metadata for course-type topics

### Content State Machine

Cards follow a status lifecycle enforced by `server/shared/state-machine.ts`:

```
draft → processing → published → draft (unpublish)
  ↓         ↓           ↓
deleted   rejected    deleted
            ↓
          draft (re-edit)
```

Only `published` cards appear in the public feed. Authors can see their own drafts and rejected items.

### Member Role System

Custom roles for capability-based access control within the community.

| Table | Key | Purpose |
|-------|-----|---------|
| `member_roles` | serial PK | Role definitions (name, slug, capabilities, auto-assign rules) |
| `user_role_assignments` | serial PK | Role assignments linking users to roles |
| `role_audit_log` | serial PK | Immutable audit log for all role-related actions |

**Role types**: `label` (display-only badge), `product` (auto-assigned on purchase), `admin` (elevated access), `capability` (feature-level permissions like `go_live`, `create_events`, `moderate`)

**Capabilities**: String array on `member_roles` (e.g., `['go_live', 'create_events', 'moderate']`). Combined across all user roles via `getUserCapabilities()`.

### Messaging

| Table | Key | Purpose |
|-------|-----|---------|
| `conversations` | text PK (nanoid) | DM or group conversation container |
| `conversation_participants` | serial PK | User membership + read state per conversation |
| `messages` | text PK (nanoid) | Individual messages with thread support + reactions (JSONB) |

**DM deduplication**: Before creating a DM, check if a conversation with the same two participants already exists.

**Denormalized fields** on `conversations`: `lastMessageAt`, `lastMessagePreview`, `messageCount`.

**Reactions**: Stored as JSONB on the message: `{ "👍": [1, 2], "❤️": [3] }`. Toggle behavior.

**Threads**: `parentMessageId` on messages enables threaded replies. Parent message tracks `replyCount`.

### LMS (Learning Management System)

Courses are Topics with `type = 'course'`; lessons are Cards with `type = 'lesson'`. No separate courses/lessons tables.

| Table | Key | Purpose |
|-------|-----|---------|
| `enrollments` | text PK (nanoid) | User enrollment in a course topic |
| `lesson_progress` | serial PK | Per-user per-lesson completion state |
| `quizzes` | text PK (nanoid) | Quiz definitions linked to lesson cards |
| `quiz_questions` | text PK (nanoid) | Individual questions (multiple choice, true/false, short answer) |
| `quiz_attempts` | text PK (nanoid) | Immutable records of each quiz attempt |
| `certificates` | text PK (nanoid) | Completion certificates issued on course finish |

**Release modes**: `all_at_once` | `lesson_by_completion` | `time_drip`

**Lesson progress lifecycle**: `not_started` → `in_progress` → `completed`

**Enrollment lifecycle**: `active` → `completed` | `suspended` | `expired`

### Billing & Entitlements

| Table | Key | Purpose |
|-------|-----|---------|
| `subscription_plans` | serial PK | Plan definitions (name, pricing monthly/annual, features, limits) |
| `user_subscriptions` | serial PK | Active subscription per user (Stripe or Apple IAP source) |
| `user_entitlements` | serial PK | Unified access rights derived from any payment source |

**Entitlement model**: Regardless of whether a user paid via Stripe or Apple IAP, their access level is stored in `user_entitlements`. This is the single source of truth for "what can this user access?" The billing source (Stripe subscription ID or Apple original_transaction_id) is tracked on `user_subscriptions` for reconciliation.

### Streaming (100ms HMS)

| Table | Key | Purpose |
|-------|-----|---------|
| `stream_sessions` | serial PK | Per-session usage records (start/end, peak viewers, recording URL, breakout count) |
| `breakout_sessions` | serial PK | Breakout room sessions (group count, peer assignments, duration) |

Only ONE persistent room is used. The `hmsRoomId` is stored in `app_settings`. No room CRUD needed. Admin configures the room once, then members go live in it.

### Referral Program

| Table | Key | Purpose |
|-------|-----|---------|
| `referral_codes` | serial PK | Per-user unique invite code (auto-generated on signup) |
| `referral_clicks` | serial PK | Click tracking (IP hash, user agent, referrer) |
| `referral_ledger` | serial PK | Discount credits earned per referral conversion |
| `referral_settings` | serial PK | Single-row config (discount %, max cap, active referral window) |

### AI Agents

| Table | Key | Purpose |
|-------|-----|---------|
| `ai_agent_templates` | text PK (nanoid) | Agent archetypes (capabilities, prompts) |
| `ai_agents` | text PK (nanoid) | Active agent instances with custom prompts, watched topics, rate limits |
| `ai_agent_activity_log` | serial PK | Audit trail for all agent actions |

### Integrations

| Table | Key | Purpose |
|-------|-----|---------|
| `webhook_subscriptions` | text PK (nanoid) | Outbound webhook endpoints with HMAC signing secrets |
| `webhook_delivery_log` | serial PK | Delivery attempt tracking |
| `inbound_api_keys` | serial PK | API keys for external systems to push events |
| `inbound_events` | serial PK | Event log with idempotency |

### Notifications & Push

| Table | Key | Purpose |
|-------|-----|---------|
| `user_notifications` | serial PK | In-app notifications with type, content, read state |
| `device_push_tokens` | serial PK | FCM/APNs device tokens for push notification delivery |

## Server Module Structure

```
server/modules/
  admin/       Admin portal (members, settings, analytics, plan management)
  ai/          AI content generation (Anthropic)
  agents/      AI agent system: templates, instances, feed integration, activity log
  auth/        Login, register, JWT, TOTP 2FA
  billing/     Stripe subscriptions + Apple IAP + entitlement layer
  email/       SendGrid transactional email + admin monitoring
  feed/        Unified feed, cards, topics, comments, interactions, content gating
  integrations/ Webhook dispatcher + inbound API
  lms/         Courses, lessons, quizzes, certificates, progress tracking
  messaging/   DMs, group chats, threads, reactions
  notifications/ 10 notification types, queue processor, preferences
  referral/    Invite codes, click tracking, discount ledger
  roles/       Member role definitions, assignments, audit log
  streaming/   100ms HMS single-room streaming, session tracking, recording webhook
  users/       Member profiles, invites
```

Each module has: `*.routes.ts` (Express router), `*.service.ts` (business logic).

## Real-Time (WebSocket)

**File**: `server/ws.ts`

WebSocket server attached to the HTTP server on the `/ws` path. Authenticated via JWT token in the query string.

**Connection flow:**
1. Client connects: `ws://host/ws?token=<jwt>`
2. Server verifies JWT and registers the connection
3. Client sends `subscribe` messages to join conversation channels
4. Server broadcasts `new_message`, `reaction_update`, `typing`, `notification` events

**Architecture:**
- `userConnections`: Map<userId, Set<WebSocket>> — tracks all connections per user
- `conversationSubscribers`: Map<conversationId, Set<userId>> — tracks who is listening to each conversation
- `connectionMeta`: Map<WebSocket, { userId, subscribedConversations }> — reverse lookup for cleanup

**Shared WebSocket Context** (frontend): Single `WebSocketContext.tsx` provides one WS connection app-wide. Components register handlers via `addHandler(type, callback)` which returns a cleanup function for `useEffect`.

## Shared Infrastructure

```
server/shared/
  utils.ts             nanoid, slugify, ok() response helper
  pagination.ts        Cursor encode/decode, buildPaginatedResponse, parsePaginationParams
  state-machine.ts     Content status transitions, valid transition map
  cache.ts             Generation-based cache invalidation, cachedFetch, scopes/TTLs
  content-gate.ts      Visibility checking, card redaction for gated content
  subscription-gate.ts requireActiveSubscription middleware (30s TTL cache); markUserSignupActive() one-way flip
  job-queue.ts         In-memory async job queue (moderation, notification, media)
```

### Background Jobs

```
artifacts/api-server/src/jobs/
  pending-payment-sweep.ts  Daily hard-delete of unpaid pending_payment accounts older than 7 days
                            (start/stop wired from main() and gracefulShutdown)
```

## Frontend Architecture

```
client/src/
  App.tsx              Main router — 2 route sections (admin, app)
  contexts/
    AuthContext.tsx     JWT auth state, login/logout, role check
    WebSocketContext.tsx Shared single WS connection
  components/
    app/               App-tier components (AppShell, NotificationDropdown, etc.)
    admin/             Admin-tier components (AdminShell, etc.)
    unified/           Shared components (ContentCard, GatedCardOverlay, RoleBadges)
    ui/                shadcn/ui primitives
  pages/
    app/               Member pages (Feed, Messages, Courses, Profile, Settings, etc.)
    admin/             Admin pages (Dashboard, Members, Content, Courses, Billing, Streaming, Agents, Integrations, Settings, etc.)
  lib/
    api.ts             apiRequest helper (prepends /api, unwraps {data})
    utils.ts           Shared utilities
```

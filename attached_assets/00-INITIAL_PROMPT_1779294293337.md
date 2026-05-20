# Initial Prompt — Communitas AI

Paste this as your first message when starting the new project.

---

## The Prompt

I'm building **Communitas AI** — a single-community management platform. This is NOT a multi-tenant SaaS. It's one community, one brand, two user roles (Admin + Member). Think of it as a private community app with a feed, messaging, courses, live streaming, billing, referrals, AI agents, and integrations — all managed from a single admin portal.

I have a complete set of build instruction documents in the `docs/` folder. **Read all of them before writing any code.** They are the source of truth for everything — architecture, business rules, API contracts, data model, integrations, UI patterns, and engineering conventions.

### Documents (read in this order)

1. **`01-ARCHITECTURE.md`** — System overview, stack, 2-tier auth, data model summary, module structure, WebSocket architecture, frontend structure
2. **`02-BUSINESS_RULES.md`** — Role system, content visibility/gating, state machine, referral program, billing/entitlement rules, AI agents, LMS, streaming, inbound API, webhook dispatcher
3. **`03-BUILDING_LAWS.md`** — 14 engineering laws that MUST be followed (entitlements as source of truth, cursor pagination, Zod validation, cache generations, job queue, apiRequest conventions, JWT payload, shared WS context, etc.)
4. **`04-CONTEXT.md`** — Complete API endpoint reference for every module with method, path, auth requirements, and descriptions
5. **`05-FEATURES.md`** — Feature list organized into 6 build phases with priorities, plus all 10 notification types
6. **`06-SCALABILITY.md`** — Cursor pagination, state machine, generation-based cache, async job queue, denormalized counters, entitlement caching, WebSocket connection management
7. **`07-UI_DESIGN_RATIONALE.md`** — 6 design laws, two-shell layout, component library (shadcn/ui), color system, responsive strategy, loading states, page layout patterns
8. **`08-INTEGRATION_PLAYBOOK.md`** — Detailed setup and flow for every integration: Stripe (direct subscriptions), Apple IAP (receipt validation + server notifications), 100ms HMS (single room streaming), SendGrid (email + monitoring), Anthropic (AI agents), webhook dispatcher (outbound, for GHL), inbound API
9. **`09-REFERRAL_PROGRAM.md`** — Complete referral system spec: every member gets an invite code, discount ledger (not cash payouts), admin settings, integration with billing, full data model
10. **`10-DATA_MODEL.md`** — Complete database schema for all ~30 tables across 9 domains with column definitions, types, constraints, and relationships

### Tech Stack

- **Frontend**: React + Vite + TypeScript + Tailwind CSS + shadcn/ui
- **Backend**: Express.js + TypeScript
- **Database**: PostgreSQL + Drizzle ORM
- **Cache**: Redis/Upstash (optional, graceful no-op fallback)
- **Real-Time**: WebSocket (ws library)
- **Build**: artifact-managed in Replit — backend on port 3000, frontend on port 5000 (see Replit Setup section below)

### ⚠️ Replit Setup — Read Before Writing Any Workflow Config

This project uses Replit's **artifact-based routing**. The backend and frontend run as separate registered artifacts, each with its own auto-managed workflow. This is fundamentally different from a `concurrently` dev setup and requires specific configuration.

**NEVER add these workflows to `.replit`:**
- `Start Backend` (any shell-exec that starts the Express server)
- `Start Frontend` (any shell-exec that starts Vite)
- Any `concurrently`-based combined workflow

Adding any of these **will conflict with Replit's artifact port assignments** and cause the preview pane to hang on "Your app is starting…" while the app itself responds fine. This is a silent failure that is extremely difficult to diagnose — it caused a multi-day outage on this project and required Replit support intervention to fix.

**Correct `.replit` workflow section** — keep all tasks commented out:

```toml
[workflows]
runButton = "Project"

[[workflows.workflow]]
name = "Project"
mode = "parallel"
author = "agent"

# [[workflows.workflow.tasks]]
# task = "workflow.run"
# args = "Start Backend"    ← never uncomment or re-add this
```

**Correct `.replit` ports section** — exactly these two entries, nothing else:

```toml
[[ports]]
localPort = 3000
externalPort = 3000

[[ports]]
localPort = 5000
externalPort = 80
```

Do not add any additional `localPort → externalPort = 80` entries. Replit's artifact system assigns its own dynamic ports internally — adding extra entries creates conflicts.

### Required Environment Variables

```
# Billing
STRIPE_SECRET_KEY=
STRIPE_PUBLISHABLE_KEY=
STRIPE_WEBHOOK_SECRET=

# Apple IAP (Phase 4)
APPLE_SHARED_SECRET=
APPLE_BUNDLE_ID=
APPLE_KEY_ID=
APPLE_ISSUER_ID=

# Streaming
HMS_ACCESS_KEY=
HMS_SECRET=

# Email
SENDGRID_API_KEY=
EMAIL_FROM=

# AI
ANTHROPIC_API_KEY=

# Infrastructure
REDIS_URL=
APP_URL=
```

### Build Order

Follow this order. Each phase builds on the previous one. Do NOT skip ahead.

**Phase 1 — Foundation + Core Community**
1. Set up the project: Express server, Vite client, PostgreSQL with Drizzle, shared schema folder
2. Auth system: register, login, JWT, TOTP 2FA, password change
3. Users + profiles table
4. App settings (single-row config table)
5. Two shells: `AppShell` (members at `/app/*`) and `AdminShell` (admin at `/admin/*`)
6. Unified feed: topics, cards (post/event/poll types), content state machine
7. Comments with @mention detection, likes with denormalized counters
8. Member role system: definitions, assignments, capabilities, audit log
9. Content gating: visibility levels, server enforcement in content-gate.ts, GatedCardOverlay frontend
10. Admin member management page

**Phase 2 — Communication**
1. Messaging: conversations, participants, messages with threads and reactions
2. WebSocket server: auth, connection management, conversation subscriptions
3. WebSocket client: shared `WebSocketContext.tsx` with single connection
4. Real-time message delivery, typing indicators
5. Notification system: 10 types, queue processor, WS push, bell dropdown, preferences

**Phase 3 — Learning**
1. Course builder: courses as topics (type='course'), lessons as cards (type='lesson')
2. Enrollments, progress tracking, 3 release modes
3. Quizzes: auto-graded, timed, multiple question types
4. Certificates: auto-issued on 100% completion
5. Course catalog for members, admin course management pages

**Phase 4 — Monetization**
1. Subscription plans: admin CRUD, Stripe product/price sync
2. Stripe billing: checkout sessions, webhooks, subscription lifecycle
3. Apple IAP: receipt validation, server-to-server notifications
4. Entitlement layer: unified access from any payment source
5. Referral program: invite codes, click tracking, discount ledger, admin settings

**Phase 5 — Streaming & Media**
1. 100ms HMS: single room, go live/stop, token generation
2. Session tracking, viewer counts
3. Recording pipeline: HMS webhook, auto-create recording cards
4. Product cards in the feed

**Phase 6 — Intelligence & Integrations**
1. Webhook dispatcher: outbound webhooks with HMAC signing, retry, circuit breaker
2. Transactional email: SendGrid invite/verification emails
3. Email monitoring: admin dashboard for SendGrid activity/stats
4. AI content generation: Anthropic integration
5. AI agents: templates, instances, feed integration, activity logging
6. Inbound API: API key management, event processing

### Critical Conventions (from Building Laws)

- **`apiRequest` on the frontend prepends `/api`** — never include `/api` in the path you pass to it
- **`apiRequest` returns `json.data`** — all endpoints must wrap responses in `{ data: ... }` using the `ok()` helper
- **JWT payload uses `userId`** — access via `req.user!.userId`, never `req.user!.id`
- **All list endpoints use cursor-based pagination** — use `parsePaginationParams` + `buildPaginatedResponse` from `server/shared/pagination.ts`
- **All POST/PATCH bodies validated with Zod** — parse errors return 400 with `.flatten()`
- **Entitlements are the single source of truth for access** — never check Stripe/Apple directly
- **WebSocket uses shared context** — one connection per client via `WebSocketContext.tsx`, components register handlers via `addHandler()`
- **No `tenantId` anywhere** — this is a single-community app, there is no multi-tenancy
- **Background work goes through the job queue** — `server/shared/job-queue.ts` for moderation, notifications, media
- **Cache invalidation uses generation counters** — never SCAN+DELETE

### What NOT to Build

- No multi-tenant infrastructure (no tenantId, no subdomain routing, no tenant resolution)
- No Stripe Connect (no marketplace, no connected accounts)
- No corporate team management (no 46-permission system — use member roles for moderators)
- No CRM connectors (no GHL/HubSpot/Salesforce connector code — use webhook dispatcher for GHL)
- No room management CRUD (single persistent 100ms room only)
- No affiliate system with payouts (simplified referral discount ledger instead)

Start with Phase 1. Read all the docs first, then begin building.

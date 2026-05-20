# Scalability Patterns — Communitas AI (Single App)

## 1. Cursor-Based Pagination

**File**: `server/shared/pagination.ts`

All list endpoints use cursor-based pagination instead of offset-based. This avoids the "skipping items" problem when new records are inserted during pagination and performs consistently regardless of page depth.

**How it works:**
1. Query fetches `limit + 1` rows
2. If `limit + 1` rows are returned, `hasMore = true` and the extra row is trimmed
3. The cursor is a base64url-encoded JSON object: `{ c: "<ISO timestamp>" }`
4. On the next request, the cursor is decoded and used as a `< createdAt` filter

**Functions:**
- `encodeCursor(value)` — Encodes a cursor value
- `decodeCursor(cursor)` — Decodes and validates a cursor string (returns null on invalid)
- `buildPaginatedResponse(rows, limit, getCursorValue)` — Trims, builds nextCursor, returns `PaginatedResponse<T>`
- `parsePaginationParams(query, defaultLimit, maxLimit)` — Extracts and normalizes limit/cursor from query params

### Frontend Infinite Scroll

**File**: `artifacts/communitas/src/pages/app/feed.tsx`

The feed page uses `useInfiniteQuery` from TanStack Query to handle cursor-based pagination on the client side. Each page response includes `nextCursor` and `hasMore`. When the user clicks "Load more", the next page is fetched using the cursor and appended to the existing cards without losing scroll position.

**How it works:**
1. `useInfiniteQuery` manages an array of pages, each containing a `data` array of cards
2. `getNextPageParam` extracts the `nextCursor` from the last page; returns `undefined` when `hasMore` is false
3. `fetchNextPage()` is triggered by the "Load more" button
4. All pages are flattened into a single card array via `pages.flatMap(page => page.data)`
5. Topic filter changes reset the query (new `queryKey`), starting fresh from page 1

## 2. Content State Machine

**File**: `server/shared/state-machine.ts`

Cards follow a strict status lifecycle. Valid transitions are enforced at the service layer before any DB write.

```
draft → processing → published
  ↓         ↓           ↓
deleted   rejected    draft (unpublish)
            ↓           ↓
          draft       deleted
```

**Transition map:**
| From | Allowed targets |
|------|----------------|
| draft | processing, published, deleted |
| processing | published, rejected, deleted |
| published | draft, deleted |
| rejected | draft, deleted |
| deleted | (none — terminal) |

**Functions:**
- `isValidTransition(from, to)` — Boolean check
- `assertValidTransition(from, to)` — Throws descriptive error on invalid
- `getValidTransitions(from)` — Returns array of allowed next statuses

## 3. Generation-Based Cache Invalidation

**File**: `server/shared/cache.ts`

Replaces SCAN-based `invalidatePattern` with generation counters. When a scope is invalidated, a counter is incremented. Cache keys include the generation number, so stale entries are never read.

**Why this is better than SCAN+DELETE:**
- O(1) invalidation (single `INCR`) vs O(n) `SCAN` + `DEL`
- No race conditions between scanning and deleting
- Works correctly in multi-instance deployments (shared Redis counter)
- Stale entries expire naturally via TTL (no manual cleanup)

**How it works:**
1. Each cache scope (e.g., `feed`) has a generation key: `gen:feed`
2. `cachedFetch(scope, suffix, fetcher, ttl)` reads the current generation, builds a key like `feed:g5:initial`, and does a standard cache-aside read
3. `invalidateScope(scope)` increments the generation counter — all existing keys become orphans
4. Orphaned keys are never read again and expire naturally via TTL

**Pre-built scopes:** `feed`, `topics`, `branding`, `userRoles`

## 4. Async Job Queue

**File**: `server/shared/job-queue.ts`

In-memory job queue with a BullMQ-compatible interface. Designed for background processing that doesn't need persistence (yet).

**Features:**
- Named queues with typed payloads
- Priority ordering (lower number = higher priority)
- Retry with exponential backoff
- Deduplication by job ID
- Event callbacks (completed, failed)
- Serial processing per queue

**Pre-configured queues:**
- `moderationQueue` — AI content moderation jobs
- `notificationQueue` — User notification delivery
- `mediaQueue` — Media processing (thumbnails, transcoding)

**Migration to BullMQ:**
When Redis is available and persistence is needed, replace `new JobQueue(name)` with `new Queue(name, { connection })`. The interface shape is compatible.

## 5. Denormalized Counters

**Built into schema** (`shared/schema/feed.ts`)

Cards maintain denormalized `likeCount`, `commentCount`, `shareCount`, `viewCount` columns. These are updated atomically on mutations to avoid expensive `COUNT` queries on reads.

Conversations maintain denormalized `messageCount`, `lastMessageAt`, `lastMessagePreview`.

**Trade-off:** Slight risk of count drift vs. significant read performance gain. A background reconciliation job can be added later if needed.

## 6. Entitlement Caching

User entitlements are checked frequently (content gating, feature access). Cache the resolved entitlement set per user with a short TTL (e.g., 60 seconds). Invalidate on subscription change events.

## 7. Signed URL Media Serving

**File**: `artifacts/api-server/src/lib/objectStorage.ts`

Private media files (avatars, uploads) are stored in Replit Object Storage with paths like `/objects/uploads/<uuid>`. The database stores these raw object paths — never direct URLs. API responses resolve paths to time-limited GCS signed URLs at response time.

**How it works:**
1. Upload flow: frontend requests a presigned upload URL → uploads directly to GCS → verifies with the API → API stores the `objectPath` in the database
2. On read, `resolveMediaUrl(objectPath)` calls `signObjectURL(objectPath)` which generates a 1-hour GCS signed GET URL
3. `buildProfileResponse()` and the `GET /auth/me` handler call `resolveMediaUrl()` before returning profile data
4. Frontend receives a ready-to-use `https://storage.googleapis.com/...` URL with a signature query string

**Key details:**
- `signObjectURL()` uses the Replit Object Storage client's built-in signing
- Signed URLs expire after 1 hour (3600 seconds)
- `resolveMediaUrls(record, fields)` batch-resolves multiple URL fields on an object
- If signing fails, the original path is returned as a fallback (graceful degradation)
- The `GET /storage/objects/*path` endpoint also serves private files directly (JWT-authenticated, streams bytes)
- Public files use `GET /storage/public-objects/*filePath` (no auth, no signing)

## 8. Authenticated Media URL Pattern

**File**: `artifacts/communitas/src/lib/storage-api.ts`

HTML media elements (`<img>`, `<video>`) cannot set `Authorization` headers. For private storage objects, the API accepts a `?token=<JWT>` query parameter as an alternative to the Bearer header.

**How it works:**
1. `requireAuthWithQueryToken` middleware checks Bearer header first, then falls back to `req.query.token`
2. Scoped exclusively to `GET /storage/objects/*` — all other routes remain Bearer-only
3. Frontend utility `getAuthenticatedMediaUrl(url)` appends `?token=` to media source URLs
4. Used by `ContentCard`, `AdaptiveMedia`, and other components rendering user-uploaded media

## 9. Native Stream Optimizations

**Files**: `artifacts/communitas/src/pages/app/stream.tsx`, `artifacts/communitas/src/lib/capacitor.ts`

On Capacitor native builds, additional lifecycle management ensures stable streaming:

- **Keep-awake**: `@capacitor-community/keep-awake` prevents screen sleep during active streams; disabled on cleanup/unmount
- **Video track management**: On background or phone call interruption, video tracks are disabled (`track.enabled = false`) while audio tracks continue — preserves voice without wasting battery on hidden video
- **Dual event coverage**: `document.visibilitychange` fires on iOS telephony interruptions; Capacitor `appStateChange` covers app background/foreground transitions
- **Listener lifecycle**: Cancelled flag prevents race conditions when async listeners resolve after component unmount
- **Safe area padding**: Fullscreen stream container uses `env(safe-area-inset-*)` for iOS notch, Dynamic Island, and home indicator

## 11. Subscription Gate Cache + Pending Sweep

**Files**: `artifacts/api-server/src/shared/subscription-gate.ts`, `artifacts/api-server/src/jobs/pending-payment-sweep.ts`

The hard subscription gate runs on every member-facing request. To keep that hot path off the database:

- **30-second in-memory TTL cache** keyed by `userId`. Stores the resolved `{ allow, signupStatus, subscriptionStatus, complimentaryAccess }` decision. A freshly paid user is therefore visible to the gate within ≤30s; we accept that lag in exchange for not hitting `users` + `user_subscriptions` on every feed scroll. The client mirrors the same 30s `staleTime` via react-query (`SUBSCRIPTION_ACCESS_QUERY_KEY`) so both sides converge together.
- **One-way flip helper** `markUserSignupActive(userId)` is idempotent and called from every successful-payment code path (Stripe webhook, Apple IAP verify, Google IAP verify, native checkout-confirm, admin comp-toggle ON). It immediately invalidates the cache entry for that user.

**Pending-payment sweep** (`SWEEP_DAYS = 7`):
- Runs once a day via `setInterval`, with a 90-second initial delay so the worker isn't competing with cold-start traffic.
- Hard-deletes users where `signup_status='pending_payment'` AND `created_at < now() - 7d` AND no `user_subscriptions` AND no `product_purchases` AND `complimentaryAccess = false`. `user_profiles` and `legal_document_acceptances` cascade first.
- Always logs a structured heartbeat — **including the zero-candidate case** — so operators can confirm cadence from logs alone without instrumenting a metric. The audit log records SHA-256 prefixes of deleted emails (never the raw email).
- Started from `main()` and stopped from the `gracefulShutdown` handler so SIGTERM doesn't leave a dangling timer.

## 12. WebSocket Connection Management

**File**: `server/ws.ts`

- One authenticated WS connection per client (frontend enforces single connection via React context)
- Server maintains maps for O(1) lookup: userId → connections, conversationId → subscribers
- Heartbeat/ping every 30 seconds to detect stale connections
- Cleanup on disconnect: remove from all maps, unsubscribe from all conversations

# Building Laws — Communitas AI (Single App)

## 1. Entitlements Are the Single Source of Truth

User access is determined by `user_entitlements`, never by checking Stripe or Apple directly. When a payment event occurs (Stripe webhook, IAP receipt), sync the entitlement record. All feature gates check entitlements.

## 2. Fail Explicitly, Never Silently

If a feature requires an API key or service that isn't configured, log a clear warning at startup and disable that feature. Never fall back silently to mock data or no-op behavior without logging.

Exception: Redis no-op fallback is acceptable because caching is a performance optimization, not a correctness requirement.

## 3. Schema Changes Go Through Drizzle

All database schema changes are made in `shared/schema/*.ts` and applied via `npm run db:push`. Never write raw SQL migrations. Never change primary key column types.

## 4. One Source of Truth for Business Rules

Status transitions, visibility rules, and access control logic live in `server/shared/` utilities. Service functions call these utilities — they don't re-implement the logic inline.

## 5. Pagination is Cursor-Based

All list endpoints use the shared `parsePaginationParams` + `buildPaginatedResponse` from `server/shared/pagination.ts`. No offset-based pagination. No inline cursor encode/decode.

## 6. Cache Invalidation Uses Generations

Use `cachedFetch` and `invalidateScope` from `server/shared/cache.ts`. Never use `SCAN`-based pattern deletion. Never manually build cache keys outside of `cacheScopes`.

## 7. Background Work Uses the Job Queue

Work that can be deferred (moderation, notifications, media processing) goes through `server/shared/job-queue.ts`. This keeps request handlers fast and provides a clear migration path to BullMQ.

## 8. Zod Validates All Input

Every POST/PATCH endpoint validates `req.body` with a Zod schema before passing data to the service layer. Parse errors return 400 with `.flatten()` details.

## 9. Service Layer Owns Authorization

Route handlers check authentication (`requireAuth`) and role (`requireRole`). The service layer checks ownership (e.g., "is this user the card author?") and throws descriptive errors.

## 10. Types Flow from Schema

`shared/schema/*.ts` defines Drizzle tables + Zod schemas. `shared/types.ts` defines API response shapes. Frontend and backend share these types — no duplicate type definitions.

## 11. Suspense Boundaries Go Inside Shells, Not Outside

When using `React.lazy()` for page-level code splitting, the `<Suspense>` boundary must wrap only the page content (`<Switch>`) **inside** each shell component — never the shell itself.

**Why:** If `<Suspense>` wraps the shell (header + sidebar + content), React unmounts the entire shell while the lazy chunk loads and replaces it with the fallback spinner. This causes a visible full-screen flash on every navigation.

**Correct:**
```tsx
<AppShell>
  <Suspense fallback={<PageLoader />}>
    <Switch>
      <Route path="/app" component={FeedPage} />
    </Switch>
  </Suspense>
</AppShell>
```

This applies to both shells: `AppShell` and `AdminShell`.

## 12. apiRequest Conventions

The frontend `apiRequest` helper:
- **Prepends `/api`** — paths must NOT include the `/api` prefix (use `'/feed'` not `'/api/feed'`)
- **Returns `json.data`** — endpoints MUST wrap responses in `{ data: ... }` via the `ok()` helper
- Paginated endpoints return `{ data: [...], nextCursor, hasMore }` so client sees that after unwrap

## 13. JWT Payload Uses `userId`

The JWT payload field is `userId`, not `id`. Always access it as `req.user!.userId` in route handlers.

## 14. WebSocket Uses Shared Context

The frontend uses a single `WebSocketContext.tsx` that provides one WS connection app-wide. Components register handlers via `useWS()` hook's `addHandler(type, callback)` which returns a cleanup function for `useEffect`. Never create separate WebSocket connections per component.

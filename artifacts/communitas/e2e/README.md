# Communitas e2e tests

Playwright suite that locks in:

- The chat features added in task #161 (`chat.spec.ts` — send/edit/delete,
  reply with quote, pin/unpin, forward, @mentions, PDF upload, voice
  notes, emoji picker).
- The author edit/delete + word-filter behaviour for comments
  (`comment-edit-delete.spec.ts`).
- The admin content-filter screen (`admin-content-filter.spec.ts`).
- The Subscribe / paywall first-render contract for App Store review
  (`checkout-paywall.spec.ts` — task #238). This spec mocks every API
  it touches and does not need the api-server or a database; it only
  needs the Vite dev server. `VITE_STRIPE_PUBLISHABLE_KEY` is auto-set
  by `playwright.config.ts` to a dummy `pk_test_*` key so the page
  renders the Stripe form instead of the "Payment Not Available"
  fallback.

  This spec also pixel-diffs the first viewport in both web and
  simulated-iOS modes against committed baselines under
  `__snapshots__/checkout-paywall.spec.ts/` (task #242 — catch silent
  visual drift like a missing hero image, overflowing price text, or
  a clipped agreement checkbox before the App Store does). After an
  intentional design change, refresh the baselines with:

  ```
  pnpm --filter @workspace/communitas exec playwright test \
    checkout-paywall.spec.ts --update-snapshots
  ```

  Then commit the updated PNGs alongside the design change. CI
  (`.github/workflows/checkout-paywall-e2e.yml`) uploads
  `actual` / `expected` / `diff` PNGs as workflow artifacts when the
  assertion fails so reviewers can see exactly which pixels moved.

## Prerequisites

1. A Postgres database that the api-server can reach via `DATABASE_URL`.
2. The smoke fixtures seeded into that database:
   ```
   ALLOW_SMOKE_SEED=1 NODE_ENV=development \
     pnpm --filter @workspace/db run seed:smoke
   ```
3. The api-server running on `http://127.0.0.1:5000`
   (override with `E2E_API_URL`):
   ```
   pnpm --filter @workspace/api-server run dev
   ```

The Playwright config will auto-start the communitas Vite dev server
(see `playwright.config.ts`'s `webServer`). Set `E2E_REUSE_SERVER=1` to
disable that and reuse a server you already have running.

## Run

```
pnpm --filter @workspace/communitas exec playwright install chromium
pnpm --filter @workspace/communitas run e2e
```

## Notes on object storage

The file-upload and voice-note tests stub the `/api/storage/uploads/*`
endpoints in the browser (see `helpers/upload-mocks.ts`) so the suite
does not need S3/GCS configured in the test environment. The api-server
still inserts the message rows referencing the synthetic `objectPath`,
which is enough for the file-card and voice-player UIs to render.

## CI

`.github/workflows/chat-e2e.yml` runs this suite against the dev
workflow on every push to a chat-touching path.

## Streaming sub-page notch regression coverage

The 100ms streaming sub-pages (Chat / Participants / Virtual
Background / Polls / Polls-create / Room Details) used to clip behind
the iPhone Dynamic Island. The fix is an SDK source-level pnpm patch
(see `replit.md` → "100ms iOS notch fix is a pnpm patch"), and the
regression check lives at `src/lib/roomkit-safe-area.test.ts` (run via
`pnpm --filter @workspace/communitas run test`). It asserts the
patched `paddingTop: ... env(safe-area-inset-top)` strings are present
in the resolved `@100mslive/roomkit-react` dist bundles, so a future
SDK bump that silently drops the patch fails before TestFlight.
`scripts/verify-roomkit-patch.sh` performs the same check from the
release script (`scripts/ios-release.sh` step 3.5) as a second gate.

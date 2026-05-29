# Lions Not Sheep: The Den

A private community app for Lions Not Sheep — The Den. Feed, messaging, courses, live streaming, billing, push notifications, and AI agents. Single community, two roles (Admin + Member). Forked from LNS-Brotherhood.

---

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
- `pnpm --filter @workspace/communitas run dev` — run the web/mobile frontend (port 3000)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/db run push-force` — push DB schema changes (force, use after upstream merges)

Required env: `DATABASE_URL` — Postgres connection string (Replit-managed)

---

## Stack

- pnpm workspaces, Node.js 22 LTS, TypeScript 5.9
- Frontend: React + Vite + Tailwind CSS + shadcn/ui (port 3000)
- API: Express 5 (port 5000)
- DB: PostgreSQL + Drizzle ORM
- Mobile: Capacitor 8 (iOS + Android), RevenueCat IAP (`@revenuecat/purchases-capacitor` v13.1.2)
- Real-time: WebSocket (ws library)
- Build: esbuild (CJS bundle for server), Vite (frontend)

---

## Where Things Live

- `artifacts/communitas/src/` — React frontend + Capacitor mobile shell
- `artifacts/api-server/src/` — Express API server
- `lib/db/src/schema/` — Drizzle schema (source of truth for DB shape)
- `lib/db/src/` — migrations, seed scripts
- `artifacts/communitas/ios/` — Xcode iOS project (SPM, no CocoaPods)
- `artifacts/communitas/resources/MOBILE_BUILD.md` — full iOS/Android build guide
- `docs/` — architecture, business rules, data model, forking guide

---

## Architecture Decisions

- Single-community app — no tenantId, no multi-tenancy anywhere
- Entitlements are the single source of truth for access (never check Stripe/Apple directly)
- All list endpoints use cursor-based pagination
- WebSocket uses one shared context per client (`WebSocketContext.tsx`)
- Background work goes through the job queue (`server/shared/job-queue.ts`)
- Cache invalidation uses generation counters — never SCAN+DELETE

---

## Product

Members join The Den, subscribe, consume content (feed, courses, live streams), message each other and admins, and receive push notifications. Admins manage members, content, billing plans, and settings from a separate admin shell.

---

## User Preferences

- **Replit is git source of truth** — always push from Replit to GitHub, Mac pulls from GitHub
- **Never fix bugs directly in Den** — fix in LNS-Brotherhood first, then cherry-pick or merge downstream (see `docs/FORKING_GUIDE.md`)
- **No `git push --force` from Replit shell** — if branches diverge, use `git pull -X theirs --no-rebase`
- **Den production URL**: `https://den.lionsnotsheepden.com`
- **Bundle ID**: `com.lionsnotsheep.den`
- **Display name**: `Lions Not Sheep`

---

## TestFlight — Correct Sync Order

Follow this exact sequence every time. Do not deviate.

### 1. Code is ready in Replit → verify push landed on GitHub

```bash
# In Replit shell — Replit auto-commits but does NOT always auto-push.
# Always verify manually:
git push origin main

# If rejected (non-fast-forward), Mac has unpushed commits — do Step 5 first,
# then come back and pull+push here:
#   git fetch origin main
#   git merge origin/main -m "merge: sync"
#   git push origin main
```

### 2. Mac pulls and runs the release script

```bash
cd ~/lns-den
git pull origin main
pnpm install --force   # --force ensures postinstall runs and fixes native binaries
pnpm --filter @workspace/communitas run cap:release:ios
```

`cap:release:ios` does three things atomically:
1. Validates git is clean and matches origin (exits immediately if stale)
2. Bumps `CURRENT_PROJECT_VERSION` in `project.pbxproj` (both Debug + Release configs)
3. Builds the JS bundle and syncs it into the iOS project (`cap sync`)

### 3. Archive in Xcode

```bash
pnpm --filter @workspace/communitas exec cap open ios
```

In Xcode:
1. File → Packages → Resolve Package Versions (if SPM shows red)
2. Destination: **Any iOS Device (arm64)**
3. Confirm build number incremented
4. Product → Archive → Distribute App → App Store Connect → Upload

### App Store Connect — App Icon (manual upload required)

Apple requires the 1024×1024 icon to be uploaded separately in App Store Connect under **App Information → App Icon**. It must be a PNG with no alpha channel and no rounded corners (Apple applies rounding itself).

Source file (already sized correctly):
```
artifacts/communitas/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png
```

Pull this file from the repo after any `cap:release:ios` run and upload it to App Store Connect before submitting for review.

### 4. After Archive — push pbxproj back to GitHub

```bash
# On Mac, after Archive completes
cd ~/lns-den
git add artifacts/communitas/ios/App/App.xcodeproj/project.pbxproj
git commit -m "chore: sync pbxproj after archive [build N]"
git push origin main
```

### 5. Replit pulls to stay in sync

```bash
# In Replit shell
git pull origin main
```

### project.pbxproj conflict resolution

If both sides changed the build number (e.g., a manual Xcode bump and a Replit bump), always **keep the higher build number**. Apple requires strictly increasing build numbers — never go backwards.

---

## 100ms iOS notch fix is a pnpm patch

Every sub-page of the 100ms prebuilt UI (Chat, Participants, Virtual Background, Polls Create, Polls List, Room Details) renders inside internal Stitches-styled components (`Wrapper3` and `Container3`) that have no `env(safe-area-inset-top)` padding by default. On iPhones with a Dynamic Island or notch the sub-page header clips behind the status bar.

The fix is a pnpm patch on `@100mslive/roomkit-react@0.4.2` at `patches/@100mslive__roomkit-react@0.4.2.patch`. It makes four edits to both `dist/index.js` and `dist/index.cjs.js`:

| Edit | Component | What it fixes |
|------|-----------|---------------|
| 1 | `Wrapper3` `@lg` | `paddingTop: "calc($10 + env(safe-area-inset-top))"` — Chat / Participants / Room Details header |
| 2 | `Wrapper3` `@md` | `paddingTop: "calc($6 + env(safe-area-inset-top))"` — same pane at medium breakpoint |
| 3 | `Container3` | `paddingTop: "env(safe-area-inset-top)"` — Polls create inner pane |
| 4 | VB `SidePaneComponent` inline css | Re-declares `paddingTop` **after** the `p:` shorthand so Stitches doesn't wipe the fix out on the Virtual Backgrounds sub-page |

Edit #4 is critical — three TestFlight builds shipped with it missing before it was caught.

**The patch is wired into root `package.json` under `pnpm.patchedDependencies`** and applied automatically on every `pnpm install`. The version is pinned to exactly `0.4.2` in `artifacts/communitas/package.json` (no caret) — the patch targets compiled dist line numbers that will not match any other version.

**Regression guard:** `artifacts/communitas/src/lib/roomkit-safe-area.test.ts` checks all four edits are present in the installed dist. Run with `pnpm --filter @workspace/communitas run test`. If the patch ever drops (e.g. after a bad merge), this test fails before a broken bundle can ship.

**Never bump `@100mslive/roomkit-react` past `0.4.2`** without first verifying the patch still applies and all tests pass.

---

## Gotchas

- **`VITE_API_URL` must be set for every mobile build** — it's baked into the JS bundle at build time. Default is `https://den.lionsnotsheepden.com`. Missing it silently points the app at the wrong host.
- **SPM red in Xcode** — normal after a fresh clone. Fix: File → Packages → Resolve Package Versions. If still red: File → Packages → Reset Package Caches, then resolve again.
- **pnpm native binaries on Mac** — root `package.json` explicitly declares darwin-arm64/x64 optional deps for esbuild, rollup, lightningcss, and `@tailwindcss/oxide`. A plain `pnpm install` after `git pull` installs them automatically. If you ever run `pnpm add` locally, discard the changes: `git checkout -- package.json pnpm-lock.yaml && git pull && pnpm install`.
- **`cap:release:ios` validates git sync** — the script exits without writing anything if your local branch is behind origin or has uncommitted changes. Always `git push origin main` from Replit and `git pull` on Mac before running it.
- **Build number** — Apple requires strictly increasing numbers per marketing version. Never re-archive with the same build number. The `cap:bump:ios` script refuses to run if Debug and Release configs disagree.
- **Never uncomment `Start Backend` / `Start Frontend` workflows in `.replit`** — this conflicts with Replit's artifact port assignments and causes the preview pane to hang. See `docs/00-INITIAL_PROMPT.md` for the correct `.replit` config.
- **Schema changes from upstream** — after cherry-picking or merging from LNS-Brotherhood, always run `pnpm --filter @workspace/db run push-force` if any `lib/db/src/schema/` files changed.
- **RevenueCat: never `await` a dynamic import in a touch handler** — `await import("@revenuecat/purchases-capacitor")` inside a touch-event handler chain on iOS 18.x (WKWebView) hangs the microtask queue indefinitely. The purchase sheet never opens. The `Purchases` class must be cached at app startup via `initRevenueCat()` (called by `RcSetup` on mount) and retrieved with `getPurchasesSync()` at purchase time — zero await.
- **RevenueCat: use `/active_entitlements` endpoint, not `/customers/{id}`** — `GET /v2/projects/{id}/customers/{appUserId}` returns 200 with no entitlement data. Must use `GET /v2/projects/{id}/customers/{appUserId}/active_entitlements`. The wrong endpoint silently fails verification.
- **RevenueCat: `login(token)` must come AFTER `verifyRevenueCatIap()`** — calling `login()` before verify triggers a React re-render → `RcSetup` → `initRevenueCat()` re-entry before the auth token is attached. Write to `localStorage` directly before verify; call `login()` only after.
- **RevenueCat: API server must be redeployed after any `billing.ts` change** — the mobile app's `VITE_API_URL` is baked in at build time pointing to the production URL. The dev workflow is never used by the native app. Always Publish → Deploy after server changes before mobile testing.
- **RevenueCat: `REVENUECAT_PROJECT_ID` is a separate secret** — not embedded in the `sk_...` API key. Find it in RC Dashboard → Project Settings → Project ID. Without it, verify returns 503.
- **RevenueCat: entitlement must be named exactly `membership`** — this string is hardcoded as `RC_ENTITLEMENT` in both `revenuecat.ts` (client) and `billing.ts` (server). If you rename it in the RC Dashboard you must update both files.

---

## Upstream Sync (LNS-Brotherhood → LNS-Den)

```bash
# On Mac, in ~/lns-den
git fetch upstream
git cherry-pick <commit-hash>   # targeted fix
# or
git merge upstream/main          # bulk sync

git push origin main

# Then in Replit shell
git pull origin main
```

See `docs/FORKING_GUIDE.md` for the full upstream workflow.

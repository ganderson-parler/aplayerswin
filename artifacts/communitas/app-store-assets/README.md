# App Store assets — Lions Not Sheep Brotherhood v1.0

This directory contains the marketing assets uploaded to App Store Connect for
the iOS submission.

## `screenshots/` — 6.7"/6.9" iPhone screenshots

Apple requires one set of screenshots per device-class slot. For v1.0 we
upload only the 6.9" iPhone slot (1290×2796 portrait); App Store Connect
scales it down for smaller iPhones automatically.

| #  | File              | Route in app          | What reviewers see                                     |
|----|-------------------|-----------------------|--------------------------------------------------------|
| 01 | `01-feed.png`     | `/app`                | Community feed with posts, top header, bottom nav.     |
| 02 | `02-live.png`     | `/app/past-streams`   | Past Streams page with one finished recording + AI summary. |
| 03 | `03-courses.png`  | `/app/courses`        | Courses catalog with multiple enrollable courses.      |
| 04 | `04-dms.png`      | `/app/messages`       | Direct-message thread with another member.             |
| 05 | `05-profile.png`  | `/app/profile`        | Member profile page (avatar, bio, intro video upload). |
| 06 | `06-paywall.png`  | `/checkout`           | Subscription paywall with plan tiers.                  |

All six PNGs are exactly 1290×2796, sRGB, 8-bit, non-interlaced — the format
Apple's automated pre-flight check accepts without complaints.

## `screenshots/06-paywall-ios.png` — IAP product Review Information

This PNG is **not** uploaded as an app-level screenshot. The marketing
`06-paywall.png` (web Stripe variant) stays in the App Store listing slot;
this iOS variant belongs in **App Store Connect → My Apps → Lions Not Sheep
Brotherhood → Subscriptions → (each IAP product) → Review Information →
Screenshot**.

Apple App Review (Guidelines 3.1.1 + 3.1.2) requires every auto-renewing
in-app subscription product to ship with a still image of the in-app paywall
the user sees right before purchase. The image must show:

* The plan name (e.g. *Brotherhood Annual*)
* The price and billing period
* The standard auto-renewal disclosure language ("…automatically renews each
  year at $X unless auto-renew is turned off at least 24 hours before…")
* A **Restore Purchases** button
* Functional **Terms of Use** and **Privacy Policy** links

The capture script renders the iOS variant of `/checkout` in a desktop
browser via the `?forceIosPaywall=1` URL escape hatch (see
`src/pages/checkout.tsx → CheckoutPage`) so we can produce the still without
needing a Mac + Xcode + provisioned device. The same `screenshots:appstore`
npm script writes it alongside the other six.

Upload the same `06-paywall-ios.png` to **both** the monthly and the annual
IAP product Review Information slot — one image satisfies the requirement
for both since the paywall layout is identical and the price/period swap is
covered by the prose in App Store Connect.

## How to regenerate

The screenshots are produced by a deterministic Playwright script that drives
the same Vite dev server the iOS WebView ships with, signs in as the
`smoke-member@lionsnotsheep.test` fixture user, and captures each route at
exactly 1290×2796 (430×932 CSS px × 3× DPR).

Prerequisites — both the API server and the web dev server must be running.
They normally are via the Replit workflows; if not, start them:

```bash
pnpm --filter @workspace/api-server run dev
pnpm --filter @workspace/communitas run dev
```

Then capture:

```bash
pnpm --filter @workspace/communitas run screenshots:appstore
```

This npm script does two things in one shot:

1. Runs `pnpm --filter @workspace/db run seed:screenshots`, which:
   - Re-applies the canonical smoke fixture (`seed-smoke-fixtures.ts`),
     guaranteeing deterministic ids/relations.
   - Then runs `seed-screenshot-overlay.ts` on top to swap the fixture's
     internal-only strings (`Smoke Admin`, `Smoke Course`, `Test Plan`, …)
     for App-Store-safe display copy (`James Carter`, `Foundations of
     Leadership`, real plan tiers).
2. Runs `scripts/screenshots-appstore.ts`, which signs in as the smoke
   member and captures the six PNGs.

The capture script is fully idempotent — re-running overwrites in place. If
you need to re-shoot only a subset, edit the `PLAN` array at the top of
`artifacts/communitas/scripts/screenshots-appstore.ts`.

> **Important — running Maestro after taking screenshots:** the overlay
> renames smoke fixture rows that Maestro's selectors at
> `artifacts/communitas/maestro/smoke.yaml` look for by literal text. The
> `cap:smoke:ios` script already re-runs `seed:smoke` before each Maestro
> flow, so this is automatic — but if you're invoking Maestro by hand, run
> `ALLOW_SMOKE_SEED=1 NODE_ENV=development pnpm --filter @workspace/db run seed:smoke`
> first to restore the canonical strings.

## Known caveats (acceptable for v1.0)

- **Smoke member email hidden in capture only.** The profile page renders
  the demo account email (`smoke-member@lionsnotsheep.test`) at runtime
  for legitimate use, but the screenshot script injects a CSS rule that
  hides the specific `<p>` element during capture so reviewers see only
  the display name + handle. We do not rename `users.email` because login
  depends on it; the rule is scoped to the exact tailwind class chain
  used in `profile.tsx` so it does not bleed into other pages.
- **Past Streams populated by the overlay.** The smoke fixture seeds an
  *active* session for the home-feed live banner. The screenshot overlay
  additionally inserts one *finished* `stream_sessions` row (with
  `recording_url`, `summary_text`, `key_topics`, `action_items`) plus a
  hidden title-carrier `cards` row, so `/app/past-streams` renders a real
  recording instead of the empty state.
- **No status bar / device frame.** App Store Connect overlays its own
  iPhone bezel and status bar on screenshots, so we render the app's own
  safe-area padding (which is 0 in a desktop browser) and let Apple's
  pipeline do the framing.

## Upload checklist for App Store Connect

1. Sign in to https://appstoreconnect.apple.com → My Apps → Lions Not Sheep
   Brotherhood → 1.0 Prepare for Submission.
2. Under **App Previews and Screenshots → iPhone 6.9" Display**, drop the six
   PNGs from this directory in numeric order (01 first, 06 last).
3. Verify Apple's pre-flight check passes (green checkmarks on each upload).
4. No other screenshot slots need to be filled for v1.0 — Apple uses the
   6.9" set for every iPhone size.

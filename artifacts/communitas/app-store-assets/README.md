# App Store assets — Lions Not Sheep: The Den v1.0

This directory contains the marketing assets uploaded to App Store Connect for
the iOS submission.

## `screenshots/` — 6.9" iPhone screenshots (1290×2796)

Apple requires one set of screenshots per device-class slot. The 6.9" iPhone
set covers all iPhone sizes — App Store Connect scales it down automatically.

| #  | File              | Route in app          | What reviewers see                                     |
|----|-------------------|-----------------------|--------------------------------------------------------|
| 01 | `01-feed.png`     | `/app`                | Community feed with posts, top header, bottom nav.     |
| 02 | `02-live.png`     | `/app/past-streams`   | Past Streams page with one finished recording + AI summary. |
| 03 | `03-courses.png`  | `/app/courses`        | Courses catalog with multiple enrollable courses.      |
| 04 | `04-dms.png`      | `/app/messages`       | Direct-message thread with another member.             |
| 05 | `05-profile.png`  | `/app/profile`        | Member profile page (avatar, bio, intro video upload). |
| 06 | `06-paywall.png`  | `/checkout`           | Subscription paywall — monthly plan.                   |

All six PNGs are exactly 1290×2796, sRGB, 8-bit, non-interlaced.

## `screenshots-ipad/` — iPad Pro 12.9" screenshots (2048×2732)

Apple requires a separate iPad screenshot set when an app is available on iPad.
Upload these to the **iPad Pro (12.9-inch) Display** slot in App Store Connect.

| #  | File              | Route in app          | Notes                                                  |
|----|-------------------|-----------------------|--------------------------------------------------------|
| 01 | `01-feed.png`     | `/app`                | Two-column desktop layout at 1024px CSS width.         |
| 02 | `02-live.png`     | `/app/past-streams`   | Past Streams page.                                     |
| 03 | `03-courses.png`  | `/app/courses`        | Courses catalog.                                       |
| 04 | `04-dms.png`      | `/app/messages`       | Direct-message thread.                                 |
| 05 | `05-profile.png`  | `/app/profile`        | Member profile.                                        |
| 06 | `06-paywall.png`  | `/checkout`           | Subscription paywall — monthly plan.                   |

All six PNGs are exactly 2048×2732, sRGB, 8-bit, non-interlaced.

## `screenshots/06-paywall-ios.png` — IAP product Review Information

This PNG is **not** uploaded as an app-level screenshot. It belongs in
**App Store Connect → My Apps → Lions Not Sheep: The Den → Subscriptions →
(each IAP product) → Review Information → Screenshot**.

Apple App Review (Guidelines 3.1.1 + 3.1.2) requires every auto-renewing
in-app subscription product to ship with a still image of the in-app paywall
the user sees right before purchase. The image must show:

* The plan name (e.g. *Lions Den Monthly*)
* The price and billing period
* The standard auto-renewal disclosure language
* A **Restore Purchases** button
* Functional **Terms of Use** and **Privacy Policy** links

Upload `06-paywall-ios.png` to the Review Information Screenshot slot for the
monthly IAP product.

## `screenshots-marketing/` — Overlaid iPhone shots (upload-ready)

Same six iPhone shots with a branded header composited on top:
- Red accent bar + "LIONS NOT SHEEP — THE DEN" label
- Per-screen headline and subtext (e.g. "Your Den. Your Feed.")
These are the files to drag into App Store Connect's screenshot slots.

## `screenshots-marketing-ipad/` — Overlaid iPad shots (upload-ready)

Same six iPad shots with the same branded header, scaled to 2048×2732.

## How to regenerate

Both the API server and the web dev server must be running (they normally are
via the Replit workflows).

### Full run (iPhone + iPad + overlays — recommended)

```bash
pnpm --filter @workspace/communitas run screenshots:all
```

This runs all three steps in sequence:
1. Seeds DB + captures iPhone shots → `screenshots/`
2. Captures iPad shots (no re-seed) → `screenshots-ipad/`
3. Composites overlays for both → `screenshots-marketing/` + `screenshots-marketing-ipad/`

### Step by step

```bash
# 1. iPhone shots (includes DB seed)
pnpm --filter @workspace/communitas run screenshots:appstore

# 2. iPad shots (assumes seed already ran)
pnpm --filter @workspace/communitas run screenshots:appstore:ipad

# 3. Marketing overlays for both
pnpm --filter @workspace/communitas run screenshots:overlay

# IAP paywall shot only (fast re-capture, no re-seed)
pnpm --filter @workspace/communitas run screenshots:appstore:paywall-ios
```

### Viewport details

| Slot | CSS viewport | DPR | Physical pixels |
|---|---|---|---|
| iPhone 6.9" | 430×932 | 3× | 1290×2796 |
| iPad Pro 12.9" | 1024×1366 | 2× | 2048×2732 |

> **Note — running Maestro after screenshots:** the overlay seeds rename
> smoke fixture rows. The `cap:smoke:ios` script already re-runs `seed:smoke`
> before each Maestro flow, but if you invoke Maestro by hand, run
> `ALLOW_SMOKE_SEED=1 NODE_ENV=development pnpm --filter @workspace/db run seed:smoke`
> first to restore canonical strings.

## Known caveats

- **Smoke member email hidden in capture only.** The profile screenshot hides
  the `smoke-member@lionsnotsheep.test` email via injected CSS. The `users.email`
  column is not renamed because login depends on it.
- **Past Streams populated by the overlay.** The screenshot overlay inserts one
  finished `stream_sessions` row so `/app/past-streams` renders a real recording.
- **No status bar / device frame.** App Store Connect overlays its own bezel and
  status bar; we render with 0 safe-area insets and let Apple's pipeline frame it.

## Upload checklist for App Store Connect

1. Sign in → My Apps → Lions Not Sheep: The Den → 1.0 Prepare for Submission.
2. **iPhone 6.9" Display** — drop the six PNGs from `screenshots-marketing/` in
   order (01 first, 06 last).
3. **iPad Pro (12.9-inch) Display** — drop the six PNGs from
   `screenshots-marketing-ipad/` in order.
4. **Subscriptions → (Monthly IAP) → Review Information → Screenshot** — upload
   `screenshots/06-paywall-ios.png`.
5. Verify Apple's pre-flight check passes (green checkmarks on each upload).

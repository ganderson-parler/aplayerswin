# Member Import Script — Agent Handoff Guide

This guide documents the member migration script built for Lions Not Sheep Brotherhood so it can be replicated for any downstream community app (e.g. Lions Den).

---

## What was built

`scripts/src/import-members.ts` — a one-shot migration script that imports legacy members from a Stripe CSV export into a new platform's PostgreSQL database. It is **idempotent** (safe to re-run), sends branded welcome emails via SendGrid, and connects existing Stripe subscriptions to local plan rows so that unpausing in the Stripe Dashboard automatically activates access via the existing webhook — no extra code needed.

---

## CSV format (exported from Stripe)

Columns (0-indexed):

| # | Field |
|---|---|
| 0 | Name |
| 1 | Email ← used as the account identifier |
| 2 | Stripe Customer ID (`cus_...`) |
| 3 | Stripe Subscription ID (`sub_...`) |
| 4 | Product name |
| 5 | Product ID |
| 6 | Stripe Price ID |
| 7 | Price amount |
| 8 | Currency |
| 9 | Interval (`month` / `year`) |
| 10 | Next Billing Date |
| 11 | Status |

---

## What the script does per row

1. **Skip** if the email already exists in `users` (idempotent — safe to re-run)
2. **Create** a `users` row — `signupStatus=active`, `complimentaryAccess=true`, `emailVerified=true`, `mustChangePassword=true`, random bcrypt-hashed temp password
3. **Create** an empty `user_profiles` row
4. **Create** a `userSubscriptions` row — `status=paused`, `source=stripe`, `billingInterval=month`, real `stripeCustomerId` + `stripeSubscriptionId` stored for future unpausing
5. **Create** a `password_reset_tokens` row with a **7-day expiry** (generous window for members to act on the welcome email)
6. **Send** a branded HTML welcome email via SendGrid with a "Set My Password" CTA linking to `{APP_URL}/auth/reset-password?token={rawToken}`

---

## How Stripe unpausing works (no extra code needed)

When you unpause subscriptions in the Stripe Dashboard, Stripe fires `customer.subscription.updated`. The existing webhook handler in `routes/billing.ts`:

1. Finds the user by `stripeCustomerId` (already stored from the import)
2. Sets `status = active`
3. Calls `syncEntitlements` using the `planId` already on the subscription row

**No code changes are needed** — the webhook already handles this flow.

> Before unpausing, update each subscription in Stripe to the new platform's price ID so billing matches the new product price.

---

## Key constants to change for a new app

Open `scripts/src/import-members.ts` and update these four things:

```typescript
// 1. New platform's Stripe product ID — query prod DB to find it:
//    SELECT id, name, stripe_product_id FROM subscription_plans;
const STRIPE_PRODUCT_ID = "prod_XXXXXXXXXXXXXXX";

// 2. Default app URL (override at runtime with APP_URL env var)
const APP_URL = process.env.APP_URL || "https://members.YOURNEWAPP.com";

// 3. Sender name/address (override at runtime with EMAIL_FROM env var)
const EMAIL_FROM = process.env.EMAIL_FROM || "App Name <support@YOURNEWAPP.com>";

// 4. Welcome email HTML — update brand name, colors (#c9a961 gold), copy,
//    and the iOS App Store app name in the "next steps" list
```

---

## Dependencies required in `scripts/package.json`

```json
{
  "dependencies": {
    "@workspace/db": "workspace:*",
    "bcrypt": "^6.0.0",
    "drizzle-orm": "catalog:"
  },
  "devDependencies": {
    "@types/bcrypt": "^6.0.0"
  }
}
```

---

## Required environment variables at runtime

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | Yes | Must point to the **production** DB — dev DB has no subscription plans |
| `SENDGRID_API_KEY` | Yes for emails | Omit entirely to skip all emails (useful for dry runs) |
| `APP_URL` | No | Defaults to the hardcoded URL in the script |
| `EMAIL_FROM` | No | Defaults to the hardcoded sender in the script |
| `EMAIL_DELAY_MS` | No | Delay between emails in ms, default `300` |

### Getting the production DATABASE_URL on Replit

The dev `DATABASE_URL` points to the dev DB (which is empty — no subscription plans). To get the production connection string:

1. Click **Publishing** in the Replit top-right
2. In the Production section, find **Database → Manage**
3. Copy the connection string from there

---

## Run order

```bash
# 1. Dry run — connects to prod DB, reads only, writes nothing, sends no emails
DATABASE_URL="postgresql://..." \
pnpm --filter @workspace/scripts run import-members -- \
  --csv=YourExport.csv --dry-run

# 2. 3-row test — real DB writes + real emails to the first 3 rows
DATABASE_URL="postgresql://..." \
pnpm --filter @workspace/scripts run import-members -- \
  --csv=YourExport.csv --limit=3

# 3. Full run — all rows; already-imported emails are skipped automatically
DATABASE_URL="postgresql://..." \
pnpm --filter @workspace/scripts run import-members -- \
  --csv=YourExport.csv
```

> **CSV path note:** the path is relative to the `scripts/` directory (not the repo root). If the file is at `scripts/MyExport.csv`, pass `--csv=MyExport.csv`.

---

## Output

Each run writes a timestamped JSON results log to `scripts/src/` with per-row outcomes:

```
scripts/src/import-members-results-2026-05-29T16-43-51.json
```

Each row records: `email`, `stripeCustomerId`, `stripeSubscriptionId`, `outcome` (`created` / `skipped` / `failed` / `dry-run`), `userId`, and `emailSent`.

Exit code is `1` if any row failed, `0` if all rows succeeded or were skipped.

---

## Lions Not Sheep Brotherhood run (2026-05-29)

| Detail | Value |
|---|---|
| CSV file | `Brotherhood_1780068666253.csv` |
| Total rows | 114 |
| Platform plan | "LNS BrotherHood" (id=1, `prod_UT9RYn8RLRwTRd`, $29.99/mo) |
| Old platform product | `prod_Tz8ew9P1YSxS6v` ($27/mo) — subscriptions must be migrated to new price before unpausing |
| Token expiry | 7 days |
| Welcome email subject | "Your Lions Not Sheep Brotherhood account is ready" |

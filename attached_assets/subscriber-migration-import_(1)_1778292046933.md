# Subscriber Migration Import

## What & Why
LNS has ~500 paying subscribers on the old Jedari platform, connected to the same Stripe account used by this app's production keys. We need to import these subscribers into the new system without disrupting their Stripe billing. The old system managed billing cycles itself; the new system relies on Stripe webhooks. This task builds the import tooling so it's ready to run in production when the time comes.

## Done looks like
- Admin can upload a CSV of subscribers (columns: email, firstName, lastName, stripeCustomerId, stripeSubscriptionId) via an admin-only API endpoint
- The import script creates user accounts (with random secure password hashes), user profiles, and links their existing Stripe subscriptions
- Each subscriber's Stripe Subscription is fetched from the Stripe API to determine the correct local plan, billing interval, status, and current period end — no manual plan mapping required
- Entitlements and roles are synced automatically based on the matched plan
- A **dry-run mode** previews what would happen (how many users created, plan matches, any unmatchable subscriptions) without writing to the database
- Duplicate detection: if an email already exists, the row is skipped with a warning rather than failing the whole import
- The endpoint returns a detailed result report (created count, skipped count, errors, unmatched plans)
- Users are created with `emailVerified: false` and `isActive: true` so they can log in after resetting their password (Stage 2, future task)

## Out of scope
- Onboarding email / password reset flow (Stage 2 — separate future task)
- Running the actual production import (will be done manually when ready to go live)
- Migrating user profile data beyond name/email (avatars, bios, etc.)
- Migrating content, posts, or messages from the old system
- Webhook cutover planning (operational, not code)

## Tasks
1. **CSV parsing and validation** — Create a protected admin endpoint (`POST /api/admin/import-subscribers`) that accepts a CSV file upload, parses it, and validates required columns (email, firstName, lastName, stripeCustomerId, stripeSubscriptionId). Support a `dryRun` query parameter.

2. **Stripe subscription lookup and plan matching** — For each row, call the Stripe API to fetch the subscription details (price ID, status, current period end, billing interval). Match the Stripe price ID against local `subscription_plans` by `stripePriceIdMonthly` or `stripePriceIdAnnual`.

3. **User account provisioning** — For each valid row, create the user record (email, generated username from email, random bcrypt password hash), user profile (firstName, lastName), and user_subscription record (linking stripeCustomerId, stripeSubscriptionId, matched plan, status, billing interval, current period end).

4. **Entitlement and role sync** — After creating each subscription record, run the existing `syncEntitlements` and `assignPurchaseRoles` logic to grant the correct permissions and roles.

5. **Dry-run and reporting** — In dry-run mode, perform all validation and Stripe lookups but skip database writes. Return a JSON report with: total rows, users to create, duplicates to skip, unmatched plans (with Stripe price IDs for manual review), and any errors.

6. **Error handling and idempotency** — Wrap each row in its own transaction so individual failures don't roll back the entire batch. Log detailed per-row results. If re-run, skip emails that already exist.

## Relevant files
- `artifacts/api-server/src/routes/billing.ts`
- `artifacts/api-server/src/routes/auth.ts:100-180`
- `artifacts/api-server/src/routes/admin.ts`
- `lib/db/src/schema/billing.ts`
- `lib/db/src/schema/users.ts`

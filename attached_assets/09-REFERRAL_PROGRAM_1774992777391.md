# Referral Program — Communitas AI (Single App)

## Overview

Every member automatically participates in the referral program. There is no separate registration, compliance gate, or approval process. When a member signs up, they get a unique invite code. When they refer others, they earn discount credits toward their subscription bill.

This replaces the multi-tenant affiliate system which had 2-tier commissions, Stripe Express payouts, compliance videos, and campaign/offer management.

## Data Model

### Tables

| Table | Purpose |
|-------|---------|
| `referral_codes` | Per-user unique invite code (auto-generated on registration) |
| `referral_clicks` | Click tracking for attribution (IP hash, user agent, referrer) |
| `referral_ledger` | Discount credits earned — one entry per converted referral |
| `referral_settings` | Single-row config for program parameters |

### `referral_codes`

| Column | Type | Purpose |
|--------|------|---------|
| `id` | serial PK | Auto-incrementing ID |
| `userId` | integer FK → users (unique) | One code per user |
| `code` | text (unique) | 8-char alphanumeric code (e.g., `A1B2C3D4`) |
| `createdAt` | timestamp | When the code was generated |

### `referral_clicks`

| Column | Type | Purpose |
|--------|------|---------|
| `id` | serial PK | Auto-incrementing ID |
| `referralCodeId` | integer FK → referral_codes | Which invite link was clicked |
| `ipHash` | text | SHA-256 hash of IP (truncated to 16 chars) — no raw IPs stored |
| `userAgent` | text | Browser user agent string |
| `referrer` | text | HTTP referrer header |
| `landingPage` | text | Page the visitor landed on |
| `convertedUserId` | integer FK → users | The user who signed up (NULL until conversion) |
| `convertedAt` | timestamp | When the signup happened (NULL until conversion) |
| `createdAt` | timestamp | When the click was recorded |

### `referral_ledger`

| Column | Type | Purpose |
|--------|------|---------|
| `id` | serial PK | Auto-incrementing ID |
| `referrerId` | integer FK → users | The member who referred |
| `referredUserId` | integer FK → users (unique) | The member who was referred (one entry per referred user) |
| `status` | text | `active` (referred user has active subscription), `inactive` (referred user cancelled), `expired` |
| `discountPercent` | real | The discount this referral earns (snapshot from settings at time of conversion) |
| `createdAt` | timestamp | When the referral was converted |
| `deactivatedAt` | timestamp | When the referred user cancelled (NULL while active) |

### `referral_settings`

| Column | Type | Purpose |
|--------|------|---------|
| `id` | serial PK | Single-row (id=1) |
| `discountPerReferral` | real | Percentage discount per active referral (default 0.10 = 10%) |
| `maxDiscountPercent` | real | Maximum total discount allowed (default 1.0 = 100%) |
| `referralWindowDays` | integer | Attribution window after click (default 30) |
| `cookieDurationDays` | integer | How long the referral cookie persists (default 90) |
| `isActive` | boolean | Whether the program is enabled (default true) |
| `updatedAt` | timestamp | Last settings change |

## Flows

### Invite Link Flow

1. Member copies their invite link: `{APP_URL}/invite/{CODE}`
2. Visitor clicks → `GET /api/referral/invite/:code`:
   a. Records a `referral_clicks` entry (IP hash, user agent, referrer)
   b. Sets an HTTP-only cookie `ref={CODE}` (configurable duration, default 90 days, `sameSite: lax`)
   c. Redirects to `/auth` (signup page)
3. Visitor signs up → registration flow reads the `ref` cookie:
   a. Looks up the most recent unconverted click for that referral code
   b. Sets `convertedUserId` and `convertedAt` on the click record
   c. Creates a `referral_ledger` entry with `status: 'active'`
   d. Sends a `referral` notification to the inviter: "X joined via your invite!"
   e. Clears the `ref` cookie

### Discount Calculation

When calculating the next billing cycle discount:

1. Count the user's active referral ledger entries (where `status = 'active'`)
2. Calculate: `activeReferrals × discountPerReferral` (e.g., 5 × 10% = 50%)
3. Cap at `maxDiscountPercent` (e.g., cap at 100%)
4. Apply the discount to the subscription charge

**Example:**
- Settings: 10% discount per referral, 100% max
- Member has 7 active referrals
- Discount: 7 × 10% = 70%
- If monthly plan is $29/mo, member pays $8.70

### Referral Deactivation

When a referred user cancels their subscription:

1. Stripe/IAP webhook fires → subscription cancelled
2. Find the `referral_ledger` entry where `referredUserId` = cancelled user
3. Set `status = 'inactive'`, `deactivatedAt = now()`
4. The referrer's discount is automatically reduced on their next billing cycle

When a referred user resubscribes:

1. New subscription event fires
2. Find the `referral_ledger` entry
3. Set `status = 'active'`, `deactivatedAt = NULL`
4. Discount restored on next billing cycle

## API Endpoints

### Member Self-Service

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /referral/me | JWT | Get own invite code, active referral count, current discount %, referral list |
| GET | /referral/invite/:code | No | Track click, set cookie, redirect to signup |

### Admin Management

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /admin/referral/settings | Admin | Get referral program settings |
| PATCH | /admin/referral/settings | Admin | Update settings (discount %, max cap, window, cookie, active toggle) |
| GET | /admin/referral/stats | Admin | Program stats (total referrals, active, total discounts applied) |
| GET | /admin/referral/ledger | Admin | Paginated ledger across all members (cursor, limit, status filter) |

## Frontend Pages

### Member: `/app/referrals` (ReferralPage.tsx)

Simple, single-page view:

1. **Invite Link Section**: Shows the user's unique invite link with a "Copy" button
2. **Stats Grid**: Active referrals count, current discount %, next billing estimate
3. **Referral List**: Table showing who they referred, when, and status (active/inactive)

### Admin: `/admin/referrals` (AdminReferralPage.tsx)

Two-tab dashboard:

1. **Overview Tab**:
   - Stats: total referrals, active referrals, total discount value applied
   - Top referrers leaderboard
2. **Settings Tab**:
   - Discount per referral (%) — slider or number input
   - Maximum discount cap (%) — slider or number input
   - Referral attribution window (days)
   - Cookie duration (days)
   - Program active toggle

## Integration with Billing

### Stripe Discount Application

When a Stripe subscription renews:

1. `invoice.upcoming` webhook (or pre-invoice calculation)
2. Look up the subscriber's active referral count
3. Calculate discount percentage
4. Apply as a Stripe Coupon on the subscription:
   ```
   stripe.coupons.create({
     percent_off: calculatedDiscount,
     duration: 'once',  // recalculated each cycle
     name: `Referral Discount - ${activeReferrals} active referrals`
   })
   ```
5. Or use `stripe.invoiceItems.create()` with a negative amount for a credit

### Apple IAP Limitation

Apple IAP does not support programmatic discounts. Options:
- Display a note in-app: "Subscribe on the web to earn referral discounts"
- Track referral credits as "store credit" for future use on web purchases
- Offer the web subscription at a lower effective price than IAP

## Security

- IP addresses are hashed (SHA-256, truncated to 16 chars) before storage — no raw IPs
- Redirect from invite link is always to `/auth` — no open redirect vulnerability
- Cookie is HTTP-only (not accessible to JavaScript)
- Self-referral prevention: cannot use your own referral code
- Duplicate prevention: one ledger entry per referred user (unique constraint on `referredUserId`)

## Future Phase 2: Cash Payouts

When ready to add cash payouts:

1. Add Stripe Connect Express onboarding for members who want cash instead of discounts
2. Add a `payoutPreference` field to user profiles: `'discount'` | `'payout'`
3. For payout preference: calculate commission amount and queue a Stripe transfer
4. Admin dashboard: payout preview, batch execution, history
5. Same referral tracking — just different reward mechanism

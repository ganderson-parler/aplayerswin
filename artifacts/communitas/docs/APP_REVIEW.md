# App Store Review — Reviewer Test Plan

**App:** Lions Not Sheep Brotherhood
**Bundle ID:** `com.lionsnotsheep.brotherhood`
**Build context:** iOS Capacitor 8.3.0 (build #42 and later)

This document walks an Apple reviewer through the user-generated-content (UGC) safety
controls required by App Review Guidelines **1.2** (Safety — User-Generated Content) and
**5.1.1(v)** (Account Deletion).

---

## 1. Reviewer credentials

Paste the block below into **App Store Connect → App Review Information →
Sign-In Required → User Name / Password** (one account; admin features are
exercised separately by the operator before submission).

```
Member account (full UGC + subscription flow):
  Email:    apple-review@lionsnotsheepbrotherhood.com
  Password: AppReview2026!
```

> **Note for the operator submitting the build:** make sure the
> `apple-review@lionsnotsheepbrotherhood.com` account exists in the
> **production** database before submitting. If it doesn't, sign it up
> through the normal `/signup` flow on the live site, then either
> complete one sandbox subscription against it (so **Settings →
> Membership** renders a populated card) or grant complimentary access
> via the admin tools so the reviewer isn't blocked by the active-
> subscription gate. The repo's seeded smoke fixtures
> (`smoke-member@lionsnotsheep.test`, `smoke-admin@lionsnotsheep.test`
> from `lib/db/src/seed-smoke-fixtures.ts`) are dev-only and **will
> not work** in production — the seed script refuses to run when
> `NODE_ENV=production` and the `.test` TLD never resolves.

The reviewer account does **not** need admin access — none of the
required review surfaces (paywall, Restore Purchases, block / report /
hide, delete account) require it. Admin moderation is documented at
§7 for context only.

> If credentials expire, email **support@lionsnotsheepbrotherhood.com** and a fresh
> set will be issued within 24 hours.

---

## 2. Visible support contact

* On the **Apply for Membership** screen and the in-app **Settings → Help & Support**
  card, the support email **support@lionsnotsheepbrotherhood.com** is displayed and
  tap-to-email enabled.
* The same address is in the App Store Connect "Support URL" field.

## 3. Code of Conduct + EULA acceptance

1. From the launch screen tap **Apply for Membership**.
2. The form requires checking the box **"I am 18 or older and I agree to the Terms of
   Use, Privacy Policy, and Community Code of Conduct."** Submission is blocked until
   this box is checked.
3. Existing members are shown a blocking modal on first launch after a Code of Conduct
   version bump and must accept before continuing.

The static documents are publicly readable at:

* `/legal/code-of-conduct`
* `/legal/terms`
* `/legal/privacy`

## 4. Pre-publication content filter

When creating a feed post, comment, direct message, or updating a profile bio
that contains a banned slur, the server rejects the write with HTTP
**422 Unprocessable Entity** and the response payload
`{ "error": "...", "blockedWord": "...", "message": "..." }`. The content is
**never persisted**. The client surfaces the human-readable `message` to the
member as a toast.

The active word list is **admin-managed** in the moderation panel:
**Admin → Safety → Word List**. Admins can add or remove terms at any time
and the change takes effect immediately (no redeploy). On first deploy of
this feature, the list is seeded from
`artifacts/api-server/src/lib/content-filter-words.json` so the starter set
is preserved. To exercise the rejection path, sign in as the demo admin,
add a nonsense term in the Word List tab, then try to post a feed card
whose body contains it.

## 5. Reporting flow (any member, any UGC item)

1. From the **Feed**, tap the `⋮` menu on any post you did not author → **Report**.
2. Pick a category (Spam, Harassment, Hate speech, Violence, Sexual, Self-harm,
   IP, Other), add optional notes (≤ 2,000 chars), submit.
3. A toast displays an **8-character ticket code** (e.g., `A4XK9P3M`). The same flow
   exists on **comments**, **direct messages**, **group messages**, and **member
   profiles** — accessible from the `⋮` menu next to the item.
4. The reviewer can verify the report landed by signing in as the demo admin
   (credentials in App Store Connect notes) and opening **Admin → Safety**.

## 6. Blocking flow (symmetric)

1. Open a member profile (`/app/members/:id`) → tap **Block**.
2. Confirm in the dialog. After blocking:
   * The blocked member's posts/comments/messages disappear from your feeds.
   * You disappear from theirs.
   * Neither party can DM the other (server returns 403; client shows a banner in
     the conversation header).
   * Push notifications about each other's actions are suppressed.
3. To unblock: profile header **Unblock** button **or** **Settings → Safety &
   Account → Blocked Members**.

## 7. Hide-from-me flow

`⋮` → **Hide from me** on any post, comment, or message hides it from your own
feeds without sanctioning the author. Manage and unhide in **Settings → Safety &
Account → Hidden Content**.

> **OPERATOR WARNING — reviewed and documented 2026-05-09:**
> During the iOS App Store review cycle (May 2026), the Apple reviewer account
> (`apple-review@lionsnotsheepbrotherhood.com`) accidentally tapped "Hide from me"
> on the Announcements welcome post during exploration. This caused the entire
> Announcements tab to appear empty to the reviewer. The system worked exactly as
> designed — the hide was a user action. The fix is to call the admin endpoint:
>
> ```
> DELETE /api/admin/members/:userId/hides
> Body: { "targetType": "card", "targetId": "<cardId>" }
> ```
>
> Before each future submission, verify the reviewer account has no unexpected
> content hides by querying: `SELECT * FROM content_hides WHERE user_id = 3;`
> If any rows exist, clear them with the admin endpoint above (admin JWT required)
> or have the reviewer open **Settings → Safety & Account → Hidden Content** and
> remove the item themselves. See `replit.md` → "Incidents & Investigations"
> (2026-05-09) for the full diagnostic trace and curl commands.

## 7a. Authoring controls on comments (edit + delete your own)

Every comment shows the same `⋮` menu. On a comment you authored:

* **Edit** — visible for **15 minutes** after posting. Saving runs the same
  pre-publication word filter as a new comment, so blocked terms still
  return the friendly **422** message and the user can fix and retry.
  Edited comments show a small "edited" tag next to the timestamp.
* **Delete** — available indefinitely. Delete is a **soft-delete**: the
  row stays in the thread, the body is replaced with a **"Comment
  deleted"** placeholder, and any replies to that comment remain
  visible and threaded. The parent post's comment count decrements.

On other people's comments the same `⋮` menu shows the existing
**Report / Hide from me / Block** items. **Admins** additionally see a
**Delete (admin)** entry that soft-deletes any comment using the same
endpoint, so the moderation surface is consistent everywhere.

## 8. Admin moderation queue with sanction + email

As an admin: **Admin → Safety**.

* Pending queue shows `#TICKET`, reason, target type, target author, reporter,
  and timestamp.
* Open a report to see reporter notes and a **content snapshot** captured at
  report time (preserved even if the author later edits).
* Take an action: **Dismiss**, **Remove content**, **Warn**, **Suspend (1–365
  days)**, or **Ban**.
* After action: the **sanctioned member** receives a SendGrid email naming the
  action and including the ticket code (the reporter is not emailed by design,
  to keep moderator decisions opaque to the reporter); an audit log entry is
  written for every action.

## 9. Account deletion (5.1.1(v))

In **Settings → Safety & Account → Delete Account**:

1. Tap **Delete my account**, enter password to confirm.
2. The account is **deactivated immediately**. Effective the moment the
   request is accepted:
   * `users.deletionRequestedAt` is stamped and `isActive` is flipped to
     `false`.
   * The auth middleware (`requireAuth` in
     `artifacts/api-server/src/shared/auth.ts`) refuses every authenticated
     call from this user except `/auth/me`, `/auth/logout`,
     `/safety/account/delete/cancel`, and `/safety/account/delete/status` —
     so the existing JWT can no longer be used to post, comment, message,
     or change settings (effective server-side sign-out).
   * The member is hidden from every other member's feed, comments, contact
     pickers, conversation list, and search via `getRemovedUserIds()`. Other
     members see a "Removed Member" placeholder for prior DMs.
3. After **7 days** the daily background sweep
   (`artifacts/api-server/src/jobs/hard-delete-sweep.ts`, registered in
   `index.ts` and running every 6 hours) anonymizes the row in place:
   email is scrambled to `deleted-<id>-<ts>@deleted.invalid`, profile fields
   are blanked, password hash is cleared, owned feed cards are tombstoned
   (`status="deleted"` + body cleared), comments are deleted, DMs are
   tombstoned with content nulled, and `deletedAt` is stamped. The id is
   preserved so foreign keys (reports, audit log, message threads) remain
   valid for the counterparties' history.
4. To cancel within the 7-day window, sign back in and tap **Cancel
   deletion** in the same panel. This unsets `deletionRequestedAt`,
   restores `isActive=true`, and the account is fully usable again.

> Note: moderation history (audit log entries, resolved reports) is retained
> with anonymized author references as required by US/EU law (per Privacy
> Policy §Retention).

## 10. Subscriptions & Restore Purchases (3.1.1 / 3.1.2)

The app uses Apple **In-App Purchase** (StoreKit / `cordova-plugin-purchase`)
for the auto-renewing membership subscription on iOS — the web Stripe path is
disabled inside the iOS Capacitor shell. Two product IDs are configured in
App Store Connect (one monthly, one annual).

**Paywall (`/checkout` inside the app):**

* Plan name, price, billing period, and the Apple-compliant auto-renewal
  disclosure are visible above the **Subscribe** button.
* A **Restore Purchases** button is rendered directly below — `data-testid="button-restore-purchases-checkout"`.
* Functional **Terms of Use** and **Privacy Policy** links are rendered in
  the footer of the same form (also linked from the public unauth routes
  at `/legal/terms` and `/legal/privacy`).

**Account / billing screen (`Settings → Membership`):**

* The same **Restore Purchases** button appears in the page header on iOS
  and Android — `data-testid="button-restore-purchases-billing"`. It is
  reachable without an active subscription, so a member who reinstalled the
  app or signed in on a new device can re-link their entitlement before they
  ever see the paywall.

**How Restore works server-side:**

1. The button calls `cordova-plugin-purchase`'s `store.restorePurchases()`,
   which asks StoreKit to refresh the device receipt.
2. Each `approved` receipt that comes back is forwarded to
   `POST /api/billing/iap/apple/verify` (production receipt validation
   against Apple's `verifyReceipt` endpoint, with sandbox fallback for
   TestFlight builds).
3. On success the user's `userSubscriptions` row is upserted in the
   Lions Not Sheep database and entitlements are restored without any
   second charge.

**To exercise the full subscription flow as a reviewer:**

1. From the home screen tap **Subscribe** (or open **Settings → Membership**
   on a never-subscribed account — both surface the paywall).
2. Choose a plan and tap **Subscribe**. Apple's StoreKit prompt opens; enter
   your Apple ID password to confirm. Reviewer purchases run against Apple's
   sandbox environment and are charged **$0.00**.
3. After confirmation you're returned to the app and **Settings → Membership**
   now shows the active plan with a **Manage in App Store** button (deep-links
   to your iOS *Settings → Apple ID → Subscriptions*) and the **Restore
   Purchases** button in the page header.
4. **To verify Restore Purchases:** delete the app, reinstall it from the
   review build, sign back in with the same reviewer credentials, then tap
   **Settings → Membership → Restore Purchases**. You'll see "Restored 1
   purchase. Refreshing your membership…" and the populated plan card returns
   without a second charge.

> **Note:** the reviewer demo account ships *without* a pre-seeded
> subscription. The Subscribe flow above produces it on first run. If
> sandbox StoreKit is unreachable for any reason, the operator can
> alternatively grant complimentary access on the reviewer account
> via the admin tools before submission so **Settings → Membership**
> renders a populated card immediately on first sign-in.

A Stripe-source member viewing **Settings → Membership** sees a
"Billed through Stripe (web)" subtitle and a **Manage billing** button
that opens Stripe's hosted Customer Portal in a new tab. The portal is
where Stripe-source subscribers cancel, switch plans, update their
payment method, and download invoices — all of which Stripe's default
portal configuration supports out of the box without a custom config
ID. Apple permits this because it's account management for a
non-IAP subscription, not an off-platform purchase invitation.

A still image of the paywall (with all of the above visible) is uploaded
in **App Store Connect → Subscriptions → (each IAP product) → Review
Information → Screenshot** as
`artifacts/communitas/app-store-assets/screenshots/06-paywall-ios.png`.

## 11. Where to find each control quickly

| Requirement | Location in app |
| --- | --- |
| Block | Member profile header · Post `⋮` · Comment `⋮` · Message `⋮` |
| Report | Same `⋮` menus + "Block" dialog cross-link |
| Hide | Post/Comment/Message `⋮` menu |
| Code of Conduct | `/legal/code-of-conduct` · Settings → Safety |
| Terms / Privacy | `/legal/terms` · `/legal/privacy` |
| Delete account | Settings → Safety & Account → Delete Account |
| Help & Support | Settings → Help & Support · Apply for Membership footer |
| Admin moderation | `/admin/safety` (admin role required) |
| Restore Purchases | Settings → Membership header (iOS / Android) · Checkout paywall footer |

For any reviewer questions: **support@lionsnotsheepbrotherhood.com** (response
within 24 hours).

# iOS / Mobile Build Notes — Lions Not Sheep Brotherhood

**Capacitor:** 8.3.0
**Bundle ID:** `com.lionsnotsheep.brotherhood`
**Current build:** **#43** (Task #206 safety stack — UGC compliance for App Review Guideline 1.2 + 5.1.1(v))

## App Store Connect — required listing fields

Apple App Review will check that every UGC compliance item from Guideline 1.2
and 5.1.1(v) is reachable. Make sure these App Store Connect fields are set on
**every submission**:

| Field | Value |
| --- | --- |
| Support URL | `https://lionsnotsheepbrotherhood.com/support` (mailto fallback `support@lionsnotsheepbrotherhood.com`) |
| Marketing URL | `https://lionsnotsheepbrotherhood.com/` |
| Privacy Policy URL | `https://lionsnotsheepbrotherhood.com/legal/privacy` |
| EULA | Use Apple's standard EULA **plus** the in-app Terms at `/legal/terms` (linked from the signup form). |
| Demo account | Member + admin accounts in **App Review Information → Sign-In Required** |
| Notes | Paste the contents of `docs/APP_REVIEW.md` or link to it |

The same support email is rendered in-app on **Settings → Help & Support** and on
the **Apply for Membership** screen.

## Re-archive checklist for build #43 (Task #206 safety stack)

1. Sync web → native: `pnpm --filter @workspace/communitas run build && npx cap sync ios`
2. Open `ios/App/App.xcworkspace` in Xcode (matches CI signing config).
3. Bump build number to **43** in `Info.plist` (or `Xcode → Target → General → Build`).
4. **Product → Archive** with the **Any iOS Device (arm64)** target.
5. In Organizer: **Distribute App → App Store Connect → Upload**.
6. Once processed, attach to the existing version, paste the App Review Notes
   from `docs/APP_REVIEW.md`, and submit.

## What changed in this build that the reviewer must see

* New routes: `/legal/code-of-conduct`, `/legal/terms`, `/legal/privacy`,
  `/admin/safety`.
* New in-app surfaces:
  * Settings → **Safety & Account** (blocked list, hidden list, delete account
    with 7-day grace, support email, Code of Conduct link).
  * Member profile header → **Block / Unblock**.
  * Feed post / comment / message `⋮` → **Report**, **Hide from me**, **Block author**.
  * DM thread → **read-only banner** when either side has blocked.
  * Signup form → **age + EULA + Code of Conduct** acknowledgement checkbox.
  * Existing members → **blocking Code of Conduct acceptance modal** on first
    launch after a version bump.
* New backend routes (`/api/safety/*`, `/api/admin/reports/*`).
* New email template — moderation action email (sent via SendGrid) with the
  8-character ticket code and support address.

## Known follow-ups (post-1.0)
* Auto-redaction of objectionable content in already-published posts (currently
  the filter only blocks at the moment of creation or edit).

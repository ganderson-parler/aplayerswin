/**
 * Bundled fallback for the three legal documents (Code of Conduct, Terms
 * of Use, Privacy Policy).
 *
 * The Subscribe screen and the static /legal/* pages must remain useful
 * when the API is offline, the fetch fails, or the device is on a flaky
 * network — Apple App Review has rejected this app once for showing a
 * destructive banner above the Subscribe button when the CoC fetch
 * failed (task #238). Bundling the version we shipped with the binary
 * means the agreement checkbox is always actionable and the legal
 * pages always render readable copy, even with zero connectivity.
 *
 * Keep `version` here in sync with the version that the server seeds in
 * `ensureLegalDocumentsSeeded` (artifacts/api-server/src/index.ts). When
 * an admin publishes a newer version through /admin/legal the live API
 * response wins — the fallback only fills in when the API is
 * unreachable.
 */

export type LegalKind = "coc" | "terms" | "privacy";

export interface LegalDoc {
  version: string;
  body: string;
  publishedAt?: string;
}

const COC_BODY = `# Lions Not Sheep Brotherhood — Code of Conduct

  ## Our Pact
  Every member of the Lions Not Sheep Brotherhood agrees to act with honor, integrity, and brotherhood toward all other members. This Code of Conduct is the standard we hold each other to. It is not a suggestion.

  ## Zero-Tolerance Policy
  The following are grounds for immediate, permanent removal from the brotherhood, with no warning:
  - Posting or sharing sexually explicit, pornographic, or graphic violent content of any kind.
  - Hate speech or harassment based on race, religion, ethnicity, nationality, sexual orientation, gender, or disability.
  - Threats of violence, doxxing, or stalking of any member or their family.
  - Posting content depicting or promoting child exploitation. (We additionally cooperate fully with law enforcement in such cases.)
  - Impersonating another person, including other members, public figures, staff, or law enforcement.
  - Sharing copyrighted material you do not have rights to distribute.
  - Coordinated abuse (brigading), spamming, or scamming other members.

  ## Standards of Conduct
  - Speak to your brothers as you would want to be spoken to.
  - Disagreement is welcome; personal attacks are not.
  - Keep what's said in private channels private.
  - Use real, accurate information about yourself in your profile.
  - Report content or members that violate this Code using the in-app Report tool.

  ## Reporting & Moderation
  - Every member can Report any post, comment, message, or profile from the in-app menu.
  - Every report is reviewed by our moderation team, typically within 24 hours.
  - The reporter and the reported member are informed of the outcome by email when an action is taken.
  - You can Block any other member at any time. Blocking is symmetric: neither of you will see the other's content or be able to message.

  ## Account Deletion
  You can delete your account at any time from Settings → Delete Account. Deletion is held for 7 days so you can change your mind by signing back in. After 7 days, your profile, posts, comments, and direct messages are permanently removed.

  ## Support
  Questions, appeals, or moderation concerns: support@lionsnotsheepbrotherhood.com — we aim to respond within one business day.

  ## Updates
  This Code may be updated as we grow. When it changes, every member is asked to re-accept the new version before continuing to use the brotherhood. The current version and date are shown at the top of this page.

  — The Lions Not Sheep Brotherhood Council`;

const TERMS_BODY = `# Lions Not Sheep Brotherhood — Terms of Use

By creating an account or using the Lions Not Sheep Brotherhood app, you agree to these Terms of Use. If you do not agree, do not use the service.

**These Terms contain a mandatory arbitration clause and a class-action waiver (Section 10). Read them carefully.**

## 1. Eligibility
You must be 18 years or older to create an account.

## 2. Acceptable Use & Zero-Tolerance Policy
You agree to abide by our Community Code of Conduct. We have **zero tolerance** for objectionable content, harassment, hate speech, threats, sexual content, content that exploits minors, intellectual-property violations, or content that promotes self-harm. Violations result in content removal, account suspension, or permanent ban without refund.

## 3. User-Generated Content
You retain ownership of content you post but grant us a worldwide, non-exclusive, royalty-free license to host, display, and distribute it within the app. You are solely responsible for the lawfulness of what you post.

## 4. Reporting & Moderation
Any member can report content or block other members directly from the app. Reports are triaged within 24 hours. Reporters receive a ticket number for follow-up. Moderators may remove content, warn, suspend, or ban accounts that violate these terms.

## 5. Subscriptions, Refunds & Cancellation
Paid memberships renew automatically until canceled. Cancel any time from Settings → Billing (web) or from your Apple or Google subscription settings (mobile). Web subscriptions are processed by Stripe. Mobile in-app subscriptions are processed by Apple or Google and are governed by their refund policies; you must request refunds for those purchases through the App Store or Google Play. Outside of those platform policies, all payments to Lions Not Sheep are non-refundable.

## 6. Account Deletion
You may request deletion of your account from Settings → Safety & Account at any time. After a 7-day grace period your personal data is deleted; some records (financial transactions, moderation history) are retained as required by law.

## 7. Disclaimer & Limitation of Liability
The service is provided "as is" without warranties of any kind, either express or implied, including merchantability, fitness for a particular purpose, and non-infringement. To the fullest extent permitted by law, our total liability for any claim related to the service is limited to the greater of (a) the amount you paid us in the prior 12 months or (b) USD $100. We are not liable for indirect, incidental, special, consequential, or exemplary damages.

## 8. Contact
Questions? Reach our support team at Support@LionsNotSheepden.com.

Mailing address:
Lions Not Sheep, LLC
228 W 12300 S Unit 108
Draper, UT 84020
United States

## 9. Governing Law
These Terms are governed by the laws of the State of Utah, without regard to its conflict-of-laws rules. Each party irrevocably waives any right to a trial by jury.

## 10. Mandatory Arbitration & Class-Action Waiver
Any dispute, claim, or controversy arising out of or relating to these Terms or the service shall be resolved by binding individual arbitration administered by the American Arbitration Association under its Consumer Arbitration Rules, in Salt Lake County, Utah. **You and Lions Not Sheep agree that disputes will be brought only in an individual capacity, and not as a plaintiff or class member in any class, consolidated, or representative action.** If a court finds the class-action waiver unenforceable, the entire arbitration clause is unenforceable. Either party may bring an individual action in small-claims court for disputes within its jurisdiction. You may opt out of arbitration within 30 days of first accepting these Terms by emailing Support@LionsNotSheepden.com with your account email and the words "Arbitration Opt-Out."

## 11. DMCA Copyright
If you believe content on the service infringes your copyright, send a written notice to our designated agent at Support@LionsNotSheepden.com including: (i) your physical or electronic signature; (ii) identification of the copyrighted work; (iii) the URL or location of the allegedly infringing material; (iv) your contact information; (v) a statement that you have a good-faith belief the use is unauthorized; and (vi) a statement, under penalty of perjury, that the information is accurate and you are authorized to act on the copyright owner's behalf. We will respond as required by 17 U.S.C. § 512.

## 12. Indemnification
You agree to defend, indemnify, and hold Lions Not Sheep, its officers, employees, and agents harmless from any claim, demand, loss, or expense (including reasonable attorneys' fees) arising out of (i) your use of the service, (ii) your violation of these Terms, (iii) your violation of any third-party right, or (iv) your User Content.

## 13. Force Majeure
We are not liable for any delay or failure to perform caused by events beyond our reasonable control, including acts of God, natural disasters, war, terrorism, pandemic, labor disputes, government action, or interruption of internet or utility service.

## 14. Severability
If any provision of these Terms is found unenforceable, that provision will be enforced to the maximum extent permissible, and the remaining provisions will continue in full force and effect.

## 15. Entire Agreement & Changes
These Terms, together with the Privacy Policy and the Code of Conduct, are the entire agreement between you and Lions Not Sheep regarding the service. We may update these Terms from time to time; the "Last updated" date above reflects the most recent change. Your continued use of the service after a change constitutes acceptance of the updated Terms.`;

const PRIVACY_BODY = `# Lions Not Sheep Brotherhood — Privacy Policy

Lions Not Sheep, LLC ("Lions Not Sheep," "we," "us," "our") operates the Lions Not Sheep Brotherhood mobile and web app (the "Service"). This Privacy Policy explains what we collect, how we use it, who we share it with, and the rights you have over it. By creating an account or using the Service, you agree to this Policy.

## What we collect
We collect only what we need to run the brotherhood:
- **Account info** — your email, name, password (hashed, never stored in plain text), and any profile details you choose to add.
- **Content you create** — posts, comments, direct messages, voice notes, photos, videos, course progress, and reports you submit.
- **Payment metadata** — Stripe handles your card; we receive a transaction ID and subscription status. We never see or store your card number. App Store and Google Play subscriptions are processed by Apple and Google under their own privacy terms.
- **Push notification tokens** — when you allow notifications, Apple or Google gives us a device token so we can deliver alerts. Tokens are deleted when you sign out or delete the app.
- **Camera, microphone, and photo library** — only when you explicitly use a feature that needs them (joining a live stream, recording a voice note, uploading a photo). We don't access them in the background.
- **Approximate location** — only if you opt in to the member map. You can turn this off at any time in Settings.
- **Live streaming data** — when you join or host a live stream we use 100ms (a third-party WebRTC provider) to relay audio and video. Streams may be recorded and made available to other members in past streams.
- **Device and diagnostic info** — IP address, device type, OS version, and crash logs, used to keep the app stable and secure. We do not use third-party advertising trackers and we do not share data for cross-app tracking.

## How we use it
To run the Service — show your content, deliver messages and notifications, process subscriptions, keep the community safe, respond to support requests, and improve the app. We do not use your data for advertising and we do not sell it.

We secure your data with TLS in transit, hashed passwords, optional two-factor authentication, rate limiting, and per-route audit logging. No system is perfectly secure, but we work to keep yours protected. Use a strong, unique password and enable 2FA from Settings.

## Sharing
We do not sell your data. We share with these providers because we need them to operate the Service:
- **Stripe** — payment processing
- **Apple App Store / Google Play** — in-app subscriptions and push delivery
- **SendGrid** — transactional email (sign-up, password reset, receipts)
- **100ms** — live audio/video streaming
- **Our hosting and database providers** — to store and serve the app
- **Law enforcement or courts** — only when required by valid legal process, or to protect the safety of our members

Your public profile and the content you choose to post are visible to other members. Reports you submit are visible to moderators only.

## Your rights
From inside the app you can edit your profile, block any member, hide any content, report any post or message, turn the member map on or off, manage notifications, and request deletion of your account from Settings → Safety & Account, or email Support@LionsNotSheepden.com. Account deletion happens 7 days after request; until then you can cancel by signing back in.

**Children's privacy.** The Service is for adults 18 and older. We do not knowingly collect data from anyone under 18. If you believe a minor has created an account, contact us and we will delete it.

## Retention
We keep account data while your account is active and for up to 7 days after a deletion request. Financial records, moderation history, and records we are required to keep by law are retained for the period required by law. Anonymized aggregate analytics may be retained indefinitely.

**Changes to this Policy.** We may update this Policy from time to time. The "Last updated" date at the top of this page reflects the most recent change. If a change is significant, we will give in-app or email notice.

## Contact
Lions Not Sheep, LLC
228 W 12300 S Unit 108
Draper, UT 84020
United States
Support@LionsNotSheepden.com`;

export const LEGAL_FALLBACK: Record<LegalKind, LegalDoc> = {
  coc: { version: "1.0", body: COC_BODY },
  terms: { version: "1.0", body: TERMS_BODY },
  privacy: { version: "1.0", body: PRIVACY_BODY },
};

export const LEGAL_KIND_TITLES: Record<LegalKind, string> = {
  coc: "Community Code of Conduct",
  terms: "Terms of Use",
  privacy: "Privacy Policy",
};

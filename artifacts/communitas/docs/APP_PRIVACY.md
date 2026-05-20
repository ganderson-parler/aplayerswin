# App Store Privacy — App Store Connect Questionnaire Worksheet

**App:** Lions Not Sheep Brotherhood
**Bundle ID:** `com.lionsnotsheep.brotherhood`
**Source of truth:** the live privacy policy at
<https://members.lionsnotsheepbrotherhood.com/legal/privacy>
(rendered from `artifacts/communitas/src/pages/legal/privacy.tsx`).

Apple's automated privacy review compares the answers below against the
privacy policy text — every "Yes" here is backed by a direct quote from
that policy, and every "No" is intentional.

How to use this doc:

1. Sign in to **App Store Connect → My Apps → Lions Not Sheep → App Privacy**.
2. Click **Edit** on the **Data Types** card.
3. Walk Apple's category list top‑to‑bottom. For each category, follow
   the matching section below — check exactly the boxes listed, then for
   every checked data type pick the exact answers under **Use**, **Linked**,
   and **Tracking**.
4. When finished, click **Publish** so the privacy nutrition label goes
   live with the next build.

For every data type the same three follow‑up questions appear:

* **Use** — what the data is used for (one or more of: Third‑Party
  Advertising, Developer's Advertising or Marketing, Analytics, Product
  Personalization, App Functionality, Other Purposes).
* **Linked to the user** — Yes / No.
* **Used for tracking** — Yes / No. **Always No for this app** (see §11).

---

## 1. Contact Info

### Check these data types

* ✅ **Email Address**
* ✅ **Name**

### Do NOT check

* ❌ Phone Number
* ❌ Physical Address
* ❌ Other User Contact Info

### Answers (apply to both Email Address and Name)

| Question | Answer |
| --- | --- |
| Use | **App Functionality** |
| Linked to the user? | **Yes** |
| Used to track the user? | **No** |

> Policy backing: *"your email, name, password (hashed, never stored in
> plain text), and any profile details you choose to add."*

---

## 2. Health & Fitness

### Check these data types

* (none)

Skip this entire category.

---

## 3. Financial Info

### Check these data types

* ✅ **Purchase History**

### Do NOT check

* ❌ Payment Info — *Stripe and the App Store handle card details; we
  never see or store the card number.*
* ❌ Credit Info
* ❌ Other Financial Info

### Answers — Purchase History

| Question | Answer |
| --- | --- |
| Use | **App Functionality** |
| Linked to the user? | **Yes** |
| Used to track the user? | **No** |

> Policy backing: *"Stripe handles your card; we receive a transaction
> ID and subscription status. We never see or store your card number.
> App Store and Google Play subscriptions are processed by Apple and
> Google under their own privacy terms."*

---

## 4. Location

### Check these data types

* ✅ **Coarse Location** (opt‑in only, member map)

### Do NOT check

* ❌ Precise Location — *we never request precise/GPS location.*

### Answers — Coarse Location

| Question | Answer |
| --- | --- |
| Use | **App Functionality** |
| Linked to the user? | **Yes** |
| Used to track the user? | **No** |

> Policy backing: *"Approximate location — only if you opt in to the
> member map. You can turn this off at any time in Settings."*

---

## 5. Sensitive Info

### Check these data types

* (none)

Skip this entire category.

---

## 6. Contacts

### Check these data types

* (none)

We never read the device address book.

---

## 7. User Content

### Check these data types

* ✅ **Photos or Videos**
* ✅ **Audio Data** (voice notes + live stream audio relayed by 100ms)
* ✅ **Customer Support** (support emails to support@lionsnotsheepden.com)
* ✅ **Other User Content** (posts, comments, direct/group messages,
  reports)

### Do NOT check

* ❌ Emails or Text Messages — *the in‑app DMs are covered under "Other
  User Content"; we don't access the user's iMessage / Mail.*
* ❌ Gameplay Content
* ❌ Health & Fitness

### Answers (apply to all four)

| Question | Answer |
| --- | --- |
| Use | **App Functionality** |
| Linked to the user? | **Yes** |
| Used to track the user? | **No** |

> Policy backing: *"posts, comments, direct messages, voice notes,
> photos, videos, course progress, and reports you submit"* and
> *"Camera, microphone, and photo library — only when you explicitly
> use a feature that needs them (joining a live stream, recording a
> voice note, uploading a photo). We don't access them in the
> background."*

---

## 8. Browsing History

### Check these data types

* (none)

We don't track web browsing outside the app.

---

## 9. Search History

### Check these data types

* (none)

We don't store search queries against the user.

---

## 10. Identifiers

### Check these data types

* ✅ **User ID** (account ID)
* ✅ **Device ID** (push notification token from APNs / FCM)

### Answers (apply to both User ID and Device ID)

| Question | Answer |
| --- | --- |
| Use | **App Functionality**, **Analytics** |
| Linked to the user? | **Yes** |
| Used to track the user? | **No** |

> Policy backing: *"Push notification tokens — when you allow
> notifications, Apple or Google gives us a device token so we can
> deliver alerts. Tokens are deleted when you sign out or delete the
> app."*

---

## 11. Purchases

Already covered under §3 (Financial Info → Purchase History). Apple
shows Purchases inside the Financial Info section in the questionnaire;
no extra action here.

---

## 12. Usage Data

### Check these data types

* ✅ **Product Interaction**

### Do NOT check

* ❌ Advertising Data — *we run no ads.*
* ❌ Other Usage Data

### Answers — Product Interaction

| Question | Answer |
| --- | --- |
| Use | **Analytics** |
| Linked to the user? | **Yes** |
| Used to track the user? | **No** |

> Policy backing: *"Device and diagnostic info — IP address, device
> type, OS version, and crash logs, used to keep the app stable and
> secure."*

---

## 13. Diagnostics

### Check these data types

* ✅ **Crash Data**
* ✅ **Performance Data**

### Do NOT check

* ❌ Other Diagnostic Data

### Answers (apply to both)

| Question | Answer |
| --- | --- |
| Use | **App Functionality** |
| Linked to the user? | **Yes** |
| Used to track the user? | **No** |

> Policy backing: *"Device and diagnostic info — IP address, device
> type, OS version, and crash logs, used to keep the app stable and
> secure."*

---

## 14. Surroundings, Body, Other Data

### Check these data types

* (none)

Skip these categories entirely.

---

## 15. Tracking — final question

App Store Connect ends the flow with a single yes/no:

> "Do you or your third‑party partners use data from this app to track
> users?"

**Answer: NO.**

> Policy backing: *"We do not use third‑party advertising trackers and
> we do not share data for cross‑app tracking."* and *"We do not use
> your data for advertising and we do not sell it."*

---

## 16. Final summary — what the App Store nutrition label will show

After publishing, the App Store listing's privacy card will read:

**Data Linked to You** — used for App Functionality / Analytics:

* Contact Info — Email Address, Name
* User Content — Photos or Videos, Audio Data, Customer Support, Other
  User Content
* Identifiers — User ID, Device ID
* Usage Data — Product Interaction
* Diagnostics — Crash Data, Performance Data
* Location — Coarse Location
* Financial Info — Purchase History

**Data Not Linked to You** — none.

**Data Used to Track You** — none.

If the live preview in App Store Connect matches that list exactly,
the questionnaire is correct.

---

## 17. Submission record

After publishing the questionnaire in App Store Connect, fill in this
table so future agents and reviewers can see when the live nutrition
label was last refreshed.

| Submitted on | By | Build it shipped with | Notes |
| --- | --- | --- | --- |
| _yyyy‑mm‑dd_ | _name_ | _e.g. iOS build #43_ | _e.g. matches privacy policy "Last updated: 2026‑04‑28"_ |

If you also re‑exported the App Store Connect screen (PDF or
screenshot), drop it next to this file as `APP_PRIVACY_submission.pdf`
or `APP_PRIVACY_submission.png` for the audit trail.

---

## 18. When to revisit this doc

Re‑open this worksheet (and re‑publish in App Store Connect) **any
time the privacy policy changes** — for example if we ever add an
analytics SDK, a new permission, or a new third‑party processor. The
"Last updated" date at the top of `privacy.tsx` is the trigger.

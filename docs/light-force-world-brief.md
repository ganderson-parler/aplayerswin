# Light Force World — New Community App Brief
> Agent briefing for the new Replit project. Read `docs/00-INITIAL_PROMPT.md` and all referenced docs FIRST, then use this file for all Light Force World-specific configuration.

---

## 1. What This App Is

**Light Force World** is a private community app for a coaching company. It is built on the same platform as LNS Den — identical feature set, identical architecture, identical codebase. Only the branding, community name, and configuration change.

This is NOT a new build from scratch. It is a fork of the LNS Den repo with Light Force World branding applied.

---

## 2. Brand & Design

| Property | Value |
|---|---|
| **App name** | Light Force World |
| **Theme** | Light (light background, dark text) |
| **Primary accent** | Gold |
| **Overall feel** | Clean, elevated, warm — the opposite of LNS Den's dark/heavy aesthetic |

### Specific guidance for the agent

- **Background:** White or very light off-white (e.g. `#FAFAF8` or `#FFFFFF`) — not dark
- **Accent color:** Gold — use a rich, warm gold such as `#C9A84C` or `#D4A017`. Apply to buttons, active nav states, highlights, and CTAs
- **Text:** Near-black (e.g. `#111111`) on light backgrounds
- **Cards/surfaces:** Light gray or white with subtle shadow — not dark cards
- **Logo:** A white-on-transparent PNG is required at `artifacts/communitas/public/assets/lns-logo-text.png` (same path as LNS Den). See `FORKING_GUIDE.md` for the ImageMagick conversion command if needed. The logo canvas must be tight to the text — no large transparent padding.

### Theme system
The app has a `ThemeProvider` and supports light/dark modes. Light Force World should default to **light mode**. Set the default theme to `light` in `brand.config.ts`. The `lns_theme` localStorage key controls per-user preference — the default should be light.

---

## 3. Community Details

| Property | Value |
|---|---|
| **Community type** | Coaching company |
| **Members** | Coaching clients and community participants |
| **Purpose** | Coaching content, community engagement, courses, accountability, and direct access to the coaching team |

---

## 4. Pricing / Subscription Tiers

- **Starting price:** $3/month (entry tier)
- Full tier structure to be configured later in the admin panel — build with a single default plan at $3/month to start
- Stripe plan names, descriptions, and feature limits are all set in the admin panel after first boot — the agent does not need to hardcode them

---

## 5. Platform & Features

**iOS + Android + Web** — all three are required.

The feature set is identical to LNS Den. Enable everything:
- Activity feed with posts, reactions, comments
- 1:1 DMs and group messaging with voice notes
- Courses (LMS) with drip content, quizzes, and certificates
- Live streaming
- Member directory
- Member map
- Referral program
- AI agents (post suggestions, welcome agent, moderation)
- Admin portal (full)
- Push notifications (iOS via APNs, Android via Firebase/FCM)
- Stripe web billing + Apple IAP + RevenueCat

Nothing is disabled or skipped relative to LNS Den.

---

## 6. Environment Variables to Request

These must all be set in Replit Secrets before first boot. The agent should prompt the user for any that are missing.

| Secret | Notes |
|---|---|
| `DATABASE_URL` | Provision Replit PostgreSQL first — it auto-populates |
| `SESSION_SECRET` | Generate with `openssl rand -hex 32` |
| `STRIPE_SECRET_KEY` | Light Force World's own Stripe account |
| `VITE_STRIPE_PUBLISHABLE_KEY` | Same Stripe account |
| `STRIPE_WEBHOOK_SECRET` | Set up a webhook endpoint in Stripe dashboard first |
| `STRIPE_CONNECTED_ACCOUNT_ID` | Stripe connected account ID |
| `SENDGRID_API_KEY` | Can reuse existing SendGrid account |
| `ADMIN_EMAIL` | Email for the seeded admin account |
| `ADMIN_PASSWORD` | Password for the seeded admin account |
| `HMS_WEBHOOK_SECRET` | New 100ms room for Light Force World |
| `APNS_KEY` | Apple Developer `.p8` key file contents |
| `APNS_KEY_ID` | 10-character key ID from Apple Developer |
| `APNS_TEAM_ID` | Apple Developer Team ID |
| `APPLE_BUNDLE_ID` | e.g. `com.lightforceworld.app` — must match Xcode + App Store Connect |
| `APNS_PRODUCTION` | `false` to start (sandbox/development) |
| `FIREBASE_SERVICE_ACCOUNT` | Firebase console → Project Settings → Service Accounts → Generate new private key |

**Do NOT set these manually** — they are written automatically by `setupObjectStorage()` after first boot:
- `DEFAULT_OBJECT_STORAGE_BUCKET_ID`
- `PUBLIC_OBJECT_SEARCH_PATHS`
- `PRIVATE_OBJECT_DIR`

---

## 7. First Boot Checklist

Run these in order after secrets are set and both workflows are running:

1. **Push the DB schema:**
   ```bash
   pnpm --filter @workspace/db run push-force
   ```
   The server will auto-seed the admin account from `ADMIN_EMAIL` / `ADMIN_PASSWORD`.

2. **Provision object storage:**
   Run `setupObjectStorage()` in the Replit code-execution sandbox. It provisions the GCS bucket and writes the three storage secrets automatically.

3. **Verify the app loads** — navigate to the web preview, confirm the login page appears with Light Force World branding.

4. **Log in as admin** — use the `ADMIN_EMAIL` / `ADMIN_PASSWORD` credentials.

5. **Configure in the admin panel:**
   - Set community name to **Light Force World**
   - Upload the logo
   - Set accent color to gold
   - Create the $3/month subscription plan
   - Create a new 100ms room and paste the room ID into settings
   - Review feature toggles

---

## 8. Branding Change Locations

The agent should update these specific files for Light Force World branding (all relative to `artifacts/communitas/`):

| File | What to change |
|---|---|
| `src/brand.config.ts` | App name, accent color hex, default theme (`light`), splash background color (use light/white — see note below) |
| `public/assets/lns-logo-text.png` | Replace with Light Force World logo (white-on-transparent PNG) |
| `capacitor.config.ts` | `appId` → e.g. `com.lightforceworld.app`, `appName` → `Light Force World`, splash `backgroundColor` → a light value (e.g. `#FAFAF8`) |
| `index.html` | `<title>` tag |
| `public/manifest.json` | `name`, `short_name` |

> **Splash screen:** Because this is a light-themed app, the Capacitor splash `backgroundColor` should be a light/near-white value. This is the opposite of LNS Den where it was set to near-black (`#111111`) to prevent a white flash. For Light Force World the inverse applies — a white splash color is correct. Ensure `brand.config.ts` and `capacitor.config.ts` use the same color.

---

## 9. iOS Build Notes

When the iOS build is ready:
- Create a new App ID in Apple Developer → Identifiers with the chosen bundle ID
- Create a new app in App Store Connect for Light Force World — fully separate from LNS Den
- Update Xcode: bundle identifier, display name, and signing team
- Build numbers start at **1** — do not carry over LNS Den build numbers
- Document all build history in `artifacts/communitas/resources/MOBILE_BUILD.md`

---

## 10. Key Reminders for the Agent

- Read all docs in `docs/` before writing any code — `00-INITIAL_PROMPT.md` lists the reading order
- The platform code is already built and working. The agent's job is **configuration and branding**, not rebuilding features
- Never use `getApiBaseUrl()` for static assets in `public/` — use root-relative paths (`/assets/...`)
- Use `isNativePlatform` from `src/lib/capacitor.ts` for native detection — never CSS media queries
- If `cap:sync` fails with exit code -1, restart the `communitas: web` workflow first to free memory, then retry
- Fix any bugs in LNS Den first, then cherry-pick into Light Force World — don't patch in isolation

---

*Brief prepared 2026-06-05. Light Force World is a fork of LNS Den. Full feature parity — only branding and configuration differ.*

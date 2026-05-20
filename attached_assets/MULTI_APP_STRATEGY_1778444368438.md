# Multi-App Strategy — Upstream Template + Independent Forks

## The Problem This Solves

As you build community apps for multiple clients, you face a choice:

- **One shared codebase (multi-tenant):** All clients run in the same app, separated by a `tenantId`. Fast to deploy, but clients bleed into each other. One client's outage affects all. App Store submissions are impossible (you can't submit a multi-tenant app under a client's brand). Complexity compounds fast.
- **Completely separate codebases:** Each client is a full copy. Bug fixes have to be applied to every repo manually. You drift in 6 months and have no idea which repo has which features.
- **Upstream template + independent forks (Option C — what we chose):** One canonical template repo that all client apps are forked from. Each fork is its own independent app with its own Replit, its own database, its own App Store listing. Bug fixes and features land in the template first, then are selectively pulled into client forks. Client-specific customizations stay in the fork and never go back to the template.

---

## How It Works

```
github.com/your-org/lns-template  ← Upstream template (this repo)
        |
        |── fork ──▶  github.com/your-org/client-alpha
        |                 Own Replit, DB, App Store listing
        |
        |── fork ──▶  github.com/your-org/client-beta
        |                 Own Replit, DB, App Store listing
        |
        └── fork ──▶  github.com/your-org/client-gamma
                          Own Replit, DB, App Store listing
```

Each client fork:
- Is a full, independent Git repository
- Has its own Replit project (imported from GitHub)
- Has its own PostgreSQL database, secrets, and environment
- Has its own App Store Connect / Google Play Console app record
- Has its own Stripe account or connected account
- Is deployed independently — one client going down never affects others

The template repo (this one) is the **source of truth for shared platform code**. It is never deployed to production itself — it is only the base that forks are created from and synced back to.

---

## What Lives in the Template vs. the Fork

### Template only (never client-specific)
- All platform features: feed, messaging, courses, streaming, billing, admin panel, notifications, LMS, referrals
- Bug fixes, security patches, dependency upgrades
- API server routes and business logic
- Database schema and migrations
- UI components and design system
- `NEW_APP_SETUP.md` — the setup guide itself
- `MULTI_APP_STRATEGY.md` — this document

### Fork only (client-specific, never goes back to template)
- `artifacts/communitas/src/brand.config.ts` — app name, bundle ID, colors, fonts
- `artifacts/communitas/public/assets/lns-logo-text.png` — client logo
- `artifacts/communitas/src/assets/intro-wordmark.png` — client wordmark
- `artifacts/communitas/ios/App/App/Assets.xcassets/` — iOS app icons and splash
- `artifacts/communitas/android/app/src/main/res/mipmap-*/` — Android launcher icons
- `artifacts/communitas/android/app/src/main/res/values/strings.xml` — Android app name / package
- `artifacts/communitas/ios/App/App/Info.plist` — iOS display name
- `artifacts/communitas/public/.well-known/apple-app-site-association` — Team ID, domain
- Any client-specific content, legal text, or feature configuration stored in the database

### Goes both ways (shared code that may need client tweaks)
- `replit.md` — update the production domain and client name, but the architecture notes stay
- `scripts/ios-release.sh` — the domain/URL references may need updating per client
- Feature flags in the admin panel (these are database-level, not code-level)

---

## Creating a New Client App

Follow `NEW_APP_SETUP.md` top to bottom. The abbreviated sequence is:

1. **Fork the template repo** on GitHub into your org under a client-specific name (e.g. `client-brotherhood`, `client-warriors`)
2. **Import the fork** into a new Replit project on the client's Replit account (or your agency account)
3. **Set all secrets** — see Section 2 of `NEW_APP_SETUP.md` for the full list grouped by service
4. **Run first-time setup** in the Shell:
   ```bash
   pnpm install
   pnpm --filter @workspace/db push
   ```
5. **Bootstrap the admin account** — set `ADMIN_EMAIL` + `ADMIN_PASSWORD` secrets, restart the API server, then remove those secrets after first login
6. **Update `brand.config.ts`** — the single branding entry point. Everything else reads from it
7. **Replace native assets** — iOS icons/splash, Android icons/splash, `strings.xml`, `Info.plist`
8. **Configure third-party accounts** — Stripe webhook, 100ms app + room + webhook (with `Authorization: Bearer <HMS_WEBHOOK_SECRET>` custom header), SendGrid sender, R2 bucket
9. **Set `VITE_API_URL`** before every mobile build:
   ```bash
   VITE_API_URL=https://client-domain.com pnpm --filter @workspace/communitas run cap:sync
   ```
10. **Validate** using the checklist in Section 6 of `NEW_APP_SETUP.md` before submitting to the App Store

---

## Keeping Forks in Sync with the Template

When a bug is fixed or a feature is added to the template, client forks can pull it in using Git's standard upstream sync. In each fork's Shell:

```bash
# One-time setup (do this once per fork, after creating it)
git remote add template https://github.com/your-org/lns-template.git

# Pull template changes into the fork
git fetch template
git merge template/main --no-ff -m "chore: sync from template (YYYY-MM-DD)"
```

### Conflict resolution rules
- **Template wins** on: API routes, database schema, UI components, business logic
- **Fork wins** on: `brand.config.ts`, logo/icon assets, `strings.xml`, `Info.plist`, `replit.md` production domain
- When in doubt, keep the template change and re-apply the client customization on top

### How often to sync
- **Security patches and bug fixes:** Pull immediately — don't let forks lag on security
- **New features:** Pull when the client wants them, or do a monthly batch sync
- **Dependency upgrades:** Test in the template first, then roll out to forks one at a time

---

## Sending Improvements Back to the Template

If a fix or improvement is made directly in a client fork (e.g. the new agent discovers and fixes a bug while working on the fork), it should come back to the template so all other forks benefit.

**What to send back:**
- Bug fixes in shared platform code
- Performance improvements
- New generic features that aren't client-specific
- Security patches
- The `exec` fix for SIGTERM signal propagation (example: if the new agent fixed this in a fork, bring it back here)

**What NOT to send back:**
- Client branding, logos, colors
- Client-specific database content
- Business logic specific to one client's rules

**How:**
1. Cherry-pick the relevant commits from the fork into the template
2. Or manually apply the fix to the template and then sync all forks

---

## Managing Multiple Apps as an Agent

When working on a client fork as a Replit agent, orient yourself with these four files in order:

1. **`replit.md`** — architecture, stack, gotchas (should be updated with client-specific domain and app name)
2. **`NEW_APP_SETUP.md`** — complete setup reference
3. **`artifacts/communitas/src/brand.config.ts`** — this client's brand identity
4. **`artifacts/api-server/src/lib/envValidation.ts`** — canonical list of all required env vars

Key things to verify on a cold start in any fork:
- Both workflows running (`artifacts/api-server: API Server` and `artifacts/communitas: web`)
- `GET /api/healthz` returns 200
- `VITE_API_URL` is set to this client's production domain (critical for iOS builds)
- The 100ms webhook has `Authorization: Bearer <HMS_WEBHOOK_SECRET>` configured as a custom header in the 100ms dashboard
- R2 secrets are set if video recording playback is needed

---

## Common Pitfalls Across All Forks

| Pitfall | What happens | Fix |
|---------|-------------|-----|
| `VITE_API_URL` not set on iOS build | iOS app hits the template/old server — video blank, API calls go to wrong app | Always prefix `cap:sync` with `VITE_API_URL=https://client-domain.com` |
| HMS webhook missing `Authorization: Bearer` header | All webhook events rejected — streams never auto-end, recordings never appear | Add custom header in 100ms dashboard: `Authorization: Bearer <HMS_WEBHOOK_SECRET>` |
| R2 secrets missing | Recording playback blank on iOS (web works because it uses a different URL path) | Set all four R2 secrets; check `isR2Configured()` returns true |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` not set before first run | No way into the admin panel on a fresh database | Set both secrets, restart API server, log in, then remove secrets |
| Forgot `pnpm --filter @workspace/db push` | API server crashes on startup — tables don't exist | Run DB push before starting workflows |
| Port orphan after workflow restart | New instance can't bind port — "DIDNT_OPEN_A_PORT" | Use `exec` in npm dev scripts so SIGTERM reaches Node/Vite directly |
| Syncing from template overwrites client `brand.config.ts` | Client branding lost | Restore `brand.config.ts` from git after merge; it's the one file you always keep from the fork |

---

## Apple App Store — One App Per Client

Each client fork is submitted as a completely separate app under either:
- The client's own Apple Developer account (they own it), or
- Your agency account with the client as a team member (you manage it)

Each requires its own:
- App ID (`com.clientname.appname`) — set in `brand.config.ts`
- Provisioning profile
- App Store Connect record
- Associated Domains entry pointing to the client's domain
- Team ID in `public/.well-known/apple-app-site-association`

There is no "one submission covers all clients." Each is independent.

---

## Summary

| Question | Answer |
|----------|--------|
| Where does platform code live? | Template repo (this one) |
| Where does client branding live? | Client fork only |
| How do clients get bug fixes? | `git merge template/main` in the fork |
| Can clients share a database? | No — each fork has its own |
| Can clients share a Stripe account? | Yes — via Stripe connected accounts, but each has its own webhook endpoint |
| Can two clients share one App Store listing? | No — each is a separate app record |
| What's the first file to read in any fork? | `replit.md`, then `NEW_APP_SETUP.md` |
| What's the one file that defines a client's identity? | `artifacts/communitas/src/brand.config.ts` |

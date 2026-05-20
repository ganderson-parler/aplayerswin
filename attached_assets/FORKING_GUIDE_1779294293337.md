# Forking Guide — Creating a New Community App

This guide explains how to spin up a new community app (e.g., "The Den") from the LNS-Brotherhood codebase, and how to pull platform-level bug fixes from the upstream repo into downstream community apps.

---

## Architecture Overview

```
LNS-Brotherhood (upstream "platform" repo)
    │
    ├── Bug fixes, platform improvements → pushed here first
    │
    ├── LNS-Den (downstream community repo)
    ├── LNS-[Community3] (downstream community repo)
    └── LNS-[Community4] (downstream community repo)
```

Each community app is an independent Replit project with its own database, Stripe account, domain, and branding. The platform code (feed, messaging, courses, billing, streaming, etc.) is shared and flows downstream via `git`.

---

## Step 1 — Create the New GitHub Repo

Do **not** use GitHub's Fork button. Fork creates a permanent linked relationship that complicates pull requests and visibility. Instead, clone and re-push:

```bash
# On your Mac
git clone https://github.com/ganderson-parler/LNS-Brotherhood.git LNS-Den
cd LNS-Den

# Remove the brotherhood origin and point to the new repo
git remote remove origin
git remote add origin https://github.com/ganderson-parler/LNS-Den.git

# Add the brotherhood repo as "upstream" so you can pull fixes later
git remote add upstream https://github.com/ganderson-parler/LNS-Brotherhood.git

# Push the clean starting state to the new repo
git push -u origin main
```

Verify your remotes look like this:
```
origin    https://github.com/ganderson-parler/LNS-Den.git (fetch/push)
upstream  https://github.com/ganderson-parler/LNS-Brotherhood.git (fetch)
```

---

## Step 2 — Create the New Replit Project

1. Go to [replit.com](https://replit.com) and create a new project
2. Choose "Import from GitHub" and connect it to the new `LNS-Den` repo
3. Replit will scaffold the project and start the artifact workflows automatically

**Do not let the agent add any custom workflows.** The `.replit` file already has the correct config. Read the `⚠️ Replit Setup` section in `00-INITIAL_PROMPT.md` before the agent writes a single line.

---

## Step 3 — Community-Specific Configuration

These are the only things that change per community. Everything else stays identical to the upstream.

### Environment Variables / Secrets (set in Replit Secrets)

| Secret | Description |
|--------|-------------|
| `DATABASE_URL` | Replit-managed PostgreSQL for this community |
| `SESSION_SECRET` | New random string — generate with `openssl rand -hex 32` |
| `STRIPE_SECRET_KEY` | Stripe secret key for this community's Stripe account |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook secret for this community |
| `STRIPE_CONNECTED_ACCOUNT_ID` | Stripe connected account ID |
| `VITE_STRIPE_PUBLISHABLE_KEY` | Stripe publishable key |
| `SENDGRID_API_KEY` | SendGrid key (can share or use separate) |
| `ADMIN_EMAIL` | Email for the seeded admin account |
| `ADMIN_PASSWORD` | Password for the seeded admin account |
| `HMS_WEBHOOK_SECRET` | 100ms webhook secret for this community's room |

### App Settings (set in the admin panel after first boot)

- Community name, logo, accent color
- 100ms room ID (create a new room in the 100ms dashboard)
- Subscription plan names and pricing
- Feature toggles

### What Does NOT Change

- All platform code (`artifacts/api-server/src/`, `artifacts/communitas/src/`)
- Database schema (`lib/db/src/schema/`)
- `.replit` workflow and ports config
- `replit.md` (copy it, it applies to all deployments)

---

## Step 4 — First Boot

Run the DB push to create the schema on the new database:

```bash
pnpm --filter @workspace/db run push-force
```

The server will auto-seed the admin user from `ADMIN_EMAIL` / `ADMIN_PASSWORD` on first start.

---

## Pulling Platform Updates Downstream

When a bug is fixed or a feature is added to LNS-Brotherhood, push it to downstream community repos using one of two methods:

### Method A — Cherry-pick (recommended for targeted fixes)

```bash
# In the downstream repo (e.g., LNS-Den), on your Mac
git fetch upstream
git cherry-pick <commit-hash>
git push origin main
```

Use this for specific bug fixes where you don't want to pull in unrelated changes.

### Method B — Merge (for bulk sync)

```bash
# In the downstream repo
git fetch upstream
git merge upstream/main
git push origin main
```

Use this when the upstream is well ahead and you want to catch up with everything.

### After pulling updates into the downstream repo

1. Push to GitHub from the downstream repo
2. Pull into Replit: `git pull` in the Replit shell
3. Run `pnpm --filter @workspace/db run push-force` if any schema files changed
4. Restart the API Server workflow if needed

---

## Workflow for Bug Fixes

Always fix bugs in **LNS-Brotherhood first**, then pull downstream. Never fix a bug directly in a downstream repo — it will be overwritten the next time you merge from upstream.

```
Fix bug in LNS-Brotherhood
    → Test in LNS-Brotherhood
    → Push to GitHub (LNS-Brotherhood)
    → Cherry-pick or merge into LNS-Den
    → Cherry-pick or merge into LNS-[Community3]
    → etc.
```

---

## Replit Shell Git Auth

Replit uses a GitHub token stored in the `GITHUB_TOKEN` secret for git operations. If you ever see `Authentication failed` when pushing from Replit shell, run:

```bash
git config --global credential.helper '!f() { echo "username=x-access-token"; echo "password='"${GITHUB_TOKEN}"'"; }; f'
```

This wires the stored token into git's credential helper. You only need to do this once per Replit workspace.

---

## Common Gotchas

- **Never run `git push --force` from Replit** — the platform blocks it for good reason. If branches diverge, use `git pull -X theirs --no-rebase && GIT_EDITOR=true git pull --no-rebase` as described in `replit.md`.
- **`project.pbxproj` conflicts** — this iOS build file conflicts whenever both sides changed the build number. Resolve by always keeping the higher build number. See `replit.md` TestFlight section for the correct sync order.
- **Schema changes** — always run `pnpm --filter @workspace/db run push-force` after pulling upstream if any `lib/db/src/schema/` files changed.
- **Stripe keys** — each community must have its own Stripe account (or at minimum its own connected account). Never share live keys between communities.

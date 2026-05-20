#!/bin/bash
set -e
pnpm install --frozen-lockfile
pnpm --filter db run push-force

# Mirror Replit `main` to the GitHub LNS-Brotherhood repo so the user's Mac
# can `git pull` and rebuild Capacitor without the OAuth-scope dance.
# Replit's built-in OAuth lacks `workflow` scope and silently no-ops on pushes
# that touch any `.github/workflows/*` file; using a fine-grained PAT scoped
# only to Contents=read/write avoids that and is the canonical sync path.
# Failure is non-fatal — the merge has already succeeded locally and the
# user can always run `scripts/push-to-github.sh` manually.
if [ -n "${GITHUB_TOKEN:-}" ]; then
  echo "[post-merge] Pushing main → github.com/ganderson-parler/LNS-Brotherhood"
  git push "https://x-access-token:${GITHUB_TOKEN}@github.com/ganderson-parler/LNS-Brotherhood.git" HEAD:main 2>&1 \
    | sed "s|${GITHUB_TOKEN}|***|g" \
    || echo "[post-merge] GitHub push failed (non-fatal); use scripts/push-to-github.sh to retry"
else
  echo "[post-merge] GITHUB_TOKEN not set — skipping GitHub mirror push"
fi

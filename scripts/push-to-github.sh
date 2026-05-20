#!/bin/bash
# Manual GitHub mirror push. Same logic as the auto-push in post-merge.sh,
# but invokable on demand (e.g. after a Replit checkpoint that didn't trigger
# post-merge, or if the auto-push failed and you want to retry).
#
# Requires: GITHUB_TOKEN env var (fine-grained PAT scoped to LNS-Brotherhood
# with Contents = Read & Write).
set -e

if [ -z "${GITHUB_TOKEN:-}" ]; then
  echo "ERROR: GITHUB_TOKEN is not set. Add it via Replit Secrets." >&2
  exit 1
fi

echo "Pushing $(git rev-parse --short HEAD) → github.com/ganderson-parler/LNS-Brotherhood:main"
git push "https://x-access-token:${GITHUB_TOKEN}@github.com/ganderson-parler/LNS-Brotherhood.git" HEAD:main 2>&1 \
  | sed "s|${GITHUB_TOKEN}|***|g"

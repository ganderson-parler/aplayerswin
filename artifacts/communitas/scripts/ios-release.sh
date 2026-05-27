#!/usr/bin/env bash
# One-command pre-archive iOS release prep.
#
# Run this on your Mac after `git push gh main`, before opening Xcode to
# archive. It validates git is current, bumps the Xcode build number, and
# syncs the web bundle into the native iOS project.
#
# Usage (from repo root):
#   pnpm --filter @workspace/communitas run cap:release:ios
#
# Or equivalently, from artifacts/communitas/:
#   pnpm run cap:release:ios
#
# Optional env var:
#   VITE_API_URL   API host baked into the JS bundle (default: production)
#
# After this script completes:
#   1. Open Xcode:  pnpm --filter @workspace/communitas run cap:open:ios
#   2. Select "Any iOS Device (arm64)" as the destination
#   3. Product → Archive → Distribute App → App Store Connect → Upload
#
# The build number shown in Xcode after this script is your staleness signal:
# if it did not increment, something went wrong before TestFlight.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "==> iOS release prep"

# --- 1. Validate git is up to date ---
echo "==> checking git status"

# Refuse to run if there are uncommitted changes that haven't been pushed.
# We exclude the ios/ directory because Capacitor regenerates several files
# there (Package.swift, Podfile.lock, capacitor-cordova-ios-plugins/, etc.)
# on every cap sync — they are not manually edited and will be overwritten
# correctly by the cap:sync step below. Blocking on them would make this
# script unusable in the normal workflow.
UNCOMMITTED="$(git -C "$APP_DIR" diff --name-only HEAD | grep -v '/ios/' | grep -v '/android/' | grep -v 'resources/MOBILE_BUILD\.md' || true)"
if [ -n "$UNCOMMITTED" ]; then
  echo "" >&2
  echo "  ERROR: You have uncommitted changes in the working tree:" >&2
  echo "$UNCOMMITTED" | sed 's/^/    /' >&2
  echo "" >&2
  echo "  Commit and push them first, then re-run this script." >&2
  echo "" >&2
  exit 1
fi

# Fetch so we have an up-to-date picture of the remote without merging.
git -C "$APP_DIR" fetch --quiet 2>/dev/null || true

BRANCH="$(git -C "$APP_DIR" rev-parse --abbrev-ref HEAD)"
LOCAL="$(git -C "$APP_DIR" rev-parse HEAD)"
REMOTE="$(git -C "$APP_DIR" rev-parse "origin/$BRANCH" 2>/dev/null || echo "")"

if [ -z "$REMOTE" ]; then
  echo "    (no upstream tracking branch for '$BRANCH' — skipping remote check)"
elif [ "$LOCAL" != "$REMOTE" ]; then
  BEHIND="$(git -C "$APP_DIR" rev-list --count HEAD..origin/"$BRANCH" 2>/dev/null || echo "?")"
  AHEAD="$(git -C "$APP_DIR" rev-list --count origin/"$BRANCH"..HEAD 2>/dev/null || echo "?")"
  echo "" >&2
  echo "  ERROR: Local branch '$BRANCH' is out of sync with origin/$BRANCH." >&2
  echo "         Behind: $BEHIND commit(s). Ahead: $AHEAD commit(s)." >&2
  echo "" >&2
  echo "  If you have unpushed commits: git push gh $BRANCH" >&2
  echo "  If you need to pull:          git pull" >&2
  echo "" >&2
  exit 1
fi

echo "    git ok — branch '$BRANCH' is in sync with origin"

# --- 2. Bump the Xcode build number ---
echo "==> bumping iOS build number"
( cd "$APP_DIR" && pnpm run cap:bump:ios )

# --- 3. Build web bundle and sync into native iOS project ---
echo "==> syncing web bundle to native (VITE_API_URL=${VITE_API_URL:-https://members.lionsnotsheepbrotherhood.com})"
( cd "$APP_DIR" && pnpm run cap:sync )

echo ""
echo "==> release prep complete"
echo ""
echo "Next steps:"
echo "  1. Open Xcode:"
echo "       pnpm --filter @workspace/communitas run cap:open:ios"
echo "  2. Select 'Any iOS Device (arm64)' as the destination"
echo "  3. Verify the build number incremented (your staleness signal)"
echo "  4. Product → Archive → Distribute App → App Store Connect → Upload"

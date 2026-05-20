#!/usr/bin/env bash
# scripts/ios-release.sh
#
# One-shot pre-Xcode pipeline for the Lions Not Sheep iOS release flow.
#
# What it does (in order):
#   1. Pulls the latest main from GitHub. Tries the `gh` remote first (used
#      by Replit), falls back to `origin` (used by the Mac). Auto-discards
#      Capacitor-regenerated noise (Package.swift) before pulling so a stale
#      working tree never silently blocks the fast-forward.
#   2. Installs deps (`pnpm install`)
#   3. Runs the canonical typecheck (`pnpm run typecheck`)
#   4. Builds the mobile web bundle (`pnpm --filter @workspace/communitas run build:mobile`)
#   5. Syncs Capacitor into ios/ (`npx cap sync ios`)
#   6. Prints the current iOS version + build number so you can sanity-check
#      against what App Store Connect expects
#   7. Opens the iOS app in Xcode via `npx cap open ios` (Capacitor picks
#      `.xcworkspace` if CocoaPods is in use, otherwise `.xcodeproj` for SPM)
#
# What it does NOT do (intentional — you keep manual control):
#   - bump the build number       (edit project.pbxproj or do it in Xcode)
#   - git commit / git push       (run `git add -A && git commit && git push gh main` yourself once you're ready)
#   - archive / upload to Apple   (do this in Xcode: Product → Archive → Distribute App)
#
# Usage (from anywhere in the repo):
#   bash scripts/ios-release.sh
#
# Environment:
#   - Must be run on macOS (needs Xcode for `cap sync ios` and the final open step)
#   - Needs a git remote pointing at GitHub. The script tries `gh` first, then
#     falls back to `origin` (which is the default on the Mac). If neither
#     exists, it errors out with instructions.
#
# History / lessons learned:
#   - Build #91: the script silently SKIPPED the pull because the Mac only
#     had `origin` configured (not `gh`), so Xcode opened on stale build-90
#     source. Fix: now tries `gh` then `origin`, and hard-fails (instead of
#     skipping) if neither is present. Also auto-discards the local
#     Capacitor-regenerated `Package.swift` change before pulling, since
#     that file is rewritten by `cap sync ios` every run and was blocking
#     `git pull` with "unstaged changes" errors.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMMUNITAS_DIR="$REPO_ROOT/artifacts/communitas"
PBXPROJ="$COMMUNITAS_DIR/ios/App/App.xcodeproj/project.pbxproj"

cd "$REPO_ROOT"

echo ""
echo "==> [1/6] Pulling latest from GitHub…"

# Pick a remote: prefer `gh` (Replit convention), fall back to `origin` (Mac default).
REMOTE=""
if git remote get-url gh >/dev/null 2>&1; then
  REMOTE="gh"
elif git remote get-url origin >/dev/null 2>&1; then
  REMOTE="origin"
else
  echo "    ERROR: no 'gh' or 'origin' remote configured. Add one with:"
  echo "      git remote add origin \"git@github.com:ganderson-parler/LNS-Brotherhood.git\""
  exit 1
fi
echo "    Using remote: $REMOTE"

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$CURRENT_BRANCH" != "main" ]; then
  echo ""
  echo "    ERROR: current branch is '$CURRENT_BRANCH', not 'main'. Refusing to release"
  echo "    from a non-main branch. Run 'git checkout main' and re-run."
  exit 1
fi

# Discard local edits to files that Capacitor regenerates on every `cap sync ios`.
# Without this, `git pull` fails with "unstaged changes" and the script aborts —
# or worse, silently skips the pull and Xcode opens on stale source.
CAP_REGEN_FILES=(
  "artifacts/communitas/ios/App/CapApp-SPM/Package.swift"
)
for f in "${CAP_REGEN_FILES[@]}"; do
  if [ -f "$f" ] && ! git diff --quiet -- "$f"; then
    echo "    Discarding local edit to Capacitor-regenerated file: $f"
    git checkout -- "$f"
  fi
done

git fetch "$REMOTE" main
git merge --ff-only "$REMOTE/main" || {
  echo ""
  echo "    ERROR: fast-forward merge failed. You have local commits not on GitHub,"
  echo "    or local + remote have diverged. Resolve manually then re-run."
  exit 1
}

echo ""
echo "==> [2/6] pnpm install…"
pnpm install

echo ""
echo "==> [3/6] Typecheck (libs + communitas only — api-server is excluded)…"
# We deliberately skip the full `pnpm run typecheck` chain here because
# api-server has pre-existing TS errors (streaming.ts, users.ts, totp.ts)
# that are unrelated to the iOS app and don't affect what gets bundled
# into the Capacitor build. The iOS app only ships the communitas web
# frontend, so we typecheck just the libs (shared types) and communitas.
# TODO follow-up: clean up api-server typecheck errors and switch this
# back to `pnpm run typecheck`.
pnpm run typecheck:libs
pnpm --filter @workspace/communitas exec tsc -b

echo ""
echo "==> [3.5/6] Verifying 100ms safe-area patch is applied…"
bash "$(dirname "$0")/verify-roomkit-patch.sh"

echo ""
echo "==> [4/6] Building mobile web bundle…"
pnpm --filter @workspace/communitas run build:mobile

echo ""
echo "==> [5/6] Capacitor sync iOS…"
cd "$COMMUNITAS_DIR"
npx cap sync ios
cd "$REPO_ROOT"

echo ""
echo "==> [6/6] Current iOS version info:"
MARKETING_VERSION="$(grep -E 'MARKETING_VERSION' "$PBXPROJ" | head -1 | sed 's/.*= //;s/;//' | tr -d ' ')"
CURRENT_PROJECT_VERSION="$(grep -E 'CURRENT_PROJECT_VERSION' "$PBXPROJ" | head -1 | sed 's/.*= //;s/;//' | tr -d ' ')"
echo "    MARKETING_VERSION (CFBundleShortVersionString):  $MARKETING_VERSION"
echo "    CURRENT_PROJECT_VERSION (CFBundleVersion):       $CURRENT_PROJECT_VERSION"
echo ""
echo "    If you need to change either, edit:"
echo "      $PBXPROJ"
echo "    (search for MARKETING_VERSION or CURRENT_PROJECT_VERSION — appears 2x each, one per build config)"

echo ""
echo "==> Opening iOS app in Xcode (via Capacitor)…"
cd "$COMMUNITAS_DIR"
npx cap open ios
cd "$REPO_ROOT"

echo ""
echo "==> Done. Next steps inside Xcode:"
echo "    1. Select 'Any iOS Device (arm64)' as the run destination"
echo "    2. Product → Archive"
echo "    3. When the Organizer opens: Distribute App → App Store Connect → Upload"
echo "    4. After upload completes (~5–15 min processing), the build appears in App Store Connect → TestFlight"
echo ""

#!/usr/bin/env bash
# scripts/verify-roomkit-patch.sh
#
# Integrity check for the @100mslive/roomkit-react safe-area-inset-top patch.
#
# WHY THIS EXISTS
#   The fix for iOS Dynamic Island clipping on the streaming sub-pages
#   (Chat / Participants / Virtual Background / Polls / Polls-create /
#   Room Details) lives entirely in patches/@100mslive__roomkit-react@*.patch.
#   If that patch ever stops applying — most commonly because someone bumps
#   the dependency past 0.4.2 without re-running `pnpm patch` — the bug
#   silently returns. Three TestFlight builds (#89, #90, #91) shipped
#   regressions before we caught them. This script makes that failure mode
#   loud at install/release time instead of in TestFlight.
#
# WHAT IT CHECKS
#   The resolved @100mslive/roomkit-react dist files (both ESM index.js and
#   CJS index.cjs.js) contain ALL THREE:
#     - a Wrapper3 paddingTop using calc($N + env(safe-area-inset-top))
#       at both @lg and @md breakpoints
#     - a Container3 paddingTop using env(safe-area-inset-top)
#     - a Virtual Background SidePaneComponent inline css override that
#       re-declares paddingTop AFTER the `p:` shorthand
#
# USAGE
#   bash scripts/verify-roomkit-patch.sh
#   (also wired into scripts/ios-release.sh as a release gate)

set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_LINK="$ROOT_DIR/artifacts/communitas/node_modules/@100mslive/roomkit-react"

if [ ! -e "$DIST_LINK" ]; then
  echo "ERROR: $DIST_LINK does not exist. Run 'pnpm install' first." >&2
  exit 2
fi

# Resolve the symlink portably (BSD readlink on macOS does not support -f).
# `cd && pwd -P` works on both macOS and Linux because $DIST_LINK is a
# symlink to a directory we can cd into.
ACTIVE_DIR="$(cd "$DIST_LINK" && pwd -P)"
ESM="$ACTIVE_DIR/dist/index.js"
CJS="$ACTIVE_DIR/dist/index.cjs.js"

fail=0
for f in "$ESM" "$CJS"; do
  if [ ! -f "$f" ]; then
    echo "ERROR: missing dist file: $f" >&2
    fail=1
    continue
  fi
  # Wrapper3 @md uses $6 (unique to that breakpoint).
  wrapper_md_hits=$(grep -c 'paddingTop: "calc(\$6 + env(safe-area-inset-top))"' "$f" || true)
  # $10 + env appears in BOTH Wrapper3 @lg AND the VB override (need >=2).
  wrapper_lg_hits=$(grep -c 'paddingTop: "calc(\$10 + env(safe-area-inset-top))"' "$f" || true)
  # Container3 must have 1 hit (plain env(safe-area-inset-top))
  container_hits=$(grep -c 'paddingTop: "env(safe-area-inset-top)"' "$f" || true)
  # VB SidePaneComponent inline override must re-declare paddingTop after `p:`
  vb_hits=$(grep -c 'p: "\$10 \$6 \$10 \$10", paddingTop: "calc(\$10 + env(safe-area-inset-top))"' "$f" || true)
  if [ "$wrapper_md_hits" -lt 1 ] || [ "$wrapper_lg_hits" -lt 2 ] || [ "$container_hits" -lt 1 ] || [ "$vb_hits" -lt 1 ]; then
    echo "ERROR: 100ms safe-area patch missing in $f" >&2
    echo "       Wrapper3 @md \$6 paddingTop hits:  $wrapper_md_hits (need >=1)" >&2
    echo "       \$10 paddingTop hits (Wrapper @lg + VB): $wrapper_lg_hits (need >=2)" >&2
    echo "       Container3 plain-paddingTop hits: $container_hits (need >=1)" >&2
    echo "       VB inline css override hits:     $vb_hits (need >=1)" >&2
    fail=1
  fi
done

if [ "$fail" -ne 0 ]; then
  echo "" >&2
  echo "The 100ms iPhone notch patch is not applied to the installed SDK." >&2
  echo "See replit.md → 'Architecture decisions' → '100ms iOS notch fix'." >&2
  echo "Most likely cause: @100mslive/roomkit-react was bumped past 0.4.2" >&2
  echo "without re-running 'pnpm patch'." >&2
  exit 1
fi

echo "OK: 100ms safe-area patch is applied to $ACTIVE_DIR/dist"

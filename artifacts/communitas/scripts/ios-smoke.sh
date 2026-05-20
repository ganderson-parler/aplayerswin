#!/usr/bin/env bash
# iOS pre-TestFlight smoke test runner (task-100).
#
# Builds the Capacitor iOS app for the simulator, installs it on a booted
# iPhone, and drives the Maestro smoke flow against it. Run this before
# every Archive → TestFlight upload.
#
# Usage:
#   pnpm --filter @workspace/communitas run cap:smoke:ios
#
# Optional env vars:
#   SIMULATOR        Simulator device name (default: "iPhone 15")
#   API_URL          API host the app should hit (default: staging)
#   SKIP_BUILD=1     Skip cap:sync + xcodebuild and reuse the last .app
#   SKIP_SEED=1      Skip the API seed call (assume DB is already seeded)
#   SKIP_AUDIO_TEST=1 Skip the AudioSessionSmokeTests xctest step
#                    (escape hatch for local debugging only — production
#                    pre-TestFlight runs MUST keep this enabled)
#
# Requirements:
#   - macOS with Xcode + command line tools
#   - Maestro CLI:   curl -Ls "https://get.maestro.mobile.dev" | bash
#   - The api-server reachable at $API_URL with the standard seed
#     (admin@lionsnotsheep.com / sarah@example.com / member123!)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
IOS_DIR="$APP_DIR/ios/App"
AUDIO_TEST_DIR="$APP_DIR/ios/AudioSessionSmokeTests"
FLOW="$APP_DIR/maestro/smoke.yaml"

SIMULATOR="${SIMULATOR:-iPhone 15}"
# Default to a local api-server. Pre-TestFlight smoke runs should NEVER hit
# production by default — production must be an explicit, deliberate choice.
API_URL="${API_URL:-http://localhost:5000}"

# Refuse to run the seed step against the production host unless the operator
# has very explicitly opted in. Even then, the seed script has its own
# NODE_ENV/ALLOW_SMOKE_SEED guards.
if [ -z "${SKIP_SEED:-}" ] && [[ "$API_URL" == *"members.lionsnotsheepbrotherhood.com"* ]]; then
  if [ "${SMOKE_ALLOW_PROD:-}" != "1" ]; then
    echo "Refusing to seed smoke fixtures against the production API ($API_URL)." >&2
    echo "Use a local or staging API_URL, or set SKIP_SEED=1 to skip seeding," >&2
    echo "or set SMOKE_ALLOW_PROD=1 to acknowledge the risk." >&2
    exit 1
  fi
fi
APP_ID="com.lionsnotsheep.brotherhood"
SCHEME="App"
CONFIGURATION="Debug"
DERIVED="$IOS_DIR/build-smoke"

echo "==> iOS smoke test"
echo "    simulator: $SIMULATOR"
echo "    api url:   $API_URL"

command -v xcodebuild >/dev/null || { echo "xcodebuild not found — install Xcode."; exit 1; }
command -v maestro    >/dev/null || { echo "maestro not found — install with: curl -Ls https://get.maestro.mobile.dev | bash"; exit 1; }

# --- 1. Boot simulator ---
echo "==> booting simulator"
DEVICE_ID="$(xcrun simctl list devices available -j | /usr/bin/python3 -c "
import json, sys
data = json.load(sys.stdin)
name = '$SIMULATOR'
for runtime, devices in data['devices'].items():
    for d in devices:
        if d['name'] == name:
            print(d['udid'])
            sys.exit(0)
sys.exit('No simulator named ' + name)
")"
xcrun simctl boot "$DEVICE_ID" 2>/dev/null || true
open -a Simulator

# --- 2. Build web bundle + sync to native ---
if [ -z "${SKIP_BUILD:-}" ]; then
  echo "==> building web bundle for $API_URL"
  ( cd "$APP_DIR" && VITE_API_URL="$API_URL" pnpm run cap:sync )

  echo "==> compiling iOS app for simulator"
  xcodebuild \
    -project "$IOS_DIR/App.xcodeproj" \
    -scheme "$SCHEME" \
    -configuration "$CONFIGURATION" \
    -destination "platform=iOS Simulator,id=$DEVICE_ID" \
    -derivedDataPath "$DERIVED" \
    -quiet \
    build
fi

APP_BUNDLE="$(/bin/ls -1dt "$DERIVED/Build/Products/$CONFIGURATION-iphonesimulator/$SCHEME.app" 2>/dev/null | head -n1)"
if [ -z "$APP_BUNDLE" ] || [ ! -d "$APP_BUNDLE" ]; then
  echo "Could not find built .app bundle under $DERIVED" >&2
  exit 1
fi

echo "==> installing $APP_BUNDLE"
xcrun simctl install "$DEVICE_ID" "$APP_BUNDLE"

# --- 2b. AudioSessionSmokeTests (xctest) ---
# Guards the contract behind LNSVoiceRecorderPlugin: after every
# record / stop / cancel cycle the global AVAudioSession.category MUST
# be `.playback`. If it regresses, voice notes silently route to the
# ear receiver at zero volume — exactly the bug the new native
# recorder was built to prevent (see task #188 for the historical
# workaround). Run BEFORE the Maestro flow so a regression fails the
# smoke build before any UI work runs.
if [ -z "${SKIP_AUDIO_TEST:-}" ]; then
  echo "==> running AudioSessionSmokeTests on $SIMULATOR"

  # The vendored copy of LNSAudioSession.swift inside the test package
  # MUST stay byte-identical to the real plugin's copy, otherwise the
  # tests would silently validate a stale contract. Diff first; fail
  # loud and skip the actual test run if they have drifted.
  PLUGIN_AUDIO_SESSION="$IOS_DIR/CapApp-SPM/Sources/CapApp-SPM/LNSAudioSession.swift"
  VENDOR_AUDIO_SESSION="$AUDIO_TEST_DIR/Sources/LNSAudioSessionVendor/LNSAudioSession.swift"
  if ! diff -u "$PLUGIN_AUDIO_SESSION" "$VENDOR_AUDIO_SESSION" >/dev/null; then
    echo "LNSAudioSession.swift has drifted between the plugin and the test vendor copy:" >&2
    diff -u "$PLUGIN_AUDIO_SESSION" "$VENDOR_AUDIO_SESSION" >&2 || true
    echo "Re-copy the plugin file over the vendor copy (or vice versa) and re-run." >&2
    exit 1
  fi

  ( cd "$AUDIO_TEST_DIR" && \
    xcodebuild test \
      -scheme AudioSessionSmokeTests \
      -destination "platform=iOS Simulator,id=$DEVICE_ID" \
      -derivedDataPath "$AUDIO_TEST_DIR/build" \
      -quiet )
fi

# --- 3. Ensure the smoke-only fixtures exist in the API's database ---
# We run the local idempotent seed script directly against $DATABASE_URL
# rather than exposing a seed HTTP route. The script ONLY writes to
# dedicated `*@lionsnotsheep.test` accounts (RFC 2606 reserved TLD) so it
# can never overwrite a real user. It also refuses to run unless
# NODE_ENV != production AND ALLOW_SMOKE_SEED=1.
if [ -z "${SKIP_SEED:-}" ]; then
  if [ -z "${DATABASE_URL:-}" ]; then
    echo "    DATABASE_URL not set — skipping seed step." >&2
    echo "    Set DATABASE_URL to the api-server's database, or pass SKIP_SEED=1." >&2
    exit 1
  fi
  echo "==> ensuring smoke fixtures (smoke-admin, smoke-member, smoke DM)"
  ( cd "$APP_DIR/../.." && \
    NODE_ENV="${NODE_ENV:-development}" \
    ALLOW_SMOKE_SEED=1 \
    pnpm --filter @workspace/db run seed:smoke )
fi

# --- 4. Run Maestro flow ---
echo "==> running Maestro flow: $FLOW"
maestro --device "$DEVICE_ID" test "$FLOW"

echo "==> smoke test PASSED"

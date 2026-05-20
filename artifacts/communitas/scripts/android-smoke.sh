#!/usr/bin/env bash
# Android pre-Play-Store smoke test runner (task-103).
#
# Builds the Capacitor Android app for the emulator, installs it on a booted
# AVD, and drives the same Maestro smoke flow (cross-platform) used by the
# iOS runner. Run this before every Play Store internal-testing upload.
#
# Usage:
#   pnpm --filter @workspace/communitas run cap:smoke:android
#
# Optional env vars:
#   EMULATOR         AVD device name (default: first AVD reported by `emulator -list-avds`)
#   API_URL          API host the app should hit (default: http://10.0.2.2:5000,
#                    which is how the Android emulator reaches the host's localhost)
#   SKIP_BUILD=1     Skip cap:sync + gradle assembleDebug and reuse the last APK
#   SKIP_SEED=1      Skip the API seed call (assume DB is already seeded)
#   SKIP_EMULATOR=1  Don't boot a new emulator (use whichever device adb already sees)
#
# Requirements:
#   - Android Studio + SDK with at least one AVD created
#   - $ANDROID_HOME (or $ANDROID_SDK_ROOT) pointing at the SDK,
#     with platform-tools (adb) and emulator on PATH (or under $ANDROID_HOME/{platform-tools,emulator})
#   - Maestro CLI:   curl -Ls "https://get.maestro.mobile.dev" | bash
#   - The api-server reachable at $API_URL with the standard smoke seed
#     (smoke-admin@lionsnotsheep.test / smoke-member@lionsnotsheep.test)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ANDROID_DIR="$APP_DIR/android"
FLOW="$APP_DIR/maestro/smoke.yaml"

# 10.0.2.2 is the Android emulator's special alias for the host machine's
# loopback interface — the equivalent of localhost from inside the emulator.
# Pre-Play smoke runs should NEVER hit production by default.
API_URL="${API_URL:-http://10.0.2.2:5000}"
APP_ID="com.lionsnotsheep.brotherhood"

# Refuse to run the seed step against production unless the operator has very
# explicitly opted in. Mirrors the iOS runner's guard.
if [ -z "${SKIP_SEED:-}" ] && [[ "$API_URL" == *"members.lionsnotsheepbrotherhood.com"* ]]; then
  if [ "${SMOKE_ALLOW_PROD:-}" != "1" ]; then
    echo "Refusing to seed smoke fixtures against the production API ($API_URL)." >&2
    echo "Use a local or staging API_URL, or set SKIP_SEED=1 to skip seeding," >&2
    echo "or set SMOKE_ALLOW_PROD=1 to acknowledge the risk." >&2
    exit 1
  fi
fi

# Resolve the SDK root (support both ANDROID_HOME and ANDROID_SDK_ROOT).
SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$SDK_ROOT" ]; then
  echo "ANDROID_HOME (or ANDROID_SDK_ROOT) is not set — install the Android SDK." >&2
  exit 1
fi
ADB="$(command -v adb || echo "$SDK_ROOT/platform-tools/adb")"
EMULATOR_BIN="$(command -v emulator || echo "$SDK_ROOT/emulator/emulator")"

[ -x "$ADB" ] || { echo "adb not found (looked in PATH and $SDK_ROOT/platform-tools)"; exit 1; }
[ -x "$EMULATOR_BIN" ] || { echo "emulator not found (looked in PATH and $SDK_ROOT/emulator)"; exit 1; }
command -v maestro >/dev/null || { echo "maestro not found — install with: curl -Ls https://get.maestro.mobile.dev | bash"; exit 1; }

# Confirm the Android native project has actually been added — otherwise the
# Gradle step would fail much later with a confusing error. New clones need
# `pnpm --filter @workspace/communitas run cap:add:android` first.
if [ ! -x "$ANDROID_DIR/gradlew" ]; then
  echo "Android native project not found at $ANDROID_DIR (no gradlew)." >&2
  echo "Run \`pnpm --filter @workspace/communitas run cap:add:android\` first." >&2
  exit 1
fi

# Pick an AVD if the caller didn't name one.
if [ -z "${EMULATOR:-}" ]; then
  EMULATOR="$("$EMULATOR_BIN" -list-avds | head -n1 || true)"
  if [ -z "$EMULATOR" ]; then
    echo "No AVDs found. Create one in Android Studio (Tools → Device Manager) first." >&2
    exit 1
  fi
fi

echo "==> Android smoke test"
echo "    emulator: $EMULATOR"
echo "    api url:  $API_URL"

# --- 1. Boot emulator ---
if [ -z "${SKIP_EMULATOR:-}" ]; then
  if ! "$ADB" devices | awk 'NR>1 && /emulator-/ && /\tdevice$/ {found=1} END {exit !found}'; then
    echo "==> booting emulator $EMULATOR"
    # Background the emulator; -no-snapshot-save keeps boots reproducible.
    nohup "$EMULATOR_BIN" -avd "$EMULATOR" -no-snapshot-save -no-boot-anim >/tmp/android-smoke-emulator.log 2>&1 &
  else
    echo "==> reusing already-running emulator"
  fi
fi

echo "==> waiting for device"
# Resolve a single concrete device id BEFORE doing any `adb shell` work, so
# every subsequent call is pinned with `-s $DEVICE_ID`. Without this, on
# machines with more than one attached device (e.g. a phone over USB plus
# the emulator we just booted) `adb shell` errors with "more than one device".
DEVICE_ID=""
for _ in $(seq 1 60); do
  DEVICE_ID="$("$ADB" devices | awk 'NR>1 && /\tdevice$/ {print $1; exit}')"
  [ -n "$DEVICE_ID" ] && break
  sleep 2
done
if [ -z "$DEVICE_ID" ]; then
  echo "No booted Android device/emulator visible to adb after ~2 minutes." >&2
  exit 1
fi
echo "    device id: $DEVICE_ID"

# Now wait for the system to fully boot (sys.boot_completed=1), targeted at
# the specific device we just picked.
for _ in $(seq 1 60); do
  if [ "$("$ADB" -s "$DEVICE_ID" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; then
    break
  fi
  sleep 2
done
if [ "$("$ADB" -s "$DEVICE_ID" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" != "1" ]; then
  echo "Emulator $DEVICE_ID did not finish booting within ~2 minutes." >&2
  exit 1
fi

# --- 2. Build web bundle + sync to native + assemble debug APK ---
APK_PATH="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
if [ -z "${SKIP_BUILD:-}" ]; then
  echo "==> building web bundle for $API_URL"
  ( cd "$APP_DIR" && VITE_API_URL="$API_URL" pnpm run cap:sync )

  echo "==> compiling Android debug APK"
  ( cd "$ANDROID_DIR" && ./gradlew :app:assembleDebug )
fi

if [ ! -f "$APK_PATH" ]; then
  echo "Could not find built APK at $APK_PATH" >&2
  exit 1
fi

echo "==> installing $APK_PATH"
# -r reinstalls keeping data; -t allows test/debug builds; -g grants runtime perms upfront.
"$ADB" -s "$DEVICE_ID" install -r -t -g "$APK_PATH"

# --- 3. Ensure the smoke-only fixtures exist in the API's database ---
# Same idempotent seed used by the iOS runner. Only writes to dedicated
# `*@lionsnotsheep.test` accounts (RFC 2606 reserved TLD).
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

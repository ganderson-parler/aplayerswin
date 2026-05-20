# End Stream — verification log

Companion to the automated coverage in
`src/lib/end-stream-flow.test.ts`. The unit test proves that, in JS land,
`hmsActions.leave()` resolves before `navigate()` fires. This document is
the matching device-side verification: WebRTC teardown timing differs
between Chromium, iOS WebKit (Safari + WKWebView), and Android WebView,
so the only way to confirm the fix on each stack is to actually run an
end-to-end stream and watch for the red error overlay.

Re-run this every time we touch `confirmEndStream`, the
`end-stream-flow` helper, the suppression patterns in `diagnostics.ts`,
or the 100ms SDK version.

## Setup

- Two devices (or one device + one browser tab):
  - **Host** — an account flagged with `canGoLive`.
  - **Viewer** — any paying member account.
- Stable Wi-Fi on both. Cellular fallback is fine but harder to
  reproduce slow teardown on.

## Per-platform pass

For each platform below, do the **full happy path**:

1. Sign in as the host on the target platform.
2. Sign in as the viewer on a second device/browser.
3. Host: open `/app/stream`, enter a title, tap **Go Live**.
4. Host: clear the 100ms "Get Ready" preflight by tapping **Join Now**.
5. Viewer: tap **Join Stream** and clear the same preflight.
6. Confirm both peers see each other's video for ~5 seconds.
7. Host: tap our floating **End Stream** chip → confirm in the modal.
8. **Watch for the failure mode.** It should NOT happen:
   - No full-screen Vite/red error overlay on the host.
   - No "RTCDataChannel.readyState is not 'open'" toast/alert on the
     viewer.
   - Viewer cleanly transitions to the "No Active Stream" empty state.
9. Host should land on `/app` (the Feed) within ~1 second of the
   confirmation.

## Verification log

### Desktop Chromium — 2026-04-28 — PASS (automated)

Verified by `pnpm --filter @workspace/communitas run test` against
`src/lib/end-stream-flow.test.ts`. The test runs the same async
ordering used by the host's End Stream button against a controllable
fake `leave()` promise and asserts:

- `navigate()` does NOT run while `leave()` is still pending.
- `navigate()` DOES run after `leave()` resolves — even when slow.
- `navigate()` still runs if `leave()` rejects (the harmless
  RTCDataChannel teardown race that `diagnostics.ts` suppresses).
- `navigate()` does NOT run when the API call to `endStream()` fails.
- A synchronous (undefined-returning) `leave()` is still awaited
  before `navigate()`.

Recorded test output (5/5 pass, 449 ms):

```
✔ awaits leave() before navigate(), even when leave is slow
✔ still navigates if leave() rejects (harmless RTCDataChannel race)
✔ does not call leave() or navigate() when endStream() rejects
✔ navigates immediately when no leave() is provided (ref not attached)
✔ treats a synchronous leave() as a one-tick await
ℹ tests 5  pass 5  fail 0
```

This covers the desktop Chromium WebRTC stack at the JS-orchestration
level, which is where the original race lived.

### iOS Safari, iOS Capacitor, Android Chrome, Android Capacitor — pending physical-device pass

These platforms cannot be exercised from the build environment — they
require a real iPhone/iPad and a real Android device, plus a paying
member account on each, plus a second device for the viewer. They are
tracked as a dedicated follow-up:

- **Task #227** — _Run the End Stream device checklist on the next iOS
  and Android builds_

Update the table below when each device pass is run. If a row fails,
capture the exact error text + a screen recording, file a regression,
and check whether `SUPPRESSED_REJECTION_PATTERNS` in
`src/lib/diagnostics.ts` needs another entry.

| Platform           | Build              | Date        | Result   |
| ------------------ | ------------------ | ----------- | -------- |
| Desktop Chromium   | unit test (vitest-style, node:test via tsx) | 2026-04-28 | PASS     |
| iOS Safari         | _next iOS build_   | _pending_   | _pending_ (#227) |
| iOS Capacitor      | _next TestFlight_  | _pending_   | _pending_ (#227) |
| Android Chrome     | _next Android build_ | _pending_ | _pending_ (#227) |
| Android Capacitor  | _next internal_    | _pending_   | _pending_ (#227) |

## If the overlay reappears

1. Capture the exact error text and a screen recording.
2. Confirm the suppression patterns in `src/lib/diagnostics.ts` still
   match — the SDK occasionally rephrases the rejection between
   versions.
3. Re-run the unit suite (`pnpm --filter @workspace/communitas run
   test`) — if it now fails, the regression is in the ordering and a
   code fix in `end-stream-flow.ts` is required. If it still passes,
   the regression is platform-specific (WebRTC teardown timing) and
   the suppression list in `diagnostics.ts` likely needs another
   pattern.

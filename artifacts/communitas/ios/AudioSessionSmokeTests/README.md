# AudioSessionSmokeTests

Tiny standalone SwiftPM package that guards the contract behind
`LNSVoiceRecorderPlugin`: after every record / stop / cancel cycle, the
global `AVAudioSession.sharedInstance().category` MUST be `.playback`
(with mode `.spokenAudio`). If that contract regresses, voice notes
silently route to the ear receiver at zero volume on the next tap —
exactly the bug the new native recorder was built to prevent (see
task #188 for the historical workaround the plugin replaced).

## What it tests

- `testRestoresPlaybackAfterRecordingCycle` — runs the full
  configure-for-recording → record (best effort, mic permission may
  not be granted on CI) → restore-playback flow and asserts the
  session ends on `.playback / .spokenAudio`.
- `testRestoresPlaybackAfterCancel` — covers the cancel-without-stop
  path: configure for recording then immediately call
  `restorePlayback()`. Still must land on `.playback`.
- `testRestoreIsIdempotent` — `restorePlayback()` is invoked from
  every error path in the plugin, so calling it back-to-back must be
  safe and still leave the session on `.playback`.

## How it's wired in

`scripts/ios-smoke.sh` runs `xcodebuild test` against this package
on the booted iOS Simulator BEFORE the Maestro flow, so a regression
breaks the smoke build before any UI work runs. The script also
asserts that the vendored `LNSAudioSession.swift` is byte-identical
to the real plugin's copy so the two cannot silently drift apart.

## Running locally

```sh
cd ios/AudioSessionSmokeTests
xcodebuild test \
  -scheme AudioSessionSmokeTests \
  -destination 'platform=iOS Simulator,name=iPhone 15'
```

Or, from the artifact root:

```sh
pnpm run cap:test:ios-audio
```

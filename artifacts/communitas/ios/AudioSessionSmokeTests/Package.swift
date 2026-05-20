// swift-tools-version: 5.9
import PackageDescription

// Standalone SwiftPM package that holds the iOS audio-session regression
// tests for `LNSVoiceRecorderPlugin`. It deliberately lives OUTSIDE
// `App/CapApp-SPM/` so Capacitor's `cap sync` (which regenerates that
// package's Package.swift) cannot clobber it, and so the test target
// can be built with `xcodebuild test -scheme AudioSessionSmokeTests`
// from `scripts/ios-smoke.sh` against a booted iOS Simulator.
//
// `LNSAudioSession.swift` is a byte-identical copy of the helper that
// ships in the main plugin package — `scripts/ios-smoke.sh` runs a
// `diff` between the two before invoking the tests so the vendored
// copy can never silently drift out of sync with the real plugin code.
let package = Package(
    name: "AudioSessionSmokeTests",
    platforms: [.iOS(.v15)],
    targets: [
        .target(
            name: "LNSAudioSessionVendor",
            path: "Sources/LNSAudioSessionVendor"
        ),
        .testTarget(
            name: "AudioSessionSmokeTests",
            dependencies: ["LNSAudioSessionVendor"],
            path: "Tests/AudioSessionSmokeTests"
        )
    ]
)

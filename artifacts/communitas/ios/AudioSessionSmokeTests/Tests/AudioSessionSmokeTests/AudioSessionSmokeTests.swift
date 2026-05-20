import XCTest
import AVFoundation
@testable import LNSAudioSessionVendor

/// Regression tests for the iOS audio-session lifecycle owned by
/// `LNSVoiceRecorderPlugin`. The whole reason that plugin exists is to
/// guarantee `AVAudioSession.sharedInstance().category` is left on
/// `.playback / .spokenAudio` after every record / stop / cancel cycle —
/// the third-party `capacitor-voice-recorder` it replaced left it on
/// `.playAndRecord`, which silently routed subsequent voice-note
/// playback through the ear receiver at zero volume (see task #188).
///
/// These tests exercise the same `LNSAudioSession` helper the plugin
/// uses for its session transitions and assert the post-condition. They
/// run from `scripts/ios-smoke.sh` against the booted iOS Simulator
/// before the Maestro flow, so a regression breaks the smoke build.
final class AudioSessionSmokeTests: XCTestCase {

    override func setUpWithError() throws {
        try super.setUpWithError()
        // Establish a clean, known baseline before each test —
        // `.playback / .spokenAudio` matches the launch-time
        // configuration in `AppDelegate.configureAudioSessionForPlayback`.
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .spokenAudio, options: [])
        try session.setActive(true, options: [])
        XCTAssertEqual(session.category, .playback)
        XCTAssertEqual(session.mode, .spokenAudio)
    }

    override func tearDownWithError() throws {
        // Be a good citizen — leave the global session in the same
        // state we found it so other tests in the suite (or future
        // ones) start from a known good state too.
        LNSAudioSession.restorePlayback()
        try super.tearDownWithError()
    }

    /// Full happy-path: configure for recording, run AVAudioRecorder
    /// briefly so we exercise the same hardware mic node the plugin
    /// touches, stop, restore. Final session category MUST be
    /// `.playback` — anything else means voice-note playback will be
    /// silent on the next tap.
    func testRestoresPlaybackAfterRecordingCycle() throws {
        try LNSAudioSession.configureForRecording()
        XCTAssertEqual(
            AVAudioSession.sharedInstance().category,
            .playAndRecord,
            "configureForRecording() must put the session into .playAndRecord"
        )

        // Best-effort recorder run. iOS Simulator may not have a real
        // mic granted (CI / no-mic-permission environments), but
        // AVAudioRecorder still happily prepares + starts and writes
        // silent samples. We don't assert on the recording output —
        // the contract under test is the SESSION state, not the audio.
        let url = makeTempRecordingURL()
        defer { try? FileManager.default.removeItem(at: url) }

        let recorder = try AVAudioRecorder(url: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 44_100,
            AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue
        ])
        if recorder.prepareToRecord() && recorder.record() {
            // Tiny recording window — long enough to flush at least
            // one buffer through the encoder, short enough to keep
            // the smoke step under a second.
            Thread.sleep(forTimeInterval: 0.25)
            recorder.stop()
        }

        LNSAudioSession.restorePlayback()

        XCTAssertEqual(
            AVAudioSession.sharedInstance().category,
            .playback,
            "Audio session MUST be `.playback` after recording — voice-note playback will be silent otherwise. See LNSVoiceRecorderPlugin.restorePlaybackSession() and task #188."
        )
        XCTAssertEqual(
            AVAudioSession.sharedInstance().mode,
            .spokenAudio,
            "Audio session mode must be `.spokenAudio` so the ear-receiver/loudspeaker route picks the correct destination for voice notes."
        )
    }

    /// Cancel path: user starts recording, taps Cancel before stopping.
    /// `cancelRecording()` skips the AVAudioRecorder.stop() bookkeeping
    /// but still owes us the playback restore.
    func testRestoresPlaybackAfterCancel() throws {
        try LNSAudioSession.configureForRecording()
        XCTAssertEqual(AVAudioSession.sharedInstance().category, .playAndRecord)

        // No recorder instance — mirrors the case where the user
        // cancels before any audio frames are captured.
        LNSAudioSession.restorePlayback()

        XCTAssertEqual(
            AVAudioSession.sharedInstance().category,
            .playback,
            "Cancel path must also restore `.playback` — see LNSVoiceRecorderPlugin.cancelRecording()."
        )
    }

    /// `restorePlayback()` is called from every error path in the plugin
    /// (failed setActive, failed prepare, failed record, …). Calling it
    /// back-to-back must be safe and idempotent — the global session
    /// must end on `.playback` regardless of how many times we hit the
    /// restore path in a row.
    func testRestoreIsIdempotent() {
        LNSAudioSession.restorePlayback()
        LNSAudioSession.restorePlayback()
        LNSAudioSession.restorePlayback()

        XCTAssertEqual(
            AVAudioSession.sharedInstance().category,
            .playback,
            "Repeated restorePlayback() calls must still leave the session on `.playback`."
        )
    }

    private func makeTempRecordingURL() -> URL {
        let dir = FileManager.default.temporaryDirectory
        let name = "audio_session_smoke_\(UUID().uuidString).m4a"
        return dir.appendingPathComponent(name)
    }
}

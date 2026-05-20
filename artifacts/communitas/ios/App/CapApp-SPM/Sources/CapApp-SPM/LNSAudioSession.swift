import Foundation
import AVFoundation
import os.log

private let audioSessionLog = OSLog(
    subsystem: "com.lionsnotsheep.brotherhood",
    category: "audio-session"
)

/// Owner of the global `AVAudioSession` transitions used by
/// `LNSVoiceRecorderPlugin` (and, by extension, the entire voice-note
/// recording flow on iOS).
///
/// Extracted out of the plugin into a Capacitor-free helper so that the
/// audio-session lifecycle can be unit-tested in isolation — see
/// `ios/AudioSessionSmokeTests` for the regression tests that assert
/// the session always lands back on `.playback / .spokenAudio` after
/// every record / stop / cancel cycle. That post-condition is the whole
/// reason this plugin exists; the third-party `capacitor-voice-recorder`
/// it replaces left the session in `.playAndRecord`, which silently
/// routed subsequent voice-note playback to the ear receiver at zero
/// volume (see task #188 for the historical workaround).
public enum LNSAudioSession {

    /// Switch the global session to `.playAndRecord / .spokenAudio` with
    /// `.defaultToSpeaker, .allowBluetooth` and activate it, ready for an
    /// `AVAudioRecorder` to be wired up. `.defaultToSpeaker` keeps any
    /// monitoring routed through the loudspeaker (not the receiver) and
    /// `.allowBluetooth` lets a connected AirPods / BT headset's mic be
    /// used instead of the device's built-in mic.
    ///
    /// Throws on failure so the caller can `restorePlayback()` and reject.
    public static func configureForRecording() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(
            .playAndRecord,
            mode: .spokenAudio,
            options: [.defaultToSpeaker, .allowBluetooth]
        )
        try session.setActive(true, options: [])
    }

    /// Re-assert `.playback / .spokenAudio` on the global session — the
    /// state every voice-note tap expects. Mirrors the launch-time
    /// configuration in `AppDelegate.configureAudioSessionForPlayback()`.
    /// Errors are logged but swallowed; the audio player re-asserts on
    /// every `load()` / `play()` too, so this is best-effort recovery.
    ///
    /// MUST be called on every exit path (success, cancel, error) of a
    /// recording flow — the `AudioSessionSmokeTests` regression tests
    /// guard this contract.
    public static func restorePlayback() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setActive(false, options: [.notifyOthersOnDeactivation])
        } catch {
            os_log(
                "LNSAudioSession: deactivate failed: %{public}@",
                log: audioSessionLog,
                type: .error,
                error.localizedDescription
            )
        }
        do {
            try session.setCategory(.playback, mode: .spokenAudio, options: [])
            try session.setActive(true, options: [])
        } catch {
            os_log(
                "LNSAudioSession: restore .playback failed: %{public}@",
                log: audioSessionLog,
                type: .error,
                error.localizedDescription
            )
        }
    }
}

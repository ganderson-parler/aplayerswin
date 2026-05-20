import Foundation
import Capacitor
import AVFoundation

/// Native voice-note recorder for Lions Not Sheep chat.
///
/// Owns its own `AVAudioRecorder` and the global `AVAudioSession` lifecycle,
/// so the audio session is never left in a non-`.playback` category once
/// recording finishes. Replaces the third-party `capacitor-voice-recorder`
/// plugin, which set `.playAndRecord` while recording and didn't restore
/// `.playback / .spokenAudio` afterward — a recurring source of silent
/// voice-note playback bugs (see task #188 for the historical workaround).
///
/// Highlights:
///   • Records m4a / AAC into a temp file, returns it as base64 to JS so the
///     web side gets a blob with the same shape it had under the old plugin.
///   • Polls `AVAudioRecorder.averagePower(forChannel:)` at 10Hz and emits
///     a `level` event so the recorder UI can draw a real live waveform on
///     iOS (matching the web AnalyserNode path).
///   • On `startRecording` we switch to `.playAndRecord / .spokenAudio` with
///     `.defaultToSpeaker` so the mic uses the bottom array and routes to
///     the loudspeaker. On `stopRecording` / `cancelRecording` (and any
///     error path) we *always* re-assert `.playback / .spokenAudio` and
///     reactivate the session, so the next voice-note tap plays through
///     the speaker at the right level instead of silently routing to the
///     receiver.
///
/// JS bridge: `Capacitor.registerPlugin("LNSVoiceRecorder")` — see
/// `lib/capacitor.ts` for the typed wrapper.
@objc(LNSVoiceRecorderPlugin)
public class LNSVoiceRecorderPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LNSVoiceRecorderPlugin"
    public let jsName = "LNSVoiceRecorder"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "hasPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startRecording", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopRecording", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelRecording", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise)
    ]

    private var recorder: AVAudioRecorder?
    private var recordingURL: URL?
    private var levelTimer: Timer?
    private var startedAt: Date?

    deinit {
        stopLevelTimer()
        recorder?.stop()
        recorder = nil
        if let url = recordingURL {
            try? FileManager.default.removeItem(at: url)
            recordingURL = nil
        }
    }

    // MARK: - Permission

    @objc func hasPermission(_ call: CAPPluginCall) {
        let granted = AVAudioSession.sharedInstance().recordPermission == .granted
        call.resolve(["value": granted])
    }

    @objc func requestPermission(_ call: CAPPluginCall) {
        let session = AVAudioSession.sharedInstance()
        switch session.recordPermission {
        case .granted:
            call.resolve(["value": true])
        case .denied:
            call.resolve(["value": false])
        case .undetermined:
            session.requestRecordPermission { granted in
                DispatchQueue.main.async {
                    call.resolve(["value": granted])
                }
            }
        @unknown default:
            session.requestRecordPermission { granted in
                DispatchQueue.main.async {
                    call.resolve(["value": granted])
                }
            }
        }
    }

    // MARK: - Recording

    @objc func startRecording(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.recorder?.isRecording == true {
                call.reject("Already recording")
                return
            }

            // Drop any leftover from a previous session before we start fresh.
            if let url = self.recordingURL {
                try? FileManager.default.removeItem(at: url)
                self.recordingURL = nil
            }

            // Mic permission must be granted up front. Returning a structured
            // error code lets the JS layer surface a "Microphone access
            // denied" toast instead of a generic failure.
            guard AVAudioSession.sharedInstance().recordPermission == .granted else {
                call.reject("Microphone access not granted", "permission_denied")
                return
            }

            do {
                // Switch to .playAndRecord / .spokenAudio with .defaultToSpeaker
                // and .allowBluetooth — see LNSAudioSession.configureForRecording
                // for the rationale.
                try LNSAudioSession.configureForRecording()
            } catch {
                LNSAudioSession.restorePlayback()
                call.reject("Couldn't activate audio session: \(error.localizedDescription)", nil, error)
                return
            }

            let fileURL = self.makeTempRecordingURL()
            let settings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 44_100,
                AVNumberOfChannelsKey: 1,
                AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue
            ]

            do {
                let r = try AVAudioRecorder(url: fileURL, settings: settings)
                r.isMeteringEnabled = true
                guard r.prepareToRecord() else {
                    self.restorePlaybackSession()
                    call.reject("Couldn't prepare recorder")
                    return
                }
                guard r.record() else {
                    self.restorePlaybackSession()
                    call.reject("Couldn't start recorder")
                    return
                }
                self.recorder = r
                self.recordingURL = fileURL
                self.startedAt = Date()
                self.startLevelTimer()
                call.resolve(["value": true])
            } catch {
                self.restorePlaybackSession()
                call.reject("Couldn't initialize recorder: \(error.localizedDescription)", nil, error)
            }
        }
    }

    @objc func stopRecording(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            guard let recorder = self.recorder else {
                call.reject("Not recording")
                return
            }

            self.stopLevelTimer()

            // AVAudioRecorder.currentTime is the most accurate elapsed
            // duration while still recording; once we call stop() it
            // resets to 0. Capture before stopping. Fall back to
            // wall-clock so we always have a non-zero duration.
            var msDuration = Int(recorder.currentTime * 1000)
            if msDuration <= 0, let started = self.startedAt {
                msDuration = Int(Date().timeIntervalSince(started) * 1000)
            }

            recorder.stop()
            self.recorder = nil

            // Always restore .playback so the just-recorded clip plays
            // through the speaker on the very next tap. This is the
            // whole reason the new plugin exists — never leave the
            // session in `.playAndRecord` after recording finishes.
            self.restorePlaybackSession()

            guard let url = self.recordingURL else {
                call.reject("Recording file missing")
                return
            }

            do {
                let data = try Data(contentsOf: url)
                let base64 = data.base64EncodedString()
                let mimeType = "audio/mp4"
                // Clean up the temp file — JS now owns the bytes.
                try? FileManager.default.removeItem(at: url)
                self.recordingURL = nil
                self.startedAt = nil

                call.resolve([
                    "value": [
                        "recordDataBase64": base64,
                        "mimeType": mimeType,
                        "msDuration": msDuration
                    ]
                ])
            } catch {
                try? FileManager.default.removeItem(at: url)
                self.recordingURL = nil
                self.startedAt = nil
                call.reject("Couldn't read recording: \(error.localizedDescription)", nil, error)
            }
        }
    }

    @objc func cancelRecording(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.stopLevelTimer()
            self.recorder?.stop()
            self.recorder = nil
            if let url = self.recordingURL {
                try? FileManager.default.removeItem(at: url)
                self.recordingURL = nil
            }
            self.startedAt = nil
            // Cancel still owes us a session restore — the user
            // pressed Cancel, but the next thing they'll do may well
            // be tap an existing voice note.
            self.restorePlaybackSession()
            call.resolve(["value": true])
        }
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.resolve(["recording": false, "msDuration": 0])
                return
            }
            let isRecording = self.recorder?.isRecording == true
            let ms: Int
            if let r = self.recorder, isRecording {
                ms = Int(r.currentTime * 1000)
            } else if let started = self.startedAt {
                ms = Int(Date().timeIntervalSince(started) * 1000)
            } else {
                ms = 0
            }
            call.resolve(["recording": isRecording, "msDuration": ms])
        }
    }

    // MARK: - Internals

    private func makeTempRecordingURL() -> URL {
        let dir = FileManager.default.temporaryDirectory
        let name = "lns_voice_\(Int(Date().timeIntervalSince1970 * 1000)).m4a"
        return dir.appendingPathComponent(name)
    }

    /// Re-assert the playback session so the next voice-note tap plays
    /// out the loudspeaker at the right level. Thin wrapper around
    /// `LNSAudioSession.restorePlayback()` — the helper exists as a
    /// standalone, Capacitor-free type so the contract can be unit
    /// tested in `ios/AudioSessionSmokeTests` without spinning up a
    /// `CAPPluginCall`.
    private func restorePlaybackSession() {
        LNSAudioSession.restorePlayback()
    }

    private func startLevelTimer() {
        stopLevelTimer()
        // 10Hz matches the web analyser sample rate in VoiceRecorder.tsx
        // (`now - lastSampleAt > 100`) so the bars feel identical across
        // platforms.
        let timer = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
            self?.emitLevel()
        }
        levelTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func stopLevelTimer() {
        levelTimer?.invalidate()
        levelTimer = nil
    }

    private func emitLevel() {
        guard let recorder = recorder, recorder.isRecording else { return }
        recorder.updateMeters()
        // averagePower returns dBFS, typically -160 (silence) … 0 (peak).
        // Map to a 0…1 value that mirrors the web AnalyserNode RMS curve
        // so the rendered bar height matches across platforms.
        let db = recorder.averagePower(forChannel: 0)
        let normalized = normalizedLevel(fromDecibels: db)
        notifyListeners("level", data: [
            "level": normalized,
            "msDuration": Int(recorder.currentTime * 1000)
        ])
    }

    private func normalizedLevel(fromDecibels db: Float) -> Float {
        // -50 dBFS ≈ background noise floor for handheld voice recording.
        let minDb: Float = -50.0
        if db < minDb || db.isNaN { return 0 }
        if db >= 0 { return 1 }
        let linear = (db - minDb) / -minDb
        return max(0, min(1, linear))
    }
}

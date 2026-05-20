import Foundation
import UIKit
import Capacitor
import AVFoundation
import MediaPlayer

/// Native voice-note playback for Lions Not Sheep chat.
///
/// One shared `AVPlayer` drives every voice bubble in the app — so tapping
/// play on a new bubble cleanly replaces the current item, and only one note
/// is ever audible at a time. AVAudioSession is activated lazily on the
/// first `play()` call so we don't take over silent-mode handling for users
/// who never touch a voice note. MPNowPlayingInfoCenter +
/// MPRemoteCommandCenter give us a real lock-screen / Control Center card
/// titled "Voice note from <sender>" with working play/pause/scrub.
///
/// JS bridge: `Capacitor.registerPlugin("LNSAudioPlayer")` — see
/// `lib/capacitor.ts` for the typed wrapper.
@objc(LNSAudioPlayerPlugin)
public class LNSAudioPlayerPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LNSAudioPlayerPlugin"
    public let jsName = "LNSAudioPlayer"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "load", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "seek", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "release", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "assertPlaybackSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getDiagnostics", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playDiagnosticTone", returnType: CAPPluginReturnPromise)
    ]

    private var player: AVPlayer?
    private var playerItem: AVPlayerItem?
    private var timeObserver: Any?
    private var endObserver: Any?
    private var statusObserver: NSKeyValueObservation?
    /// Completion fired the first time the current playerItem reaches
    /// `.readyToPlay` or `.failed`. Used to make `load()` actually wait
    /// for asset readiness instead of resolving optimistically — that
    /// way JS knows whether playback can start, and a decode failure
    /// surfaces as a real promise rejection (which the JS layer turns
    /// into a user-visible toast).
    private var loadCompletion: ((Error?) -> Void)?
    private var loadTimeoutWorkItem: DispatchWorkItem?

    private var currentURL: String = ""
    private var currentTitle: String = "Voice note"
    private var currentArtist: String = "Lions Not Sheep"
    private var currentRate: Float = 1.0

    /// Set once we've registered for AVAudioSession interruption / route
    /// change notifications. We register exactly once per plugin instance,
    /// even though we re-assert the session category on every load() and
    /// play() — re-registering would create duplicate observers that fire
    /// twice for one event.
    private var observersRegistered = false
    private var remoteCommandsConfigured = false

    private var interruptionObserver: NSObjectProtocol?
    private var routeChangeObserver: NSObjectProtocol?

    deinit {
        teardownObservers()
        teardownSessionObservers()
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        player = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    // MARK: - Plugin methods

    @objc func load(_ call: CAPPluginCall) {
        guard let urlString = call.getString("url"),
              let url = URL(string: urlString) else {
            call.reject("url is required")
            return
        }
        let title = call.getString("title") ?? "Voice note"
        let artist = call.getString("artist") ?? "Lions Not Sheep"
        let startSeconds = call.getDouble("startSeconds") ?? 0

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            // Re-assert the playback session BEFORE building the
            // AVPlayerItem. If the recorder (or anything else) left the
            // session in a non-playback category, an AVPlayer created
            // first and re-pointed later still inherits the wrong
            // routing for its initial frames. Asserting up front means
            // the very first sample reaches the speaker.
            do {
                try self.assertPlaybackSession()
            } catch {
                self.notifyListeners("error", data: [
                    "url": urlString,
                    "message": "Audio session unavailable: \(error.localizedDescription)"
                ])
                call.reject("audio session unavailable: \(error.localizedDescription)", nil, error)
                return
            }
            self.replaceItem(url: url, urlString: urlString, title: title, artist: artist, startSeconds: startSeconds) { [weak self] err in
                guard let self = self else { return }
                if let err = err {
                    // Resolve with the failure surfaced through the JS
                    // wrapper. We use reject so the JS try/catch path
                    // takes over and the player can show a toast.
                    call.reject(err.localizedDescription, nil, err)
                } else {
                    call.resolve(self.statusPayload())
                }
            }
        }
    }

    @objc func play(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            // Re-assert the session on every play() — the recorder (or
            // any other plugin) may have switched the global category
            // since load() ran. Surface failures as both an `error`
            // event AND a promise rejection so the user sees a toast
            // instead of staring at a play button that did nothing.
            do {
                try self.assertPlaybackSession()
            } catch {
                self.notifyListeners("error", data: [
                    "url": self.currentURL,
                    "message": "Audio session unavailable: \(error.localizedDescription)"
                ])
                call.reject("audio session unavailable: \(error.localizedDescription)", nil, error)
                return
            }
            self.configureRemoteCommandsIfNeeded()
            guard let player = self.player else {
                call.reject("no item loaded")
                return
            }
            player.play()
            player.rate = self.currentRate
            self.updateNowPlaying()
            self.emitPosition()
            call.resolve(self.statusPayload())
        }
    }

    /// Public JS-callable hook: re-assert the `.playback` audio session
    /// without loading or playing anything. Kept exported as a generic
    /// recovery hook for any JS-side code that needs to nudge the
    /// global session back to `.playback / .spokenAudio` (e.g. after
    /// a livestream session). Our own `LNSVoiceRecorderPlugin` already
    /// restores the session itself on every stop/cancel, so the chat
    /// recorder no longer needs to call this.
    @objc func assertPlaybackSession(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.resolve()
                return
            }
            do {
                try self.assertPlaybackSession()
                call.resolve()
            } catch {
                // Don't emit an `error` event here — there's no specific
                // voice note URL to associate it with, and a quiet
                // failure is the right behavior for the recorder hook
                // (the next load()/play() will try again and toast then
                // if it still can't recover).
                call.reject("audio session unavailable: \(error.localizedDescription)", nil, error)
            }
        }
    }

    /// Read-only snapshot of every audio-related variable that matters to
    /// the voice-note playback path: the global AVAudioSession state, the
    /// current output route, the launch-time configuration result we
    /// persisted from AppDelegate, the microphone permission, and the
    /// player's own loaded-item state. Surfaced to the JS App
    /// Diagnostics screen so a user on TestFlight can copy this back
    /// without needing a Mac.
    @objc func getDiagnostics(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            let session = AVAudioSession.sharedInstance()
            let route = session.currentRoute
            let outputs = route.outputs.map { ["portType": $0.portType.rawValue, "portName": $0.portName] }
            let inputs = route.inputs.map { ["portType": $0.portType.rawValue, "portName": $0.portName] }

            let permission: String
            if #available(iOS 17.0, *) {
                switch AVAudioApplication.shared.recordPermission {
                case .granted: permission = "granted"
                case .denied: permission = "denied"
                case .undetermined: permission = "undetermined"
                @unknown default: permission = "unknown"
                }
            } else {
                switch session.recordPermission {
                case .granted: permission = "granted"
                case .denied: permission = "denied"
                case .undetermined: permission = "undetermined"
                @unknown default: permission = "unknown"
                }
            }

            let lastLaunch = UserDefaults.standard.string(forKey: "LNSLastLaunchAudioSessionResult") ?? "unknown"

            // Best-effort build channel detection for support triage:
            // TestFlight installs ship with a sandbox receipt at
            // `…/sandboxReceipt`; App Store installs end in `receipt`.
            // Simulator builds have no receipt at all. The combination
            // of channel + bundle ID + version + build number is enough
            // to identify a TestFlight build vs a production build vs
            // a development build without needing a Mac.
            let buildChannel: String
            let isTestFlight: Bool
            if let receiptURL = Bundle.main.appStoreReceiptURL {
                if receiptURL.lastPathComponent == "sandboxReceipt" {
                    buildChannel = "TestFlight (sandbox receipt)"
                    isTestFlight = true
                } else if receiptURL.lastPathComponent == "receipt" {
                    buildChannel = "App Store (production receipt)"
                    isTestFlight = false
                } else {
                    buildChannel = "unknown receipt: \(receiptURL.lastPathComponent)"
                    isTestFlight = false
                }
            } else {
                buildChannel = "Development / Simulator (no receipt)"
                isTestFlight = false
            }

            var payload: [String: Any] = [
                "category": session.category.rawValue,
                "mode": session.mode.rawValue,
                "categoryOptions": Int(session.categoryOptions.rawValue),
                "isOtherAudioPlaying": session.isOtherAudioPlaying,
                "secondaryAudioShouldBeSilencedHint": session.secondaryAudioShouldBeSilencedHint,
                "outputVolume": Double(session.outputVolume),
                "outputs": outputs,
                "inputs": inputs,
                "microphonePermission": permission,
                "lastLaunchConfigure": lastLaunch,
                "buildChannel": buildChannel,
                "isTestFlight": isTestFlight,
                "playerHasItem": self?.playerItem != nil,
                "playerCurrentURL": self?.currentURL ?? "",
                "playerRate": Double(self?.player?.rate ?? 0),
                "playerIsPlaying": (self?.player?.rate ?? 0) != 0
            ]
            if let p = self?.player, let item = self?.playerItem {
                let dur = CMTimeGetSeconds(item.duration)
                let pos = CMTimeGetSeconds(p.currentTime())
                payload["playerDuration"] = dur.isFinite ? dur : 0
                payload["playerPosition"] = pos.isFinite ? pos : 0
            }
            call.resolve(payload)
        }
    }

    /// Generate a 0.6s 440Hz sine-wave WAV in the temp directory and play
    /// it through the EXACT SAME `replaceItem` → `play` path that voice
    /// notes use. If voice notes are silent but this tone is audible, the
    /// bug is in the URL / network / asset layer; if both are silent, the
    /// bug is in the AVAudioSession / route layer. That's the diagnostic.
    @objc func playDiagnosticTone(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("plugin released")
                return
            }
            let url: URL
            do {
                url = try LNSAudioPlayerPlugin.writeDiagnosticToneFile()
            } catch {
                call.reject("could not write diagnostic tone: \(error.localizedDescription)", nil, error)
                return
            }
            do {
                try self.assertPlaybackSession()
            } catch {
                call.reject("audio session unavailable: \(error.localizedDescription)", nil, error)
                return
            }
            self.replaceItem(
                url: url,
                urlString: url.absoluteString,
                title: "Diagnostic tone",
                artist: "Lions Not Sheep",
                startSeconds: 0
            ) { [weak self] err in
                guard let self = self else {
                    call.resolve([:])
                    return
                }
                if let err = err {
                    call.reject(err.localizedDescription, nil, err)
                    return
                }
                self.configureRemoteCommandsIfNeeded()
                self.player?.play()
                self.player?.rate = 1.0
                self.updateNowPlaying()
                self.emitPosition()
                call.resolve(self.statusPayload())
            }
        }
    }

    /// Build a tiny 16-bit PCM WAV (mono, 22050Hz, 0.6s, 440Hz sine, half
    /// amplitude) and write it under NSTemporaryDirectory. Cached: if the
    /// file already exists from a previous diagnostic run, reuse it.
    private static func writeDiagnosticToneFile() throws -> URL {
        let url = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lns_diagnostic_tone.wav")
        if FileManager.default.fileExists(atPath: url.path) {
            return url
        }
        let sampleRate: Int32 = 22050
        let durationSeconds: Double = 0.6
        let frequency: Double = 440.0
        let amplitude: Double = 0.5
        let totalSamples = Int(Double(sampleRate) * durationSeconds)
        let bytesPerSample: Int32 = 2
        let dataBytes = Int32(totalSamples) * bytesPerSample

        var data = Data()

        func appendLE<T: FixedWidthInteger>(_ value: T) {
            var v = value.littleEndian
            withUnsafeBytes(of: &v) { data.append(contentsOf: $0) }
        }

        // RIFF header
        data.append(contentsOf: [0x52, 0x49, 0x46, 0x46]) // "RIFF"
        appendLE(UInt32(36 + Int(dataBytes)))
        data.append(contentsOf: [0x57, 0x41, 0x56, 0x45]) // "WAVE"
        // fmt chunk
        data.append(contentsOf: [0x66, 0x6d, 0x74, 0x20]) // "fmt "
        appendLE(UInt32(16))                               // PCM chunk size
        appendLE(UInt16(1))                                // format = PCM
        appendLE(UInt16(1))                                // channels = mono
        appendLE(UInt32(sampleRate))                       // sample rate
        appendLE(UInt32(sampleRate * Int32(bytesPerSample))) // byte rate
        appendLE(UInt16(bytesPerSample))                   // block align
        appendLE(UInt16(16))                               // bits per sample
        // data chunk
        data.append(contentsOf: [0x64, 0x61, 0x74, 0x61]) // "data"
        appendLE(UInt32(dataBytes))

        let twoPiF = 2.0 * Double.pi * frequency
        for i in 0..<totalSamples {
            let t = Double(i) / Double(sampleRate)
            // Short linear fade-in / fade-out (~30ms each side) so the
            // tone doesn't click — clicks make speakers sound "broken"
            // when they're actually fine.
            let fadeSamples = Int(Double(sampleRate) * 0.03)
            var envelope: Double = 1.0
            if i < fadeSamples {
                envelope = Double(i) / Double(fadeSamples)
            } else if i > totalSamples - fadeSamples {
                envelope = Double(totalSamples - i) / Double(fadeSamples)
            }
            let sample = sin(twoPiF * t) * amplitude * envelope
            let intSample = Int16(max(-1.0, min(1.0, sample)) * 32767.0)
            appendLE(intSample)
        }

        try data.write(to: url, options: .atomic)
        return url
    }

    @objc func pause(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.player?.pause()
            self.updateNowPlaying()
            self.emitPosition()
            call.resolve(self.statusPayload())
        }
    }

    @objc func seek(_ call: CAPPluginCall) {
        guard let seconds = call.getDouble("seconds") else {
            call.reject("seconds is required")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("plugin released")
                return
            }
            guard let player = self.player else {
                // No item loaded — never leave the JS promise dangling.
                call.reject("no item loaded")
                return
            }
            let target = CMTime(seconds: max(0, seconds), preferredTimescale: 600)
            player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
                guard let self = self else {
                    call.resolve([:])
                    return
                }
                self.updateNowPlaying()
                self.emitPosition()
                call.resolve(self.statusPayload())
            }
        }
    }

    @objc func setRate(_ call: CAPPluginCall) {
        let rate = Float(call.getDouble("rate") ?? 1.0)
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.currentRate = max(0.5, min(2.5, rate))
            // Only apply rate immediately if we're actively playing — otherwise
            // setting rate on a paused AVPlayer starts playback.
            if let p = self.player, p.rate != 0 {
                p.rate = self.currentRate
            }
            self.updateNowPlaying()
            call.resolve(self.statusPayload())
        }
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.resolve([:])
                return
            }
            call.resolve(self.statusPayload())
        }
    }

    @objc func release(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.teardownObservers()
            self.player?.pause()
            self.player?.replaceCurrentItem(with: nil)
            self.playerItem = nil
            self.currentURL = ""
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            self.deactivateSession()
            call.resolve()
        }
    }

    // MARK: - Internals

    private func replaceItem(
        url: URL,
        urlString: String,
        title: String,
        artist: String,
        startSeconds: Double,
        completion: ((Error?) -> Void)? = nil
    ) {
        teardownObservers()

        let item = AVPlayerItem(url: url)
        playerItem = item

        if player == nil {
            player = AVPlayer(playerItem: item)
            player?.actionAtItemEnd = .pause
            player?.automaticallyWaitsToMinimizeStalling = false
        } else {
            player?.replaceCurrentItem(with: item)
        }

        currentURL = urlString
        currentTitle = title
        currentArtist = artist

        if startSeconds > 0 {
            let target = CMTime(seconds: startSeconds, preferredTimescale: 600)
            player?.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
        }

        // Periodic time observer (~10Hz) drives the JS waveform progress.
        let interval = CMTime(seconds: 0.1, preferredTimescale: 600)
        timeObserver = player?.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] _ in
            self?.emitPosition()
        }

        // Hold onto the load completion so the .status observer below
        // can fire it exactly once when the asset finishes loading (or
        // fails). A short timeout guards against assets that never
        // resolve to a status — e.g. a stalled network — so the JS
        // promise never hangs forever.
        loadCompletion = completion
        loadTimeoutWorkItem?.cancel()
        if completion != nil {
            let work = DispatchWorkItem { [weak self] in
                guard let self = self, let cb = self.loadCompletion else { return }
                self.loadCompletion = nil
                let err = NSError(
                    domain: "LNSAudioPlayer",
                    code: -1001,
                    userInfo: [NSLocalizedDescriptionKey: "Voice note took too long to load"]
                )
                self.notifyListeners("error", data: ["url": self.currentURL, "message": err.localizedDescription])
                cb(err)
            }
            loadTimeoutWorkItem = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 8.0, execute: work)
        }

        // KVO duration once the asset is ready. Also resolves /
        // rejects the deferred load() promise so the JS layer knows
        // whether playback can actually proceed.
        statusObserver = item.observe(\.status, options: [.new]) { [weak self] item, _ in
            guard let self = self else { return }
            switch item.status {
            case .readyToPlay:
                self.updateNowPlaying()
                self.notifyListeners("trackChange", data: self.statusPayload())
                self.emitPosition()
                if let cb = self.loadCompletion {
                    self.loadCompletion = nil
                    self.loadTimeoutWorkItem?.cancel()
                    self.loadTimeoutWorkItem = nil
                    cb(nil)
                }
            case .failed:
                let underlying = item.error
                let msg = underlying?.localizedDescription ?? "Voice note could not be loaded"
                self.notifyListeners("error", data: ["url": self.currentURL, "message": msg])
                if let cb = self.loadCompletion {
                    self.loadCompletion = nil
                    self.loadTimeoutWorkItem?.cancel()
                    self.loadTimeoutWorkItem = nil
                    let err = underlying ?? NSError(
                        domain: "LNSAudioPlayer",
                        code: -1002,
                        userInfo: [NSLocalizedDescriptionKey: msg]
                    )
                    cb(err)
                }
            default:
                break
            }
        }

        endObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            guard let self = self else { return }
            // Reset to start so a second tap replays cleanly.
            self.player?.seek(to: .zero)
            self.notifyListeners("ended", data: self.statusPayload())
            self.updateNowPlaying()
        }

        // Tell JS subscribers this is now the active track (even before play).
        notifyListeners("trackChange", data: statusPayload())
    }

    /// Re-assert that the global AVAudioSession is configured for voice
    /// note playback. We call this on every load() / play() (NOT just
    /// once per launch) because other components legitimately change
    /// the category out from under us:
    ///   • LNSVoiceRecorderPlugin switches to `.playAndRecord` while
    ///     recording (and restores `.playback` itself afterward, but a
    ///     belt-and-suspenders re-assertion here is still cheap),
    ///   • 100ms livestreams and the video player use their own modes,
    ///   • Siri / phone calls / CarPlay can leave the session in a
    ///     different state.
    /// Without this re-assertion the silent switch ends up controlling
    /// voice-note volume, the device routes audio to the receiver
    /// instead of the speaker, and `play()` returns success while no
    /// sound actually reaches the user.
    ///
    /// On any error this throws so the calling JS promise can reject and
    /// surface a real toast — silent failure is the bug we are fixing.
    /// AVAudioSession state is logged for both the success and failure
    /// path so TestFlight builds leave a breadcrumb in Console.app.
    private func assertPlaybackSession() throws {
        let session = AVAudioSession.sharedInstance()
        let previousCategory = session.category
        let previousMode = session.mode
        do {
            try session.setCategory(.playback, mode: .spokenAudio, options: [])
            try session.setActive(true, options: [])
            if !observersRegistered {
                registerSessionObservers()
                observersRegistered = true
            }
            #if DEBUG
            let route = session.currentRoute.outputs.map { "\($0.portType.rawValue):\($0.portName)" }.joined(separator: ",")
            CAPLog.print(
                "LNSAudioPlayer: session OK category=\(session.category.rawValue) mode=\(session.mode.rawValue) route=[\(route)] previous=\(previousCategory.rawValue)/\(previousMode.rawValue)"
            )
            #endif
        } catch {
            CAPLog.print(
                "LNSAudioPlayer: AVAudioSession assertion failed previous=\(previousCategory.rawValue)/\(previousMode.rawValue) error=\(error.localizedDescription)"
            )
            throw error
        }
    }

    /// Listen for system audio interruptions (incoming phone calls, Siri,
    /// FaceTime) and route changes (headphone unplug, AirPods removed). These
    /// are the events users expect a "real" media player to honor.
    private func registerSessionObservers() {
        if interruptionObserver == nil {
            interruptionObserver = NotificationCenter.default.addObserver(
                forName: AVAudioSession.interruptionNotification,
                object: nil,
                queue: .main
            ) { [weak self] note in
                guard let self = self,
                      let userInfo = note.userInfo,
                      let typeValue = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
                      let type = AVAudioSession.InterruptionType(rawValue: typeValue) else { return }
                switch type {
                case .began:
                    // System took over (phone call). Pause cleanly. We do NOT
                    // auto-resume on .ended — the user can tap play again.
                    self.player?.pause()
                    self.updateNowPlaying()
                    self.emitPosition()
                case .ended:
                    break
                @unknown default:
                    break
                }
            }
        }
        if routeChangeObserver == nil {
            routeChangeObserver = NotificationCenter.default.addObserver(
                forName: AVAudioSession.routeChangeNotification,
                object: nil,
                queue: .main
            ) { [weak self] note in
                guard let self = self,
                      let userInfo = note.userInfo,
                      let reasonValue = userInfo[AVAudioSessionRouteChangeReasonKey] as? UInt,
                      let reason = AVAudioSession.RouteChangeReason(rawValue: reasonValue) else { return }
                // Pause on headphone / AirPod unplug — matches Apple's own
                // Music app behavior.
                if reason == .oldDeviceUnavailable {
                    self.player?.pause()
                    self.updateNowPlaying()
                    self.emitPosition()
                }
            }
        }
    }

    private func teardownSessionObservers() {
        if let obs = interruptionObserver {
            NotificationCenter.default.removeObserver(obs)
            interruptionObserver = nil
        }
        if let obs = routeChangeObserver {
            NotificationCenter.default.removeObserver(obs)
            routeChangeObserver = nil
        }
    }

    private func deactivateSession() {
        teardownSessionObservers()
        observersRegistered = false
        // Always attempt deactivation — `setActive(false)` is idempotent
        // and on the rare path where the session was never active iOS
        // simply throws an "AVAudioSessionErrorCodeIsBusy"-style error
        // which we log and swallow. Note we deliberately do NOT clear
        // the `.playback` category here: AppDelegate set it at launch
        // and other components (web `<audio>`) benefit from it staying
        // put even when our AVPlayer isn't actively driving audio.
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
        } catch {
            CAPLog.print("LNSAudioPlayer: AVAudioSession deactivate failed: \(error.localizedDescription)")
        }
    }

    private func configureRemoteCommandsIfNeeded() {
        guard !remoteCommandsConfigured else { return }
        UIApplication.shared.beginReceivingRemoteControlEvents()

        let center = MPRemoteCommandCenter.shared()

        center.playCommand.isEnabled = true
        center.playCommand.addTarget { [weak self] _ in
            guard let self = self, let player = self.player else { return .commandFailed }
            player.play()
            player.rate = self.currentRate
            self.updateNowPlaying()
            self.emitPosition()
            return .success
        }

        center.pauseCommand.isEnabled = true
        center.pauseCommand.addTarget { [weak self] _ in
            guard let self = self else { return .commandFailed }
            self.player?.pause()
            self.updateNowPlaying()
            self.emitPosition()
            return .success
        }

        center.togglePlayPauseCommand.isEnabled = true
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            guard let self = self, let player = self.player else { return .commandFailed }
            if player.rate == 0 {
                player.play()
                player.rate = self.currentRate
            } else {
                player.pause()
            }
            self.updateNowPlaying()
            self.emitPosition()
            return .success
        }

        center.changePlaybackPositionCommand.isEnabled = true
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let self = self,
                  let positionEvent = event as? MPChangePlaybackPositionCommandEvent else {
                return .commandFailed
            }
            let target = CMTime(seconds: positionEvent.positionTime, preferredTimescale: 600)
            self.player?.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
            self.updateNowPlaying()
            self.emitPosition()
            return .success
        }

        // Skip-forward/back are awkward for short voice notes — leave them off.
        center.skipForwardCommand.isEnabled = false
        center.skipBackwardCommand.isEnabled = false
        center.nextTrackCommand.isEnabled = false
        center.previousTrackCommand.isEnabled = false

        remoteCommandsConfigured = true
    }

    private func updateNowPlaying() {
        guard let player = player, let item = playerItem else {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            return
        }
        let duration = CMTimeGetSeconds(item.duration)
        let position = CMTimeGetSeconds(player.currentTime())
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: currentTitle,
            MPMediaItemPropertyArtist: currentArtist,
            MPNowPlayingInfoPropertyPlaybackRate: player.rate,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue
        ]
        if duration.isFinite, duration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = duration
        }
        if position.isFinite, position >= 0 {
            info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = position
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func emitPosition() {
        notifyListeners("positionChange", data: statusPayload())
    }

    private func statusPayload() -> [String: Any] {
        let position = CMTimeGetSeconds(player?.currentTime() ?? .zero)
        let duration = CMTimeGetSeconds(playerItem?.duration ?? .zero)
        let playing = (player?.rate ?? 0) != 0
        return [
            "url": currentURL,
            "position": position.isFinite ? position : 0,
            "duration": duration.isFinite ? duration : 0,
            "playing": playing,
            "rate": Double(player?.rate ?? 0)
        ]
    }

    private func teardownObservers() {
        if let observer = timeObserver, let p = player {
            p.removeTimeObserver(observer)
        }
        timeObserver = nil
        if let endObserver = endObserver {
            NotificationCenter.default.removeObserver(endObserver)
        }
        endObserver = nil
        statusObserver?.invalidate()
        statusObserver = nil
        // If a previous load() is still waiting on a completion, fire
        // it as a cancellation rather than leaving the JS promise to
        // dangle. This happens when the user taps a different voice
        // note before the previous one finishes loading.
        if let cb = loadCompletion {
            loadCompletion = nil
            let err = NSError(
                domain: "LNSAudioPlayer",
                code: -1003,
                userInfo: [NSLocalizedDescriptionKey: "Voice note load was interrupted"]
            )
            cb(err)
        }
        loadTimeoutWorkItem?.cancel()
        loadTimeoutWorkItem = nil
    }
}

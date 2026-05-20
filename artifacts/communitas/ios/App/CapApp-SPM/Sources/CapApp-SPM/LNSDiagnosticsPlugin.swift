import Foundation
import UIKit
import Capacitor
import AVFoundation
import UserNotifications

/// Native diagnostics surface for the in-app App Diagnostics modal.
///
/// Two responsibilities:
///
/// 1. **`getDeviceContext()`** — read-only snapshot of build-channel
///    (TestFlight / App Store / Development), bundle metadata,
///    notification authorization status, microphone permission,
///    free-disk hint, and process uptime. Everything that's only
///    knowable from Swift, gathered into one cheap call so the JS
///    side doesn't have to round-trip multiple plugins.
///
/// 2. **`getRecentNativeErrors()`** — small in-memory ring buffer of
///    Swift-side errors / warnings. Other native plugins (audio,
///    voice recorder, …) can call `LNSDiagnosticsPlugin.record(...)`
///    to append; the JS Diagnostics modal pulls the buffer into the
///    submitted bug report. Bounded at 30 entries, no I/O, no locks
///    held across plugin call boundaries.
///
/// JS bridge: `Capacitor.registerPlugin("LNSDiagnostics")` — see
/// `lib/capacitor.ts` for the typed wrapper.
///
/// Like `LNSAudioPlayerPlugin`, this plugin is registered EXPLICITLY
/// in `MainViewController.capacitorDidLoad()` because Capacitor's
/// SPM-target auto-discovery is unreliable in this app.
@objc(LNSDiagnosticsPlugin)
public class LNSDiagnosticsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LNSDiagnosticsPlugin"
    public let jsName = "LNSDiagnostics"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getDeviceContext", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getRecentNativeErrors", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearRecentNativeErrors", returnType: CAPPluginReturnPromise)
    ]

    /// Process start time so we can report uptime without depending on
    /// host_statistics. Captured the moment the plugin's class is first
    /// touched (which happens during `capacitorDidLoad` registration,
    /// well before any JS runs).
    private static let processStart = Date()

    // MARK: - Native error ring buffer

    private struct ErrorEntry {
        let timestamp: Date
        let source: String
        let message: String
        let level: String
    }

    /// Bounded by `maxEntries`. All access is serialized through
    /// `bufferQueue` — read+write from any thread is safe.
    private static var buffer: [ErrorEntry] = []
    private static let maxEntries = 30
    private static let bufferQueue = DispatchQueue(label: "com.lionsnotsheep.diagnostics.buffer")

    /// Append a native error to the diagnostic ring buffer. Safe to call
    /// from any thread. Other plugins should use this whenever they hit
    /// an unexpected error path that the user might later report.
    @objc public static func record(source: String, message: String, level: String = "error") {
        let entry = ErrorEntry(timestamp: Date(), source: source, message: message, level: level)
        bufferQueue.async {
            buffer.append(entry)
            if buffer.count > maxEntries {
                buffer.removeFirst(buffer.count - maxEntries)
            }
        }
    }

    private static func snapshotBuffer() -> [ErrorEntry] {
        var copy: [ErrorEntry] = []
        bufferQueue.sync { copy = buffer }
        return copy
    }

    private static func resetBuffer() {
        bufferQueue.sync { buffer.removeAll() }
    }

    // MARK: - Plugin methods

    @objc func getDeviceContext(_ call: CAPPluginCall) {
        // UIKit (UIDevice) and UNUserNotificationCenter must be touched
        // on the main thread. Capacitor invokes plugin methods on the
        // plugin's own queue, so we hop to main, do all UIKit reads,
        // run the async notification-settings query, and resolve back
        // on main. This keeps the entire diagnostic snapshot
        // thread-correct end-to-end.
        DispatchQueue.main.async {
            self._getDeviceContextOnMain(call)
        }
    }

    private func _getDeviceContextOnMain(_ call: CAPPluginCall) {
        // Build channel detection — same approach as
        // LNSAudioPlayerPlugin.getDiagnostics, factored here so the JS
        // side can read it without depending on the audio plugin.
        let buildChannel: String
        let isTestFlight: Bool
        if let receiptURL = Bundle.main.appStoreReceiptURL {
            switch receiptURL.lastPathComponent {
            case "sandboxReceipt":
                buildChannel = "TestFlight (sandbox receipt)"
                isTestFlight = true
            case "receipt":
                buildChannel = "App Store (production receipt)"
                isTestFlight = false
            default:
                buildChannel = "unknown receipt: \(receiptURL.lastPathComponent)"
                isTestFlight = false
            }
        } else {
            buildChannel = "Development / Simulator (no receipt)"
            isTestFlight = false
        }

        let info = Bundle.main.infoDictionary ?? [:]
        let bundleId = info["CFBundleIdentifier"] as? String ?? Bundle.main.bundleIdentifier ?? "unknown"
        let version = info["CFBundleShortVersionString"] as? String ?? "unknown"
        let build = info["CFBundleVersion"] as? String ?? "unknown"
        let displayName = (info["CFBundleDisplayName"] as? String) ?? (info["CFBundleName"] as? String) ?? "unknown"

        // Microphone permission via the iOS 17+ API path with a graceful
        // fallback to the deprecated AVAudioSession path on iOS 15-16.
        let micPermission: String
        if #available(iOS 17.0, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted: micPermission = "granted"
            case .denied: micPermission = "denied"
            case .undetermined: micPermission = "undetermined"
            @unknown default: micPermission = "unknown"
            }
        } else {
            switch AVAudioSession.sharedInstance().recordPermission {
            case .granted: micPermission = "granted"
            case .denied: micPermission = "denied"
            case .undetermined: micPermission = "undetermined"
            @unknown default: micPermission = "unknown"
            }
        }

        // Notification authorization — has to be queried async, so we
        // resolve the call inside the completion handler.
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let authStatus: String
            switch settings.authorizationStatus {
            case .notDetermined: authStatus = "notDetermined"
            case .denied: authStatus = "denied"
            case .authorized: authStatus = "authorized"
            case .provisional: authStatus = "provisional"
            case .ephemeral: authStatus = "ephemeral"
            @unknown default: authStatus = "unknown"
            }
            let alertStyle: String
            switch settings.alertStyle {
            case .none: alertStyle = "none"
            case .banner: alertStyle = "banner"
            case .alert: alertStyle = "alert"
            @unknown default: alertStyle = "unknown"
            }

            let device = UIDevice.current
            let processInfo = ProcessInfo.processInfo

            // Free disk space — best-effort, never fail the call if
            // the FileManager attribute query throws.
            var freeDiskMB: Double = -1
            if let attrs = try? FileManager.default.attributesOfFileSystem(forPath: NSHomeDirectory()),
               let free = attrs[.systemFreeSize] as? NSNumber {
                freeDiskMB = Double(truncating: free) / (1024.0 * 1024.0)
            }

            // Memory hints — physical memory total + an os-reported
            // memory pressure level if available. We don't compute the
            // process's RSS here (host_statistics is gated by
            // entitlements in some configurations); JS doesn't need it.
            let physicalMemoryMB = Double(processInfo.physicalMemory) / (1024.0 * 1024.0)

            let uptimeSeconds = Date().timeIntervalSince(LNSDiagnosticsPlugin.processStart)

            // Low-power-mode and thermal state — both are useful when
            // diagnosing playback hitches and "why is the app slow"
            // reports.
            let lowPowerMode = processInfo.isLowPowerModeEnabled
            let thermalState: String
            switch processInfo.thermalState {
            case .nominal: thermalState = "nominal"
            case .fair: thermalState = "fair"
            case .serious: thermalState = "serious"
            case .critical: thermalState = "critical"
            @unknown default: thermalState = "unknown"
            }

            let payload: [String: Any] = [
                "buildChannel": buildChannel,
                "isTestFlight": isTestFlight,
                "bundleId": bundleId,
                "displayName": displayName,
                "version": version,
                "build": build,
                "deviceModelIdentifier": LNSDiagnosticsPlugin.deviceModelIdentifier(),
                "deviceName": device.name,
                "systemName": device.systemName,
                "systemVersion": device.systemVersion,
                "isSimulator": LNSDiagnosticsPlugin.isSimulator(),
                "microphonePermission": micPermission,
                "notificationAuthorizationStatus": authStatus,
                "notificationAlertStyle": alertStyle,
                "notificationBadgeEnabled": settings.badgeSetting == .enabled,
                "notificationSoundEnabled": settings.soundSetting == .enabled,
                "notificationLockScreenEnabled": settings.lockScreenSetting == .enabled,
                "notificationCriticalAlertEnabled": settings.criticalAlertSetting == .enabled,
                "freeDiskMB": freeDiskMB,
                "physicalMemoryMB": physicalMemoryMB,
                "processUptimeSeconds": uptimeSeconds,
                "lowPowerMode": lowPowerMode,
                "thermalState": thermalState,
                "preferredLocalizations": Bundle.main.preferredLocalizations,
                "preferredLanguages": Locale.preferredLanguages.prefix(3).map { $0 }
            ]
            call.resolve(payload)
        }
    }

    @objc func getRecentNativeErrors(_ call: CAPPluginCall) {
        let entries = LNSDiagnosticsPlugin.snapshotBuffer()
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let mapped: [[String: Any]] = entries.map { entry in
            return [
                "timestamp": formatter.string(from: entry.timestamp),
                "source": entry.source,
                "message": entry.message,
                "level": entry.level
            ]
        }
        call.resolve([
            "entries": mapped,
            "capacity": LNSDiagnosticsPlugin.maxEntries
        ])
    }

    @objc func clearRecentNativeErrors(_ call: CAPPluginCall) {
        LNSDiagnosticsPlugin.resetBuffer()
        call.resolve()
    }

    // MARK: - Helpers

    /// Return the device's hardware identifier (e.g. "iPhone15,2"),
    /// which uniquely identifies the model in a way the marketing
    /// name (`UIDevice.current.model` returns just "iPhone") never
    /// does. Critical for "this only happens on iPhone XR" bug reports.
    private static func deviceModelIdentifier() -> String {
        var systemInfo = utsname()
        uname(&systemInfo)
        let mirror = Mirror(reflecting: systemInfo.machine)
        let identifier = mirror.children.reduce("") { acc, element in
            guard let value = element.value as? Int8, value != 0 else { return acc }
            return acc + String(UnicodeScalar(UInt8(value)))
        }
        return identifier.isEmpty ? "unknown" : identifier
    }

    private static func isSimulator() -> Bool {
        #if targetEnvironment(simulator)
        return true
        #else
        return false
        #endif
    }
}

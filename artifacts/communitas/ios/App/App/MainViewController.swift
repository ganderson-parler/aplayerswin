import UIKit
import Capacitor
import CapApp_SPM

/// Subclass of `CAPBridgeViewController` that explicitly registers our
/// SPM-built native plugins with the Capacitor bridge.
///
/// Capacitor's runtime auto-discovery of `CAPBridgedPlugin` conformers
/// (via `objc_copyClassNamesForImage`) is unreliable for plugins that
/// live in an SPM target that nothing else references at startup —
/// `LNSAudioPlayerPlugin` was being skipped entirely, causing every JS
/// `nativeAudioPlugin.play()` call to reject with "LNSAudioPlayer plugin
/// is not implemented on ios" (confirmed on TestFlight build 38 by the
/// in-app App Diagnostics screen — Task #198). The JS layer was then
/// silently falling back to an HTML `<audio>` element inside the
/// WKWebView, which has its own audio-session routing problems we
/// previously misdiagnosed as the root cause through 5+ task attempts.
///
/// Registering explicitly here forces both plugin classes to be
/// instantiated and added to the bridge's registry before the WKWebView
/// loads any JS, regardless of whether auto-discovery would have found
/// them. For `LNSVoiceRecorderPlugin` (which auto-discovery does find)
/// this is a harmless no-op; for `LNSAudioPlayerPlugin` it's the fix.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(LNSAudioPlayerPlugin())
        bridge?.registerPluginInstance(LNSVoiceRecorderPlugin())
        // Diagnostics plugin: surfaces the build channel (TestFlight vs
        // App Store), push authorization status, and a small ring buffer
        // of native errors back to the JS App Diagnostics modal so a
        // user on TestFlight can submit a complete bug report without
        // needing a Mac. Same explicit-registration pattern as
        // LNSAudioPlayer above — auto-discovery of CAPBridgedPlugin
        // conformers in our SPM target is unreliable.
        bridge?.registerPluginInstance(LNSDiagnosticsPlugin())
    }
}

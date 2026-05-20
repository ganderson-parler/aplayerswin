import UIKit
import WebKit
import Capacitor
import AVFoundation
import os.log

private let audioLog = OSLog(subsystem: "com.lionsnotsheep.brotherhood", category: "audio-session")

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Required for MPRemoteCommandCenter (lock-screen / Control Center
        // play / pause / scrub controls) used by `LNSAudioPlayerPlugin` for
        // chat voice notes. Cheap to call at launch — it just registers
        // intent; the plugin still attaches the actual command handlers
        // lazily on first play.
        UIApplication.shared.beginReceivingRemoteControlEvents()

        // Configure the global AVAudioSession to `.playback / .spokenAudio`
        // BEFORE any plugin runs. Voice notes (both the HTML <audio> path
        // inside the WKWebView and the native AVPlayer in
        // LNSAudioPlayerPlugin) fail silently when the session category is
        // `.ambient` / `.soloAmbient` — audio routes to a muted destination
        // and `play()` returns success without producing sound, with no
        // error to surface as a toast. Setting `.playback` here means:
        //   • the silent switch is correctly ignored for media,
        //   • the volume rocker shows the "Media" HUD (not "Ringer"),
        //   • the route honors AirPods / Bluetooth correctly.
        // Any plugin that legitimately needs a different category (the
        // recorder switching to `.playAndRecord`, 100ms livestreams) will
        // override this temporarily and the LNSAudioPlayerPlugin
        // re-asserts `.playback` on every load()/play() so we always
        // recover. Failure here is logged but non-fatal — the plugin's
        // re-assertion is the real safety net.
        configureAudioSessionForPlayback()
        return true
    }

    /// Set the global AVAudioSession to the category voice notes need.
    /// Idempotent — safe to call repeatedly. The LNSAudioPlayerPlugin
    /// also re-asserts this on every play() to recover from anything
    /// that changes the session out from under us (recorder, phone
    /// calls, route changes, Siri).
    private func configureAudioSessionForPlayback() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .spokenAudio, options: [])
            try session.setActive(true, options: [])
            os_log(
                "Configured AVAudioSession at launch: category=%{public}@ mode=%{public}@",
                log: audioLog,
                type: .info,
                session.category.rawValue,
                session.mode.rawValue
            )
            // Persist the launch-time result in a stable pipe-delimited
            // format so the in-app App Diagnostics screen can surface it
            // on a real device without a Mac / Console.app. The plugin's
            // getDiagnostics() reads this same key.
            //   success: "ok|<category>|<mode>"
            //   failure: "error|<localizedDescription>"
            let summary = "ok|\(session.category.rawValue)|\(session.mode.rawValue)"
            UserDefaults.standard.set(summary, forKey: "LNSLastLaunchAudioSessionResult")
        } catch {
            os_log(
                "Failed to configure AVAudioSession at launch: %{public}@ — voice notes may need to wait for plugin re-assertion",
                log: audioLog,
                type: .error,
                error.localizedDescription
            )
            let summary = "error|\(error.localizedDescription)"
            UserDefaults.standard.set(summary, forKey: "LNSLastLaunchAudioSessionResult")
        }
    }

    /// Belt-and-suspenders for the chat voice-note play button bug: iOS
    /// WKWebView ships with a built-in "Lift to Drag" / drag-and-drop
    /// preview gesture that engages on any touched element after a brief
    /// long-press, BEFORE our JS touch handlers ever fire. That gesture is
    /// what visibly "lifts" the play button out of the chat bubble as a
    /// floating drag preview on TestFlight, swallowing the tap.
    ///
    /// CSS (`-webkit-touch-callout: none`, `-webkit-user-drag: none`,
    /// `user-select: none`) on the affected elements is the primary fix
    /// (see `src/index.css` `.no-ios-drag` and the play-button markup in
    /// `VoicePlayer.tsx`). This native pass is a backstop: it walks the
    /// active WKWebView's view hierarchy and removes any
    /// `UIDragInteraction` / `UIDropInteraction` UIKit installed on it,
    /// and disables `allowsLinkPreview` so the WKWebView's own URL drag
    /// preview is also off. That guarantees the gesture cannot fire even
    /// on elements a future component forgets to mark up.
    private func disableWebViewDragInteractions() {
        guard let bridgeVC = self.window?.rootViewController as? CAPBridgeViewController else {
            return
        }
        guard let webView = bridgeVC.webView else {
            return
        }
        webView.allowsLinkPreview = false
        AppDelegate.removeDragInteractionsRecursively(from: webView)
    }

    private static func removeDragInteractionsRecursively(from view: UIView) {
        for interaction in view.interactions {
            if interaction is UIDragInteraction || interaction is UIDropInteraction {
                view.removeInteraction(interaction)
            }
        }
        for subview in view.subviews {
            removeDragInteractionsRecursively(from: subview)
        }
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.

        // Strip iOS WKWebView's built-in drag-and-drop preview gesture
        // every time we come to foreground. Doing it here (rather than in
        // didFinishLaunching) covers two cases: 1) the very first launch,
        // where the bridge view controller has finished setting up its
        // WKWebView by the time UIKit calls applicationDidBecomeActive,
        // and 2) WebKit re-creating its inner content view on
        // navigation/reload, which can re-attach a fresh UIDragInteraction
        // we'd otherwise miss. Removing an already-removed interaction is
        // a no-op, so this is safe to call repeatedly. We also defer one
        // tick to give CAPBridgeViewController a chance to finish wiring
        // up its WKWebView on cold starts.
        DispatchQueue.main.async { [weak self] in
            self?.disableWebViewDragInteractions()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in
            self?.disableWebViewDragInteractions()
        }
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // Called when the app was launched with a url. Feel free to add additional processing here,
        // but if you want the App API to support tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Called when the app was launched with an activity, including Universal Links.
        // Feel free to add additional processing here, but if you want the App API to support
        // tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}

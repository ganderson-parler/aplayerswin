import type { CapacitorConfig } from "@capacitor/cli";
import brandConfig from "./src/brand.config";

const config: CapacitorConfig = {
  appId: brandConfig.bundleId,
  appName: brandConfig.appName,
  webDir: "dist/public",

  server: {
    androidScheme: "https",
    iosScheme: "https",
  },

  plugins: {
    SplashScreen: {
      launchShowDuration: 3000,
      launchAutoHide: false,
      launchFadeOutDuration: 300,
      // Capacitor plugin accepts a single static color; the native platforms
      // switch between light/dark splash images (iOS asset catalog, Android
      // drawable-night) and background colors (Android values-night/colors.xml,
      // iOS SplashBackground.colorset) automatically. The plugin overlay uses
      // the light value so it matches the light-mode splash background on first
      // paint; dark-mode users see the native splash image immediately before
      // this overlay appears, so the mismatch is imperceptible.
      backgroundColor: brandConfig.splashBackgroundColorLight,
      showSpinner: false,
      androidSplashResourceName: "splash",
      splashFullScreen: true,
      splashImmersive: true,
    },
    StatusBar: {
      style: "LIGHT",
      overlaysWebView: true,
    },
    Keyboard: {
      // "none" = don't resize the WebView when the keyboard opens. The app
      // shell stays full-height and the keyboard simply overlays the bottom
      // of the screen. Inputs anchor themselves above the keyboard via the
      // `--kb-inset` CSS variable (see lib/keyboard-inset.ts).
      resize: "none",
      resizeOnFullScreen: true,
    },
    PushNotifications: {
      presentationOptions: ["badge", "sound", "alert"],
    },
  },

  android: {
    allowMixedContent: false,
    backgroundColor: brandConfig.splashBackgroundColorDark,
  },

  ios: {
    contentInset: "never",
    backgroundColor: brandConfig.splashBackgroundColorDark,
    preferredContentMode: "mobile",
    scheme: brandConfig.urlScheme,
  },
};

export default config;

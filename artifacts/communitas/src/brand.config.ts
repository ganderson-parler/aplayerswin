export interface BrandConfig {
  appName: string;
  bundleId: string;
  urlScheme: string;
  primaryColorHsl: string;
  gradientStart: string;
  gradientEnd: string;
  fontFamily: string;
  defaultLogoAsset: string;
  logoDark: string;
  logoLight: string;
  splashBackgroundColor: string;
  splashBackgroundColorDark: string;
  splashBackgroundColorLight: string;
}

const brandConfig: BrandConfig = {
  appName: "Lions Not Sheep",
  bundleId: "com.lionsnotsheep.den",
  urlScheme: "lnsden",
  primaryColorHsl: "0 85% 50%",
  gradientStart: "hsl(0 85% 50% / 0.10)",
  gradientEnd: "hsl(220 14% 11% / 0.30)",
  fontFamily: "'Barlow', sans-serif",
  defaultLogoAsset: "assets/lns-logo-text.png",
  logoDark: "assets/lns-logo-text.png",
  logoLight: "assets/lns-logo-text-light.png",
  splashBackgroundColor: "#111111",
  splashBackgroundColorDark: "#111111",
  splashBackgroundColorLight: "#eeeeee",
};

export default brandConfig;

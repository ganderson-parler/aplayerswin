export interface BrandConfig {
  appName: string;
  bundleId: string;
  urlScheme: string;
  primaryColorHsl: string;
  gradientStart: string;
  gradientEnd: string;
  fontFamily: string;
  defaultLogoAsset: string;
  splashBackgroundColor: string;
}

const brandConfig: BrandConfig = {
  appName: "Lions Not Sheep",
  bundleId: "com.lionsnotsheep.brotherhood",
  urlScheme: "lnsbrotherhood",
  primaryColorHsl: "0 85% 50%",
  gradientStart: "hsl(0 85% 50% / 0.10)",
  gradientEnd: "hsl(220 14% 11% / 0.30)",
  fontFamily: "'Barlow', sans-serif",
  defaultLogoAsset: "assets/lns-logo-text.png",
  splashBackgroundColor: "#111111",
};

export default brandConfig;

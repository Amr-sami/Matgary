// Expo config plugin: keep ONE declaration per location permission in the Android manifest.
//
// expo-location adds <uses-permission android:name="ACCESS_FINE/COARSE_LOCATION"/> (no limit:
// staff attendance check-in needs location on every Android version). react-native-ble-plx with
// `neverForLocation: true` adds the same two as <uses-permission-sdk-23 … android:maxSdkVersion="30"/>
// for legacy BLE scanning. Google Play rejects the bundle: "Duplicate declarations of
// <uses-permission> element 'android.permission.ACCESS_FINE_LOCATION' in manifest with different
// maxSdkVersions". The unlimited expo-location entries already cover API ≤ 30, so the BLE copies
// are dropped.
//
// ORDER MATTERS: Expo runs mods in reverse plugin order, so this plugin is listed BEFORE
// react-native-ble-plx in app.config.ts — its mod then runs after the BLE plugin has added them.
//
// The BLE stack's compiled dependency (RxAndroidBle) ALSO declares them as
// <uses-permission-sdk-23>, which only appears during the Gradle manifest merge — after this mod.
// So the app manifest additionally declares those entries with tools:node="remove", which strips
// them from every library manifest at merge time. Verified on a built .aab, not just prebuild.
const { withAndroidManifest, AndroidConfig } = require("expo/config-plugins");

const LOCATION = new Set([
  "android.permission.ACCESS_FINE_LOCATION",
  "android.permission.ACCESS_COARSE_LOCATION",
]);

module.exports = function withDedupeLocationPermissions(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    const plain = manifest["uses-permission"] ?? [];
    const declared = new Set(plain.map((p) => p.$?.["android:name"]));
    const sdk23 = Array.isArray(manifest["uses-permission-sdk-23"]) ? manifest["uses-permission-sdk-23"] : [];
    const kept = sdk23.filter((p) => {
      const name = p.$?.["android:name"];
      return !(LOCATION.has(name) && declared.has(name));
    });
    AndroidConfig.Manifest.ensureToolsAvailable(cfg.modResults);
    for (const name of LOCATION) {
      if (declared.has(name)) kept.push({ $: { "android:name": name, "tools:node": "remove" } });
    }
    manifest["uses-permission-sdk-23"] = kept;
    return cfg;
  });
};

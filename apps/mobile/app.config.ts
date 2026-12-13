import fs from "node:fs";
import path from "node:path";
import type { ExpoConfig } from "expo/config";

// Dynamic config. Values that differ per build (EAS project id, API base URL)
// come from the environment so the same source builds dev, preview and prod.
//
// The display name is Arabic because the product is Arabic-first — the web app
// titles itself "ستورو" (apps/web/app/layout.tsx:41). CFBundleLocalizations is
// what lets iOS show that name instead of falling back to the ASCII slug.
//
// Release policy (doc 06 §9, mobile-dev-docs/12-release-runbook.md):
//   - `version` is the marketing version shown in both stores. Bump it by hand.
//   - `ios.buildNumber` / `android.versionCode` are the values a *local* build
//     gets. EAS Build ignores them (eas.json `appVersionSource: "remote"` +
//     `autoIncrement` on the production profile) and keeps its own counter,
//     so two people building the same commit cannot collide.
//   - `runtimeVersion.policy: "appVersion"`: an `eas update` only reaches
//     binaries with the same `version` (above). This replaced the
//     "fingerprint" policy (doc 06 §9.7): in this monorepo the fingerprint
//     computed by eas-cli on a developer machine never matched the one the
//     EAS worker computes after prebuild, and every store build failed with
//     "Runtime version calculated on local machine not equal to runtime
//     version calculated during build". The rule that comes with it:
//       * ANY native change (new/updated native module, config plugin,
//         permission string, icon, scheme) → bump `version` and ship a new
//         store build. JS-only changes may go out as `eas update` on the
//         same version.

// EAS project id — written by `eas init`. Absent locally, so the dev client
// never tries to reach the update server and `expo config` still parses.
const EAS_PROJECT_ID = process.env.EAS_PROJECT_ID || undefined;
const GOOGLE_SERVICES_JSON = (() => {
  const p = process.env.GOOGLE_SERVICES_JSON || "./google-services.json";
  return fs.existsSync(path.resolve(__dirname, p)) ? p : undefined;
})();

// Fail fast on the EAS build worker (EAS sets EAS_BUILD=true on every worker;
// local `expo config` / dev-client builds are unaffected). Without the project
// id a store build would *succeed* with OTA updates disabled and push
// notifications dead (PushRegistrar records `noProjectId`) and nothing would
// flag it until a shop asked where its daily digest went.
if (process.env.EAS_BUILD === "true") {
  if (!EAS_PROJECT_ID) {
    throw new Error(
      "EAS_PROJECT_ID is not set on the EAS build worker — see mobile-dev-docs/12-release-runbook.md §2 (build.base.env)",
    );
  }
  if (
    process.env.EAS_BUILD_PROFILE === "production" &&
    !/^https:\/\//.test(process.env.EXPO_PUBLIC_API_URL ?? "")
  ) {
    throw new Error(
      `EXPO_PUBLIC_API_URL must be an https:// URL for a production build, got ${JSON.stringify(process.env.EXPO_PUBLIC_API_URL)} — see eas.json build.production.env`,
    );
  }
}

// Release-bundle env guard (audit: a local `eas update` must not inline dev
// .env values — dev credentials, a LAN API URL — into a production update).
// Refuses only when NODE_ENV=production (expo export / eas update / Release
// bundling) or on a preview/production EAS build; `expo start` is untouched.
// Never prints values. See release-env-guard.cjs.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const releaseEnvGuard: { assertReleaseEnv(env: NodeJS.ProcessEnv): void } = require("./release-env-guard.cjs");
releaseEnvGuard.assertReleaseEnv(process.env);

const config: ExpoConfig = {
  name: "ستورو",
  slug: "matgary",
  scheme: "matgary",
  version: "1.0.2",
  orientation: "portrait",
  userInterfaceStyle: "light",
  icon: "./assets/images/icon.png",

  // OTA updates (doc 06 §9.7). `enabled` and `url` are only set when the EAS
  // project exists; a build without a project id has updates off, which is
  // what a local dev-client build wants anyway.
  // Development builds (dev client) load JS from Metro and never take an OTA
  // update, so they get a fixed runtime version: the fingerprint differs
  // between this Mac and the EAS worker (fresh node_modules, generated
  // android/), and EAS stops a build on that mismatch. Preview/production
  // keep the fingerprint policy.
  // STORO_DEV_CLIENT_BUILD comes from eas.json's development profile `env`,
  // which the CLI applies both locally and on the worker (EAS_BUILD_PROFILE is
  // only set on the worker, so it cannot be used for this).
  runtimeVersion: process.env.STORO_DEV_CLIENT_BUILD === "1" ? "development" : { policy: "appVersion" },
  ...(EAS_PROJECT_ID
    ? {
        updates: {
          url: `https://u.expo.dev/${EAS_PROJECT_ID}`,
          enabled: true,
          // Never block a cold start on the network: the shop's connection
          // is the least reliable thing in the room. The update applies on
          // the *next* launch.
          checkAutomatically: "ON_LOAD",
          fallbackToCacheTimeout: 0,
        },
      }
    : {}),

  // Per-locale system strings (doc 06 §9.6 #3). The plugins below bake the
  // ARABIC purpose strings into the base Info.plist / strings.xml (the app is
  // Arabic-first and CFBundleDevelopmentRegion is "ar"); these files give an
  // English-locale device — and most Apple reviewers — English permission
  // prompts and the Latin display name instead. Expo writes
  // `<lang>.lproj/InfoPlist.strings` and `values-b+<lang>/strings.xml` at
  // prebuild. Keep the two files in step with the plugin props below.
  locales: {
    ar: "./locales/ar.json",
    en: "./locales/en.json",
  },

  ios: {
    bundleIdentifier: "com.thestoro.app",
    buildNumber: "1",
    supportsTablet: false,
    // Export compliance (doc 06 §9.4): HTTPS + OS crypto only, which is
    // exempt. Declared twice on purpose — `config.usesNonExemptEncryption` is
    // Expo's typed knob, the infoPlist key is the literal Apple reads — both
    // resolve to the same Info.plist entry, and without it every TestFlight
    // build stalls on the "Missing Compliance" question.
    config: { usesNonExemptEncryption: false },
    // Universal Links + password AutoFill (mobile-dev-docs/10-universal-links.md).
    // The matching AASA is served by apps/web/app/.well-known/… once
    // APPLE_TEAM_ID is set on the server.
    associatedDomains: ["applinks:thestoro.com", "webcredentials:thestoro.com"],
    infoPlist: {
      CFBundleLocalizations: ["ar", "en"],
      CFBundleDevelopmentRegion: "ar",
      ITSAppUsesNonExemptEncryption: false,
      // Mic permission for the AI Agent's voice input. expo-audio ships no
      // config plugin, so the key must live here directly. Shown verbatim
      // in the iOS permission prompt — hence Arabic.
      NSMicrophoneUsageDescription:
        "نحتاج الميكروفون عشان تكلم المساعد الذكي بصوتك",
    },
    // Privacy manifest (doc 06 §9.6 #8). Expo generates entries for its own
    // modules at prebuild; these cover the non-Expo dependencies that use
    // "required reason" APIs (react-native-mmkv, drizzle/expo-sqlite file
    // handling, TanStack persistence, Sentry) so the upload-time scan never
    // bounces the build. Reason codes are Apple's, one per category:
    //   CA92.1 — UserDefaults, app's own data only
    //   C617.1 — file timestamps, inside the app container only
    //   35F9.1 — system boot time, used for relative timing only
    //   E174.1 — disk space, to decide whether to write a file
    privacyManifests: {
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      // Must match the App Privacy answers in App Store Connect. No tracking,
      // no ads; everything below is used only to run the app.
      NSPrivacyCollectedDataTypes: [
        // Account: owner/staff name, email, phone, user id.
        ...[
          "NSPrivacyCollectedDataTypeName",
          "NSPrivacyCollectedDataTypeEmailAddress",
          "NSPrivacyCollectedDataTypePhoneNumber",
          "NSPrivacyCollectedDataTypeUserID",
          // Expo push token (daily digest, low-stock alerts).
          "NSPrivacyCollectedDataTypeDeviceID",
          // Staff check-in: one-shot position checked against the shop radius.
          "NSPrivacyCollectedDataTypePreciseLocation",
          // Product photos.
          "NSPrivacyCollectedDataTypePhotosorVideos",
          // AI agent voice input (sent for transcription, not kept).
          "NSPrivacyCollectedDataTypeAudioData",
          // Store records: products, sales, customers, suppliers, expenses.
          "NSPrivacyCollectedDataTypeOtherUserContent",
        ].map((type) => ({
          NSPrivacyCollectedDataType: type,
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
        })),
        // Sentry (sendDefaultPii: false) — not linked to the user.
        ...["NSPrivacyCollectedDataTypeCrashData", "NSPrivacyCollectedDataTypePerformanceData"].map((type) => ({
          NSPrivacyCollectedDataType: type,
          NSPrivacyCollectedDataTypeLinked: false,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
        })),
      ],
      NSPrivacyAccessedAPITypes: [
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",
          NSPrivacyAccessedAPITypeReasons: ["CA92.1"],
        },
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp",
          NSPrivacyAccessedAPITypeReasons: ["C617.1"],
        },
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategorySystemBootTime",
          NSPrivacyAccessedAPITypeReasons: ["35F9.1"],
        },
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryDiskSpace",
          NSPrivacyAccessedAPITypeReasons: ["E174.1"],
        },
      ],
    },
  },

  android: {
    package: "com.thestoro.app",
    versionCode: 1,
    // Mic permission for the AI Agent's voice input. The expo-audio package
    // reads the recording session but does not merge the permission into the
    // AndroidManifest itself — the app author declares it here.
    permissions: ["android.permission.RECORD_AUDIO"],
    // Device backups would copy thestoro.db (customer PII + unsynced outbox
    // rows) to the user's Google account; the outbox is re-fetched from the
    // server anyway (C13 / security M2).
    allowBackup: false,
    // Doc 15 spec 11 ARCH CHANGE REQUEST 5 (03 §I, owner 11): no dependency may ever merge an SMS
    // permission into the POS app (Play SMS/Call Log policy; the collection-listener reads bank/wallet
    // APP notifications only). Prebuild writes these as tools:node="remove";
    // modules/collection-listener/scripts/check-merged-manifest.mjs checks the merged manifest either way.
    blockedPermissions: [
      "android.permission.READ_SMS",
      "android.permission.RECEIVE_SMS",
      "android.permission.SEND_SMS",
      "android.permission.RECEIVE_MMS",
      "android.permission.RECEIVE_WAP_PUSH",
    ],
    // FCM config for push (expo-notifications). On EAS the file comes from a
    // secret (`eas env:create --type file GOOGLE_SERVICES_JSON`); locally it
    // is gitignored, and without it every Android push registration ends in
    // "Default FirebaseApp is not initialized" (C12). Only referenced when
    // present so `expo prebuild` keeps working on a machine without it.
    ...(GOOGLE_SERVICES_JSON ? { googleServicesFile: GOOGLE_SERVICES_JSON } : {}),
    adaptiveIcon: {
      backgroundColor: "#1203E3",
      foregroundImage: "./assets/images/android-icon-foreground.png",
      backgroundImage: "./assets/images/android-icon-background.png",
      monochromeImage: "./assets/images/android-icon-monochrome.png",
    },
    predictiveBackGestureEnabled: false,
    // App Links (mobile-dev-docs/10-universal-links.md §4). Only the
    // locale-prefixed web paths are listed: the web 307s bare paths to
    // /{locale}/…, and link verification happens before any HTTP request, so
    // a bare entry would never match. `autoVerify` is all-or-nothing per
    // filter — the assetlinks.json must be live (ANDROID_SHA256_CERT_FINGERPRINTS
    // set on the server) or Android silently opens the browser instead.
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        data: [
          { scheme: "https", host: "thestoro.com", pathPrefix: "/ar/reset-password" },
          { scheme: "https", host: "thestoro.com", pathPrefix: "/en/reset-password" },
          { scheme: "https", host: "thestoro.com", pathPrefix: "/ar/login" },
          { scheme: "https", host: "thestoro.com", pathPrefix: "/en/login" },
        ],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
  },

  plugins: [
    "expo-router",
    "expo-secure-store",
    "expo-sqlite",
    "expo-sharing",
    [
      "expo-image-picker",
      {
        photosPermission: "نحتاج الوصول للصور لإضافة صورة الصنف أو شعار الفاتورة",
        cameraPermission: "نحتاج الكاميرا لمسح الباركود وتصوير الأصناف",
        // Mic permission is now used by the AI Agent's voice input (expo-audio
        // has no config plugin of its own). The image-picker never records
        // audio, but iOS has a SINGLE NSMicrophoneUsageDescription key per
        // app — sharing a string here keeps the picker from stripping the
        // mic key we need for voice input.
        microphonePermission: "نحتاج الميكروفون عشان تكلم المساعد الذكي بصوتك",
      },
    ],
    "expo-background-task",
    [
      "expo-notifications",
      {
        // Android draws the status-bar / shade icon as an ALPHA MASK, so it must
        // be a transparent PNG with the mark in the opaque pixels. icon.png is
        // opaque RGB and would render as a solid white square on every device;
        // the monochrome adaptive-icon layer already is the transparent mark.
        icon: "./assets/images/android-icon-monochrome.png",
        // Circle behind the white mark in the shade = the app icon's blue, so a
        // Storo notification looks like the launcher icon (white S on blue).
        color: "#1203E3",
        defaultChannel: "default",
        // Sound assets bundled into native. Each entry is copied into the iOS
        // bundle and Android res/raw at prebuild — a NATIVE change, so the dev
        // client must be rebuilt before the matching channel is first created,
        // or Android locks that channel to the default sound (sale-alerts
        // doc 16 §13 R2 — same rule applies to every channel).
        //   cha_ching.wav — sale alerts (doc 16 §4). DO NOT MODIFY.
        //   generic_notification.wav — new events (reports, expenses, etc.).
        sounds: [
          "./assets/sounds/cha_ching.wav",
          "./assets/sounds/generic_notification.wav",
        ],
      },
    ],
    [
      "expo-local-authentication",
      {
        faceIDPermission: "نستخدم بصمة الوجه لفتح التطبيق بسرعة وأمان",
      },
    ],
    [
      "expo-location",
      {
        // Attendance check-in geofence; foreground only.
        locationWhenInUsePermission: "نحتاج موقعك لتسجيل الحضور داخل نطاق المتجر",
        locationAlwaysAndWhenInUsePermission: false,
        locationAlwaysPermission: false,
        // Never requested at runtime, but expo-location links CoreMotion, so
        // App Store Connect rejects the upload without this key (ITMS-90683).
        motionUsagePermission:
          "ستورو لا يجمع بيانات الحركة. مكوّن تحديد الموقع المستخدم في تسجيل الحضور يتضمن هذا الإذن.",
        isAndroidBackgroundLocationEnabled: false,
        isIosBackgroundLocationEnabled: false,
      },
    ],
    // Must stay BEFORE react-native-ble-plx (mods run in reverse order): drops the BLE
    // plugin's duplicate location permissions that Play rejects.
    "./plugins/with-dedupe-location-permissions.js",
    [
      "react-native-ble-plx",
      {
        isBackgroundEnabled: false,
        modes: [],
        bluetoothAlwaysPermission: "نحتاج البلوتوث للاتصال بطابعة الفواتير",
        // Android 12+: BLUETOOTH_SCAN with usesPermissionFlags="neverForLocation"
        // (doc 06 §9.6 #10). Without it Play asks why a POS derives location
        // from Bluetooth, and the Data Safety form no longer matches the manifest.
        neverForLocation: true,
      },
    ],
    [
      "@sentry/react-native/expo",
      {
        // Org/project come from EAS secrets at build time; absent locally,
        // the plugin only wires the native SDK and skips source-map upload.
        organization: process.env.SENTRY_ORG ?? "thestoro",
        project: process.env.SENTRY_PROJECT ?? "thestoro-mobile",
      },
    ],
    [
      "expo-camera",
      {
        // iOS NSCameraUsageDescription. Arabic-first, like the display name;
        // the dictionaries carry no permission rationale (app.ui.scanner.* is
        // the web's in-page copy), so this is the one scanner string not
        // routed through t() — it is baked into Info.plist at build time.
        cameraPermission: "نحتاج الكاميرا لمسح الباركود وتصوير الأصناف",
        // No audio: the scanner never records video.
        recordAudioAndroid: false,
      },
    ],
    [
      "expo-localization",
      {
        // Applied natively at build time. I18nManager.forceRTL() at runtime
        // needs an app reload to take effect, which means the first launch
        // after install renders LTR — unacceptable for an Arabic-first app.
        supportsRTL: true,
        forcesRTL: true,
        supportedLocales: ["ar", "en"],
      },
    ],
    [
      "expo-splash-screen",
      {
        backgroundColor: "#FFFFFF",
        image: "./assets/images/splash-icon.png",
        imageWidth: 120,
      },
    ],
    // Doc 15 spec 10 M3: the ForwardPaymentMessageIntent App Intent in the app target + its
    // Localizable.strings (ar/en from @matgary/i18n). Native change → store build only, never OTA.
    "./plugins/with-collections-intent.js",
  ],

  experiments: {
    typedRoutes: false,
    reactCompiler: true,
  },

  extra: {
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? "http://127.0.0.1:3001",
    eas: { projectId: EAS_PROJECT_ID },
  },
};

export default config;

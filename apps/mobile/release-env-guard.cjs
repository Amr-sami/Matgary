// Release-bundle environment guard (audit informational item: "a local
// `eas update` could ship dev .env values — dev password, local API URL —
// into a production update").
//
// EXPO_PUBLIC_* variables are inlined into the JS bundle at bundle time. A
// local `eas update` / `expo export` / Release build loads apps/mobile/.env,
// so a developer's EXPO_PUBLIC_DEV_IDENTIFIER / _PASSWORD and a LAN
// EXPO_PUBLIC_API_URL would ride along to every user of that update. The
// `if (!__DEV__) return` in login.tsx makes the code dead, but the string
// literals still depend on the minifier to disappear.
//
// app.config.ts calls assertReleaseEnv() whenever the config is evaluated for
// a release bundle:
//   - NODE_ENV=production (`expo export`, which `eas update` runs, and
//     `expo export:embed`, which a Release native build runs), or
//   - an EAS build of the preview / production profile.
// It refuses (throws) when any EXPO_PUBLIC_DEV_* variable has a value, or
// when EXPO_PUBLIC_API_URL is not https://. It never prints values — only
// variable names. Local development (`expo start`, NODE_ENV=development) is
// unaffected.
//
// Escape hatch for a deliberate LOCAL release test against a dev server:
// STORO_ALLOW_DEV_ENV_IN_RELEASE=1. It is refused on EAS workers and for the
// preview / production channels and profiles, so it can never be used to ship.
//
// Plain CommonJS on purpose: Expo transpiles app.config.ts itself, not the
// files it requires.

"use strict";

const RELEASE_PROFILES = new Set(["preview", "production"]);

/** Variables that must be empty in a release bundle. "0" counts as unset
 *  (the .env.example ships EXPO_PUBLIC_DEV_AUTOLOGIN=0). */
function devVarsSet(env) {
  return Object.keys(env)
    .filter((k) => k.startsWith("EXPO_PUBLIC_DEV_"))
    .filter((k) => {
      const v = env[k];
      return typeof v === "string" && v.trim() !== "" && v.trim() !== "0";
    })
    .sort();
}

/** Is this config evaluation producing (or configuring) a release bundle? */
function isReleaseBundle(env) {
  if (env.EAS_BUILD === "true" && RELEASE_PROFILES.has(env.EAS_BUILD_PROFILE || "")) return true;
  if (env.NODE_ENV === "production") return true;
  return false;
}

/** Problems with this environment for a release bundle (names only). */
function releaseEnvProblems(env) {
  const problems = [];
  const dev = devVarsSet(env);
  if (dev.length) {
    problems.push(
      `dev-only variables are set: ${dev.join(", ")} (they would be inlined into the bundle) — unset them or move them to .env.development.local`,
    );
  }
  if (env.EXPO_PUBLIC_API_PORT && String(env.EXPO_PUBLIC_API_PORT).trim() !== "") {
    problems.push("EXPO_PUBLIC_API_PORT is set (dev-only API port override)");
  }
  if (!/^https:\/\/[^/\s]+/.test(env.EXPO_PUBLIC_API_URL || "")) {
    problems.push("EXPO_PUBLIC_API_URL must be an https:// URL for a release bundle");
  }
  return problems;
}

function escapeHatchAllowed(env) {
  if (env.STORO_ALLOW_DEV_ENV_IN_RELEASE !== "1") return false;
  if (env.EAS_BUILD === "true") return false;
  if (RELEASE_PROFILES.has(env.EAS_BUILD_PROFILE || "")) return false;
  const channel = env.EAS_UPDATE_CHANNEL || env.STORO_UPDATE_CHANNEL || "";
  if (RELEASE_PROFILES.has(channel)) return false;
  return true;
}

/** Throw when a release bundle would carry dev-only configuration. */
function assertReleaseEnv(env) {
  if (!isReleaseBundle(env)) return;
  const problems = releaseEnvProblems(env);
  if (!problems.length) return;
  if (escapeHatchAllowed(env)) return;
  throw new Error(
    "Refusing to build a release bundle with development configuration:\n  - " +
      problems.join("\n  - ") +
      "\nSee apps/mobile/release-env-guard.cjs.",
  );
}

module.exports = { assertReleaseEnv, releaseEnvProblems, isReleaseBundle, devVarsSet };

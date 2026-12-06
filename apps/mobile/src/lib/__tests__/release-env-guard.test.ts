/**
 * Run:  node --test --experimental-strip-types apps/mobile/src/lib/__tests__/release-env-guard.test.ts
 *
 * Audit informational item: a local `eas update` (NODE_ENV=production inside
 * `expo export`) must refuse to bundle dev-only .env values, without
 * affecting `expo start`. The guard never prints values.
 */
/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const guard = require(resolve(here, "../../../release-env-guard.cjs")) as {
  assertReleaseEnv(env: Record<string, string | undefined>): void;
  isReleaseBundle(env: Record<string, string | undefined>): boolean;
};

const SECRET = "s3cret-dev-pass-xyz";
const PROD_OK = { NODE_ENV: "production", EXPO_PUBLIC_API_URL: "https://thestoro.com" };

test("local development is untouched, whatever .env holds", () => {
  for (const NODE_ENV of ["development", undefined, "test"]) {
    assert.doesNotThrow(() =>
      guard.assertReleaseEnv({
        NODE_ENV,
        EXPO_PUBLIC_DEV_IDENTIFIER: "dev@example.test",
        EXPO_PUBLIC_DEV_PASSWORD: SECRET,
        EXPO_PUBLIC_API_URL: "http://192.168.1.14:3001",
      }),
    );
  }
});

test("a release bundle with dev credentials is refused, naming variables but never values", () => {
  let msg = "";
  try {
    guard.assertReleaseEnv({ ...PROD_OK, EXPO_PUBLIC_DEV_IDENTIFIER: "dev@example.test", EXPO_PUBLIC_DEV_PASSWORD: SECRET });
  } catch (e) {
    msg = (e as Error).message;
  }
  assert.match(msg, /EXPO_PUBLIC_DEV_IDENTIFIER/);
  assert.match(msg, /EXPO_PUBLIC_DEV_PASSWORD/);
  assert.ok(!msg.includes(SECRET));
  assert.ok(!msg.includes("dev@example.test"));
});

test("a release bundle with a local / plain-http API URL or a dev port is refused", () => {
  assert.throws(() => guard.assertReleaseEnv({ NODE_ENV: "production", EXPO_PUBLIC_API_URL: "http://10.0.2.2:3001" }));
  assert.throws(() => guard.assertReleaseEnv({ NODE_ENV: "production" }));
  assert.throws(() => guard.assertReleaseEnv({ ...PROD_OK, EXPO_PUBLIC_API_PORT: "3003" }));
});

test("a clean release environment passes (the .env.example's AUTOLOGIN=0 and empty values count as unset)", () => {
  assert.doesNotThrow(() =>
    guard.assertReleaseEnv({ ...PROD_OK, EXPO_PUBLIC_DEV_AUTOLOGIN: "0", EXPO_PUBLIC_DEV_PASSWORD: "", EXPO_PUBLIC_DEV_IDENTIFIER: " " }),
  );
});

test("preview / production EAS builds are release bundles; the development profile is not", () => {
  assert.equal(guard.isReleaseBundle({ EAS_BUILD: "true", EAS_BUILD_PROFILE: "production" }), true);
  assert.equal(guard.isReleaseBundle({ EAS_BUILD: "true", EAS_BUILD_PROFILE: "preview" }), true);
  assert.equal(guard.isReleaseBundle({ EAS_BUILD: "true", EAS_BUILD_PROFILE: "development" }), false);
});

test("the local escape hatch never applies on EAS or for preview/production channels", () => {
  const localHttp = { NODE_ENV: "production", EXPO_PUBLIC_API_URL: "http://192.168.1.5:3000", STORO_ALLOW_DEV_ENV_IN_RELEASE: "1", STORO_UPDATE_CHANNEL: "local" };
  assert.doesNotThrow(() => guard.assertReleaseEnv(localHttp));
  assert.throws(() => guard.assertReleaseEnv({ ...localHttp, EAS_BUILD: "true", EAS_BUILD_PROFILE: "production" }));
  assert.throws(() => guard.assertReleaseEnv({ ...localHttp, EAS_UPDATE_CHANNEL: "production" }));
  assert.throws(() => guard.assertReleaseEnv({ ...localHttp, STORO_UPDATE_CHANNEL: "preview" }));
});

test("L-D4: the escape hatch fails closed — no declared dev channel, or dev credentials, are refused", () => {
  const hatch = { NODE_ENV: "production", EXPO_PUBLIC_API_URL: "http://192.168.1.5:3000", STORO_ALLOW_DEV_ENV_IN_RELEASE: "1" };
  // Channel env vars are optional in `eas update`: a missing one is not "safe".
  assert.throws(() => guard.assertReleaseEnv(hatch));
  assert.throws(() => guard.assertReleaseEnv({ ...hatch, STORO_UPDATE_CHANNEL: "" }));
  assert.throws(() => guard.assertReleaseEnv({ ...hatch, STORO_UPDATE_CHANNEL: "local", EAS_BUILD_PROFILE: "staging" }));
  // Dev credentials are never waived, even on a declared local channel.
  assert.throws(
    () => guard.assertReleaseEnv({ ...hatch, STORO_UPDATE_CHANNEL: "local", EXPO_PUBLIC_DEV_PASSWORD: SECRET }),
    (e: Error) => !e.message.includes(SECRET),
  );
  assert.throws(() =>
    guard.assertReleaseEnv({ NODE_ENV: "production", EXPO_PUBLIC_API_URL: "https://x.test", EXPO_PUBLIC_DEV_PASSWORD: SECRET, STORO_ALLOW_DEV_ENV_IN_RELEASE: "1", STORO_UPDATE_CHANNEL: "local" }),
  );
});

test("app.config.ts runs the guard before building the config", () => {
  const src = readFileSync(resolve(here, "../../../app.config.ts"), "utf8");
  const call = src.indexOf("assertReleaseEnv(process.env)");
  assert.ok(call > 0);
  assert.ok(call < src.indexOf("const config: ExpoConfig"));
});

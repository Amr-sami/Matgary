/**
 * Doc 14 §10 M4 + D11 — the native login's rate-limit discipline.
 *
 * The bug: POST /api/v1/auth/login ran the per-identifier limiter with
 * commit:true BEFORE the password check, so five successful sign-ins in 15
 * minutes locked the account, and anyone who knew an email could lock its
 * owner out by signing in correctly on their behalf. The web authorize() in
 * lib/auth.ts already peeks and consumes only after a failed password; the
 * native route now mirrors it. D11 widens the per-IP bucket to 30/15 min.
 *
 * Pinned from SOURCE (see route-gates.test.ts for why): the handler's import
 * chain reaches Postgres and Redis, and the contract is the ORDER of a few
 * calls — peek, bcrypt, consume-on-failure.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = readFileSync(
  fileURLToPath(new URL("../../app/api/v1/auth/login/route.ts", import.meta.url)),
  "utf8",
);

/** Index of the first occurrence, failing loudly when absent. */
function at(needle: string): number {
  const i = src.indexOf(needle);
  expect(i, `expected login route to contain ${JSON.stringify(needle)}`).toBeGreaterThanOrEqual(0);
  return i;
}

const throttle = readFileSync(
  fileURLToPath(new URL("../../lib/auth-throttle.ts", import.meta.url)),
  "utf8",
);

// SEC-15 superseded the M4 "peek, compare, consume on failure" shape: a peek
// lets N concurrent requests all see an empty bucket. The attempt is now
// RESERVED atomically before bcrypt and RELEASED after a correct password —
// which keeps M4's property (honest sign-ins never spend the budget) without
// the race. The behaviour under a real parallel burst is exercised in
// auth-throttle-burst.test.ts; these pins keep the order of calls.
describe("POST /api/v1/auth/login rate limits", () => {
  it("D11: login.ip is 30 per 15 minutes; per-account buckets live in lib/auth-throttle.ts", () => {
    expect(src).toContain("const LOGIN_IP_LIMIT = 30;");
    expect(throttle).toContain("export const LOGIN_WINDOW_SEC = 15 * 60;");
    expect(throttle).toContain("export const LOGIN_ACCOUNT_IP_LIMIT = 5;");
    expect(throttle).toContain("export const LOGIN_ACCOUNT_LIMIT = 30;");
    expect(throttle).toContain("failClosed: true");
  });

  it("SEC-15: the attempt is reserved BEFORE the password check", () => {
    const reserve = at("reserveLoginAttempt(identifier, ip, LOGIN_IP_LIMIT)");
    const compare = at("bcrypt.compare(body.password");
    expect(reserve).toBeLessThan(compare);
    expect(src).not.toContain("commit: false");
    expect(src).not.toContain("rateLimitConsume(");
  });

  it("M4: only a correct password releases the reserved slots", () => {
    const failBranch = at("if (!user || !ok) {");
    const failEnd = src.indexOf("}", src.indexOf("status: 401", failBranch));
    expect(src.slice(failBranch, failEnd)).not.toContain("release()");
    const release = at("await attempt.release();");
    expect(release).toBeGreaterThan(failEnd);
    expect(src.match(/attempt\.release\(\)/g)?.length).toBe(1);
  });
});

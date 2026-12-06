/**
 * L-A2 — a TOTP code is accepted once.
 *
 * The ±1 step window makes one code valid for ~90 s. Every acceptance now
 * records the matched time step per principal (Redis, one Lua call) and
 * refuses a step that is not strictly newer. Real Redis.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

const { redis } = await import("@/lib/redis");
const { matchTotpStep, verifyTotp, generateTotpSecret } = await import("@/lib/totp");
const { verifyTotpOnce, claimTotpStep } = await import("@/lib/totp-replay");
const { totpCode } = await import("./_totp");

const now = () => Math.floor(Date.now() / 1000);

beforeAll(() => {
  if (!redis) throw new Error("needs Redis");
});

describe("matchTotpStep", () => {
  it("returns the matched counter inside the ±1 window, null outside; verifyTotp unchanged", () => {
    const secret = generateTotpSecret();
    const t = now();
    const step = Math.floor(t / 30);
    expect(matchTotpStep(totpCode(secret, t), secret, t)).toBe(step);
    expect(matchTotpStep(totpCode(secret, t - 30), secret, t)).toBe(step - 1);
    expect(matchTotpStep(totpCode(secret, t + 30), secret, t)).toBe(step + 1);
    expect(matchTotpStep(totpCode(secret, t - 90), secret, t)).toBeNull();
    expect(verifyTotp(totpCode(secret, t - 30), secret, t)).toBe(true);
    expect(verifyTotp("12a456", secret, t)).toBe(false);
  });
});

describe("verifyTotpOnce", () => {
  it("the same code is refused the second time", async () => {
    const secret = generateTotpSecret();
    const who = `user:${randomUUID()}` as const;
    const code = totpCode(secret);
    expect(await verifyTotpOnce(who, code, secret)).toBe(true);
    expect(await verifyTotpOnce(who, code, secret)).toBe(false);
  });

  it("an older in-window step is refused after a newer one; a newer one is accepted", async () => {
    const secret = generateTotpSecret();
    const who = `admin:${randomUUID()}` as const;
    expect(await verifyTotpOnce(who, totpCode(secret), secret)).toBe(true);
    expect(await verifyTotpOnce(who, totpCode(secret, now() - 30), secret)).toBe(false);
    expect(await verifyTotpOnce(who, totpCode(secret, now() + 30), secret)).toBe(true);
  });

  it("a wrong code consumes nothing", async () => {
    const secret = generateTotpSecret();
    const who = `user:${randomUUID()}` as const;
    const code = totpCode(secret);
    const wrong = code === "000000" ? "000001" : "000000";
    expect(await verifyTotpOnce(who, wrong, secret)).toBe(false);
    expect(await verifyTotpOnce(who, code, secret)).toBe(true);
  });

  it("principals are independent (user vs admin, two users)", async () => {
    const secret = generateTotpSecret();
    const id = randomUUID();
    const code = totpCode(secret);
    expect(await verifyTotpOnce(`user:${id}`, code, secret)).toBe(true);
    expect(await verifyTotpOnce(`admin:${id}`, code, secret)).toBe(true);
    expect(await verifyTotpOnce(`user:${randomUUID()}`, code, secret)).toBe(true);
  });

  it("parallel submissions of one code: exactly one wins", async () => {
    const secret = generateTotpSecret();
    const who = `user:${randomUUID()}` as const;
    const code = totpCode(secret);
    const results = await Promise.all(Array.from({ length: 8 }, () => verifyTotpOnce(who, code, secret)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("claimTotpStep is strictly monotonic", async () => {
    const who = `user:${randomUUID()}` as const;
    expect(await claimTotpStep(who, 100)).toBe(true);
    expect(await claimTotpStep(who, 100)).toBe(false);
    expect(await claimTotpStep(who, 99)).toBe(false);
    expect(await claimTotpStep(who, 101)).toBe(true);
  });
});

describe("every TOTP acceptance goes through the replay guard", () => {
  it("no bare verifyTotp( outside lib/totp.ts in app/ or lib/", () => {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name.startsWith(".")) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name) && !p.endsWith(join("lib", "totp.ts"))) {
          if (/\bverifyTotp\(/.test(readFileSync(p, "utf8"))) offenders.push(p.slice(root.length));
        }
      }
    };
    walk(join(root, "app"));
    walk(join(root, "lib"));
    expect(offenders).toEqual([]);
  });

  it("the login, native 2FA, account-security and admin paths call verifyTotpOnce", () => {
    const src = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
    expect(src("lib/auth.ts")).toContain("verifyTotpOnce(`user:${user.id}`");
    expect(src("lib/api/native-login.ts")).toContain("verifyTotpOnce(`user:${u.id}`");
    expect(src("lib/repo/account-security.ts").match(/verifyTotpOnce\(`user:\$\{userId\}`/g)).toHaveLength(4);
    expect(src("app/api/admin/auth/login/route.ts")).toContain("verifyTotpOnce(`admin:${admin.id}`");
    expect(src("lib/admin/mfa.ts")).toContain("verifyTotpOnce(`admin:${args.adminId}`");
  });
});

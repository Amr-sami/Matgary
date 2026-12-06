// Platform-admin login rate limiting (SEC-22 / SEC-15 / SEC-23).
//
// The old shape was 3 attempts per IP plus ONE global bucket of 30 per 5 min
// that counted every attempt — so any anonymous client could keep every
// admin out of login. Now:
//
//   admin.login.ip        per client IP              10 / 15 min
//   admin.login.acct_ip   per (email, IP)             5 / 15 min
//   admin.login.acct      per email, all IPs         20 / 15 min
//   admin.totp            per admin, second factor    5 / 15 min
//
// Every attempt is RESERVED atomically before bcrypt / TOTP and released on
// success (lib/ratelimit.ts rateLimitReserve), so a parallel burst cannot
// exceed the limit, and an attacker can only exhaust the buckets of their own
// IP or of one targeted email (bounded by the looser per-account ceiling).
// All buckets FAIL CLOSED when Redis errors.

import { rateLimitReserve } from "@/lib/ratelimit";

const WINDOW_SEC = 15 * 60;
const PER_IP_LIMIT = 10;
const PER_ACCOUNT_IP_LIMIT = 5;
const PER_ACCOUNT_LIMIT = 20;
const TOTP_LIMIT = 5;

export interface LoginGateResult {
  ok: boolean;
  /** Earliest unix-ms at which an admitted attempt is possible again. */
  retryAfterMs?: number;
  /** Give the reserved slots back (call after a fully successful login). */
  release: () => Promise<void>;
}

const noop = async () => {};

/** Reserve one admin login attempt for `email` from `ip`. */
export async function gateLoginAttempt(ip: string, email: string): Promise<LoginGateResult> {
  const opts = (limit: number) => ({ limit, windowSec: WINDOW_SEC, failClosed: true });
  const id = email.trim().toLowerCase();
  const byIp = await rateLimitReserve("admin.login.ip", ip, opts(PER_IP_LIMIT));
  if (!byIp.ok) return { ok: false, retryAfterMs: byIp.resetAt, release: noop };
  const byAcctIp = await rateLimitReserve("admin.login.acct_ip", `${id}|${ip}`, opts(PER_ACCOUNT_IP_LIMIT));
  if (!byAcctIp.ok) return { ok: false, retryAfterMs: byAcctIp.resetAt, release: noop };
  const byAcct = await rateLimitReserve("admin.login.acct", id, opts(PER_ACCOUNT_LIMIT));
  if (!byAcct.ok) return { ok: false, retryAfterMs: byAcct.resetAt, release: noop };
  return {
    ok: true,
    release: async () => {
      await Promise.all([byIp.release(), byAcctIp.release(), byAcct.release()]);
    },
  };
}

/** Reserve one second-factor attempt for an admin (login or enrolment). */
export async function gateAdminTotpAttempt(adminId: string): Promise<LoginGateResult> {
  const r = await rateLimitReserve("admin.totp", adminId, {
    limit: TOTP_LIMIT,
    windowSec: WINDOW_SEC,
    failClosed: true,
  });
  return r.ok
    ? { ok: true, release: r.release }
    : { ok: false, retryAfterMs: r.resetAt, release: noop };
}

import { rateLimitReserve } from "@/lib/ratelimit";

// SEC-15 / SEC-23 — one home for the credential-guessing limits shared by the
// web credentials provider (lib/auth.ts), the native login
// (app/api/v1/auth/login) and both second-factor paths.
//
// Discipline:
//   1. Every attempt is RESERVED atomically before bcrypt / TOTP runs
//      (rateLimitReserve: check-and-record in one Lua call), so a parallel
//      burst can never have more than `limit` attempts evaluated per window.
//      The old "peek, compare, consume on failure" let N concurrent requests
//      all see an empty bucket.
//   2. A SUCCESSFUL attempt releases its slots, so honest sign-ins never
//      spend the budget (doc 14 §10 M4 — five good logins must not lock an
//      account, and nobody can lock an owner out by logging in for them).
//   3. Buckets are keyed so an attacker cannot cheaply lock a victim out:
//        login.ip        per client IP              (caller-chosen limit)
//        login.acct_ip   per (identifier, IP)       5 / 15 min
//        login.acct      per identifier, all IPs    30 / 15 min ceiling
//      The tight limit only bites the attacker's own IP; the looser
//      per-account ceiling bounds a distributed attack without making a
//      five-request lockout of any account trivial.
//   4. All of these FAIL CLOSED on a Redis error (lib/ratelimit.ts).

export const LOGIN_WINDOW_SEC = 15 * 60;
export const LOGIN_ACCOUNT_IP_LIMIT = 5;
export const LOGIN_ACCOUNT_LIMIT = 30;
export const TOTP_USER_LIMIT = 5;
export const TOTP_WINDOW_SEC = 15 * 60;

export type ThrottleVerdict =
  | { ok: true; release: () => Promise<void> }
  | { ok: false; release: () => Promise<void> };

const noop = async () => {};

/**
 * Reserve one password attempt for `identifier` from `ip`. When any bucket is
 * full the attempt is refused; slots already taken stay counted (a refused
 * attempt is still an attempt from that IP).
 */
export async function reserveLoginAttempt(
  identifier: string,
  ip: string,
  ipLimit: number,
): Promise<ThrottleVerdict> {
  const opts = (limit: number) => ({ limit, windowSec: LOGIN_WINDOW_SEC, failClosed: true });
  const byIp = await rateLimitReserve("login.ip", ip, opts(ipLimit));
  if (!byIp.ok) return { ok: false, release: noop };
  const byAcctIp = await rateLimitReserve(
    "login.acct_ip",
    `${identifier}|${ip}`,
    opts(LOGIN_ACCOUNT_IP_LIMIT),
  );
  if (!byAcctIp.ok) return { ok: false, release: noop };
  const byAcct = await rateLimitReserve("login.acct", identifier, opts(LOGIN_ACCOUNT_LIMIT));
  if (!byAcct.ok) return { ok: false, release: noop };
  return {
    ok: true,
    release: async () => {
      await Promise.all([byIp.release(), byAcctIp.release(), byAcct.release()]);
    },
  };
}

/**
 * Reserve one second-factor attempt for a user (web credentials step, native
 * 2FA challenge redemption). Per USER, not per challenge or IP, so minting a
 * fresh challenge or rotating IPs does not reset the count.
 */
export async function reserveTotpAttempt(userId: string): Promise<ThrottleVerdict> {
  const r = await rateLimitReserve("auth.totp", userId, {
    limit: TOTP_USER_LIMIT,
    windowSec: TOTP_WINDOW_SEC,
    failClosed: true,
  });
  return r.ok ? { ok: true, release: r.release } : { ok: false, release: noop };
}

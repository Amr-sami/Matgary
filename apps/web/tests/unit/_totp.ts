/**
 * RFC 6238 code generator for tests (lib/totp.ts deliberately exposes no
 * generator). Same arithmetic as tests/unit/two-factor-login.test.ts.
 */
import { createHmac } from "node:crypto";

function base32Decode(s: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = s.replace(/=+$/, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totpCode(secret: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const counter = Math.floor(nowSec / 30);
  const ctr = Buffer.alloc(8);
  ctr.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  ctr.writeUInt32BE(counter >>> 0, 4);
  const h = createHmac("sha1", base32Decode(secret)).update(ctr).digest();
  const off = h[h.length - 1]! & 0x0f;
  const bin =
    ((h[off]! & 0x7f) << 24) | ((h[off + 1]! & 0xff) << 16) | ((h[off + 2]! & 0xff) << 8) | (h[off + 3]! & 0xff);
  return String(bin % 1_000_000).padStart(6, "0");
}

/** A 6-digit code that is NOT valid for `secret` in the ±1 step window. */
export function wrongCode(secret: string): string {
  const now = Math.floor(Date.now() / 1000);
  const live = new Set([totpCode(secret, now - 30), totpCode(secret, now), totpCode(secret, now + 30)]);
  for (let i = 0; ; i++) {
    const c = String(i).padStart(6, "0");
    if (!live.has(c)) return c;
  }
}

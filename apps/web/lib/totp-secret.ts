import { decryptSecret, deriveKey, encryptSecret, isEncrypted } from "@/lib/crypto";

// TOTP shared secrets at rest (audit informational item: they were stored in
// plaintext in users.totp_secret / admins.totp_secret, and backups carry
// them). Sealed with AES-256-GCM under an HKDF purpose key of the existing
// SECRET_KEY ("auth.totp") — no new secret to provision.
//
// Migration is lazy and in place: `openTotpSecret` still reads a legacy
// plaintext value (no "v1:" prefix), and every successful verification of a
// legacy row re-seals it (`isLegacyTotpSecret` + the caller's UPDATE), so no
// existing enrolment breaks and rows converge as owners sign in.

export function sealTotpSecret(plain: string): string {
  return encryptSecret(plain, deriveKey("auth.totp"));
}

/** Plain base32 secret for verification. Legacy plaintext passes through. */
export function openTotpSecret(stored: string): string {
  if (!isEncrypted(stored)) return stored; // legacy plaintext row
  return decryptSecret(stored, deriveKey("auth.totp"));
}

export function isLegacyTotpSecret(stored: string | null | undefined): boolean {
  return typeof stored === "string" && stored.length > 0 && !isEncrypted(stored);
}

// M-7 bootstrap — issue a one-time MFA enrolment code for a platform admin
// from the SERVER, without a web session. This is how the very first
// super_admin enrols (no MFA-verified super_admin exists yet to issue one
// from /admin/admins), and the break-glass path if every super_admin lost
// their authenticator. There is deliberately no web equivalent.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/admin-mfa-enrollment-code.ts admin@example.com
//
// Needs ADMIN_DATABASE_URL (and the rest of the production env). Prints the
// code once to stdout; it expires in 60 minutes, works once, and issuing a
// new one revokes the previous. The issue is written to the admin audit log
// (via=cli, without the code). Refused for an admin who already enrolled.

import "dotenv/config";
import {
  adminIdByEmail,
  EnrollmentCodeError,
  issueAdminMfaEnrollmentCode,
} from "@/lib/admin/mfa-enrollment-codes";

async function main() {
  const email = process.argv[2];
  if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) {
    console.error("usage: admin-mfa-enrollment-code.ts <admin-email>");
    process.exit(2);
  }
  const id = await adminIdByEmail(email);
  if (!id) {
    console.error("[mfa-code] no admin with that email");
    process.exit(1);
  }
  const { code, expiresAt } = await issueAdminMfaEnrollmentCode({
    targetAdminId: id,
    issuerAdminId: null,
    via: "cli",
    userAgent: "cli:admin-mfa-enrollment-code",
  });
  console.log(`MFA enrolment code for ${email.toLowerCase()} (expires ${expiresAt.toISOString()}):`);
  console.log(code);
  process.exit(0);
}

main().catch((err) => {
  if (err instanceof EnrollmentCodeError) console.error(`[mfa-code] refused: ${err.code}`);
  else console.error("[mfa-code] failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});

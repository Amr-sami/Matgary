/**
 * Email a store owner a fresh pay link now (testing, or support on request).
 *
 *   cd apps/web
 *   npx tsx --conditions=react-server --tsconfig tsconfig.json scripts/send-pay-link.ts owner@example.com [plan]
 *
 * Prints whether the email was delivered and the link itself. With no
 * SMTP_HOST configured the mailer only logs, so the printed link is how you
 * test locally.
 */
import "dotenv/config";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { tenantMembers, users } from "@/lib/db/schema";
import { sendPayLinkEmail } from "@/lib/billing/pay-link-email";

async function main() {
  const email = (process.argv[2] ?? "").trim().toLowerCase();
  if (!email) throw new Error("usage: send-pay-link.ts <owner email>");
  const [row] = await db
    .select({ tenantId: tenantMembers.tenantId, role: tenantMembers.role })
    .from(users)
    .innerJoin(tenantMembers, eq(tenantMembers.userId, users.id))
    .where(eq(users.email, email))
    .limit(1);
  if (!row) throw new Error(`no account for ${email}`);
  if (row.role !== "owner") throw new Error(`${email} is not a store owner`);
  const plan = (process.argv[3] ?? "").trim() || undefined;
  const out = await sendPayLinkEmail(row.tenantId, { kind: "now" }, { plan });
  console.log(
    JSON.stringify({ to: out.to, delivered: out.delivered, reason: out.reason ?? null, error: out.error ?? null, url: out.url }, null, 2),
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });

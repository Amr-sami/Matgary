import { and, eq, isNull } from "drizzle-orm";

import { db } from "@/lib/db";
import { tenantMembers, tenants } from "@/lib/db/schema";

// M-6 — the demo TEMPLATE tenant (is_demo AND demo_template_id IS NULL) is
// the source every visitor's demo clone is copied from
// (lib/demo/clone-tenant.ts). Nobody signs in to it: visitors get a fresh
// throwaway user that owns a CLONE (demo_template_id set), and the seed
// (scripts/seed-demo-template.ts) gives the template owner a random,
// discarded password. A sign-in to the template would let its holder edit
// what every new demo visitor sees (defacement / phishing content) and use
// owner features on it, so both password paths (web credentials and
// /api/v1/auth/login) refuse members of a template tenant outright.

/** True when `userId` is a member of a demo template tenant. */
export async function isDemoTemplateMember(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: tenants.id })
    .from(tenantMembers)
    .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
    .where(
      and(
        eq(tenantMembers.userId, userId),
        eq(tenants.isDemo, true),
        isNull(tenants.demoTemplateId),
      ),
    )
    .limit(1);
  return !!row;
}

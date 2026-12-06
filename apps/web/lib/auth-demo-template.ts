import { and, eq, isNull } from "drizzle-orm";

import { withTenant, withUserScope } from "@/lib/db";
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
  // Pre-tenant (migration 0088): the caller's own memberships are readable
  // only under app.user_id; each tenant row only under its own app.tenant_id.
  // A plain query here sees nothing and would wave the template owner through.
  const memberships = await withUserScope(userId, (tx) =>
    tx
      .select({ tenantId: tenantMembers.tenantId })
      .from(tenantMembers)
      .where(eq(tenantMembers.userId, userId)),
  );
  for (const { tenantId } of memberships) {
    const [row] = await withTenant(tenantId, (tx) =>
      tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(and(eq(tenants.id, tenantId), eq(tenants.isDemo, true), isNull(tenants.demoTemplateId)))
        .limit(1),
    );
    if (row) return true;
  }
  return false;
}

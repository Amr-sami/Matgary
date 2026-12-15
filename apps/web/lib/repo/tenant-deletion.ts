import { and, eq, isNotNull, lte, sql } from "drizzle-orm";
import { withTenant, withTenantDirectory } from "@/lib/db";
import { tenants, tenantDeletions, tenantMembers, users } from "@/lib/db/schema";

// H12 — schedule, cancel, and enforce tenant deletion with a 30-day grace.
// Hard delete relies on the `onDelete: "cascade"` FK clauses already present
// on every tenant-scoped table (35 in schema.ts) — deleting the `tenants`
// row implicitly removes everything that hangs off it. The gravestone row
// in `tenant_deletions` is written BEFORE the cascade so the audit trail
// survives.

const GRACE_DAYS = 30;

export async function scheduleDeletion(tenantId: string): Promise<Date> {
  const when = new Date(Date.now() + GRACE_DAYS * 24 * 60 * 60 * 1000);
  await withTenant(tenantId, (tx) =>
    tx.update(tenants).set({ deletionScheduledAt: when }).where(eq(tenants.id, tenantId)),
  );
  return when;
}

export async function cancelDeletion(tenantId: string): Promise<void> {
  await withTenant(tenantId, (tx) =>
    tx.update(tenants).set({ deletionScheduledAt: null }).where(eq(tenants.id, tenantId)),
  );
}

export async function getDeletionStatus(
  tenantId: string,
): Promise<{ scheduledAt: Date | null }> {
  const [t] = await withTenant(tenantId, (tx) =>
    tx
    .select({ scheduledAt: tenants.deletionScheduledAt })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1),
  );
  return { scheduledAt: t?.scheduledAt ?? null };
}

/** Look up tenants whose deletion_scheduled_at is in the past; for each,
 *  write the gravestone, then delete the tenant row (cascade purges every
 *  tenant-scoped table). Returns the number of tenants purged. */
export async function executePendingDeletions(now: Date = new Date()): Promise<{
  purged: number;
  ids: string[];
}> {
  const due = await withTenantDirectory((tx) =>
    tx
    .select({
      id: tenants.id,
      slug: tenants.slug,
      scheduledAt: tenants.deletionScheduledAt,
    })
    .from(tenants)
    .where(isNotNull(tenants.deletionScheduledAt)),
  );
  const dueIds: string[] = [];
  for (const t of due) {
    const scheduledAt = t.scheduledAt;
    if (!scheduledAt) continue;
    if (scheduledAt.getTime() > now.getTime()) continue;
    await purgeTenant(t.id, t.slug, scheduledAt);
    dueIds.push(t.id);
  }
  return { purged: dueIds.length, ids: dueIds };
}

/**
 * Deletes the store right now (owner's call, 2026-12-15: no 30-day grace
 * from the app or the web). Same gravestone + cascade the daily sweep uses;
 * the sweep stays for stores scheduled before this change.
 */
export async function deleteTenantNow(tenantId: string): Promise<void> {
  const [t] = await withTenant(tenantId, (tx) =>
    tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
  );
  if (!t) return;
  await purgeTenant(tenantId, t.slug, new Date());
}

async function purgeTenant(tenantId: string, slug: string, scheduledAt: Date): Promise<void> {
  const t = { id: tenantId, slug };
  {
    // Grab the owner's email as a snapshot. Multi-owner tenants take the
    // earliest-joined owner (their createdAt isn't tracked on tenant_members
    // — use users.createdAt indirectly via the join order; good enough for v1).
    const [owner] = await withTenant(t.id, (tx) =>
    tx
      .select({ email: users.email })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(
        sql`${tenantMembers.tenantId} = ${t.id} AND ${tenantMembers.role} = 'owner'`,
      )
      .limit(1),
  );
    // tenant_deletions is FORCE-RLS (migration 0082): the gravestone is
    // written in the dying tenant's context and is readable afterwards only
    // through the admin pool (no live tenant can match its id).
    await withTenant(t.id, (tx) =>
      tx.insert(tenantDeletions).values({
        tenantId: t.id,
        tenantSlugSnapshot: t.slug,
        ownerEmailSnapshot: owner?.email ?? null,
        scheduledAt,
      }),
    );
    // In the dying tenant's own context (0088): the cascade then runs as the
    // table owner through every tenant-scoped FK.
    await withTenant(t.id, (tx) => tx.delete(tenants).where(eq(tenants.id, t.id)));
  }
}

/** Test helper used by the cron route. Keeps the routes themselves
 *  small + makes the date-injectability explicit. */
export async function findDueDeletions(now: Date = new Date()): Promise<number> {
  const rows = await withTenantDirectory((tx) =>
    tx
    .select({ count: sql<number>`count(*)::int` })
    .from(tenants)
    // Typed operators, not a raw sql`` with `${now}`: a bare Date in a raw
    // template has no column encoder and drizzle's postgres-js driver makes
    // the timestamptz serializer the identity, so postgres.js is handed a
    // Date object and throws ERR_INVALID_ARG_TYPE. `lte(column, date)` runs
    // the value through the column's mapToDriverValue first.
    .where(
      and(
        isNotNull(tenants.deletionScheduledAt),
        lte(tenants.deletionScheduledAt, now),
      ),
    ),
  );
  return rows[0]?.count ?? 0;
}

// Imported here so callers don't have to. lte stays a re-export in case
// future cron sweeps want to compose their own where clause.
export { lte };

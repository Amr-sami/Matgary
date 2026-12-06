// Foreign-reference ownership checks (audit SEC-28 / A2-10 / A1-06).
//
// Foreign keys are checked by Postgres WITHOUT row-level security, so an id
// taken from a request body that belongs to ANOTHER tenant passes the FK and
// is stored as a dangling cross-tenant reference (and, for users, leaks the
// other tenant's display name back through joins). Every body-supplied id is
// therefore checked against the caller's tenant, inside the same withTenant
// transaction, before it is written.
//
// Each helper returns true/false; callers throw their route's own error type
// so the HTTP shape of each endpoint is unchanged.

import { and, eq, inArray } from "drizzle-orm";
import type { withTenant } from "@/lib/db";
import {
  categories,
  categoryAttributes,
  products,
  suppliers,
  tenantMembers,
} from "@/lib/db/schema";

export type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when `userId` is a member of `tenantId`. */
export async function isTenantMember(tx: Tx, tenantId: string, userId: string): Promise<boolean> {
  if (!UUID.test(userId)) return false;
  const [row] = await tx
    .select({ userId: tenantMembers.userId })
    .from(tenantMembers)
    .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)))
    .limit(1);
  return !!row;
}

type OwnedTable = typeof categories | typeof suppliers | typeof products | typeof categoryAttributes;

async function owns(tx: Tx, table: OwnedTable, tenantId: string, id: string): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const [row] = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), eq(table.id, id)))
    .limit(1);
  return !!row;
}

export const ownsCategory = (tx: Tx, tenantId: string, id: string) => owns(tx, categories, tenantId, id);
export const ownsSupplier = (tx: Tx, tenantId: string, id: string) => owns(tx, suppliers, tenantId, id);
export const ownsProduct = (tx: Tx, tenantId: string, id: string) => owns(tx, products, tenantId, id);
export const ownsAttribute = (tx: Tx, tenantId: string, id: string) => owns(tx, categoryAttributes, tenantId, id);

/** True when every id in `ids` is a product of `tenantId`. */
export async function ownsAllProducts(tx: Tx, tenantId: string, ids: string[]): Promise<boolean> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return true;
  if (!unique.every((id) => UUID.test(id))) return false;
  const rows = await tx
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.tenantId, tenantId), inArray(products.id, unique)));
  return rows.length === unique.length;
}

/** True when every id in `ids` is a category of `tenantId`. */
export async function ownsAllCategories(tx: Tx, tenantId: string, ids: string[]): Promise<boolean> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return true;
  if (!unique.every((id) => UUID.test(id))) return false;
  const rows = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.tenantId, tenantId), inArray(categories.id, unique)));
  return rows.length === unique.length;
}

import { ownsAttribute, ownsCategory } from "./tenant-refs";
import { DomainError } from "@/lib/errors";
import { and, asc, count, eq } from "drizzle-orm";
import { withTenant } from "@/lib/db";
import {
  brands,
  categories,
  categoryAttributes,
  categoryAttributeValues,
  products,
} from "@/lib/db/schema";
import { bustCatalogCache } from "@/lib/repo/catalog";

export class CatalogConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogConflictError";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Categories
// ─────────────────────────────────────────────────────────────────────────────

export interface AddCategoryInput {
  key: string;
  label: string;
  icon?: string | null;
  position?: number;
  hasAttributes?: boolean;
}

export async function addCategory(
  tenantId: string,
  branchId: string,
  input: AddCategoryInput,
): Promise<{ id: string }> {
  const result = await withTenant(tenantId, async (tx) => {
    const [created] = await tx
      .insert(categories)
      .values({
        tenantId,
        branchId,
        key: input.key,
        label: input.label,
        icon: input.icon ?? null,
        position: input.position ?? 0,
        hasAttributes: input.hasAttributes ?? false,
      })
      .returning({ id: categories.id });
    return { id: created.id };
  });
  await bustCatalogCache(tenantId);
  return result;
}

export interface UpdateCategoryInput {
  label?: string;
  icon?: string | null;
  position?: number;
  hasAttributes?: boolean;
}

// Every by-id mutator below returns whether a row matched, so the [id]
// routes can answer 404 NOT_FOUND without a lookup of their own (C20 class).
// An empty patch still has to say whether the row exists, hence the select.

export async function updateCategory(
  tenantId: string,
  id: string,
  patch: UpdateCategoryInput,
): Promise<boolean> {
  const found = await withTenant(tenantId, async (tx) => {
    const set: Record<string, unknown> = {};
    if (patch.label !== undefined) set.label = patch.label;
    if (patch.icon !== undefined) set.icon = patch.icon;
    if (patch.position !== undefined) set.position = patch.position;
    if (patch.hasAttributes !== undefined) set.hasAttributes = patch.hasAttributes;
    const where = and(eq(categories.tenantId, tenantId), eq(categories.id, id));
    if (Object.keys(set).length === 0) {
      const [row] = await tx.select({ id: categories.id }).from(categories).where(where).limit(1);
      return Boolean(row);
    }
    const rows = await tx.update(categories).set(set).where(where).returning({ id: categories.id });
    return rows.length > 0;
  });
  if (found) await bustCatalogCache(tenantId);
  return found;
}

export async function deleteCategory(
  tenantId: string,
  id: string,
): Promise<boolean> {
  const found = await withTenant(tenantId, async (tx) => {
    const [{ value }] = await tx
      .select({ value: count() })
      .from(products)
      .where(and(eq(products.tenantId, tenantId), eq(products.categoryId, id)));
    if (value > 0) {
      throw new CatalogConflictError(
        `Cannot delete: ${value} منتج يستخدم هذا القسم`,
      );
    }
    const rows = await tx
      .delete(categories)
      .where(and(eq(categories.tenantId, tenantId), eq(categories.id, id)))
      .returning({ id: categories.id });
    return rows.length > 0;
  });
  if (found) await bustCatalogCache(tenantId);
  return found;
}

// ─────────────────────────────────────────────────────────────────────────────
// Category attributes
// ─────────────────────────────────────────────────────────────────────────────

export interface AddAttributeInput {
  categoryId: string;
  key: string;
  label: string;
  position?: number;
  required?: boolean;
}

export async function addAttribute(
  tenantId: string,
  branchId: string,
  input: AddAttributeInput,
): Promise<{ id: string }> {
  const result = await withTenant(tenantId, async (tx) => {
    const [created] = await tx
      .insert(categoryAttributes)
      .values({
        tenantId,
        branchId,
        categoryId: input.categoryId,
        key: input.key,
        label: input.label,
        position: input.position ?? 0,
        required: input.required ?? true,
      })
      .returning({ id: categoryAttributes.id });

    // Mark the parent category as having attributes (drives wizard behavior).
    await tx
      .update(categories)
      .set({ hasAttributes: true })
      .where(and(eq(categories.tenantId, tenantId), eq(categories.id, input.categoryId)));

    return { id: created.id };
  });
  await bustCatalogCache(tenantId);
  return result;
}

export async function updateAttribute(
  tenantId: string,
  id: string,
  patch: { label?: string; position?: number; required?: boolean },
): Promise<boolean> {
  const found = await withTenant(tenantId, async (tx) => {
    const set: Record<string, unknown> = {};
    if (patch.label !== undefined) set.label = patch.label;
    if (patch.position !== undefined) set.position = patch.position;
    if (patch.required !== undefined) set.required = patch.required;
    const where = and(eq(categoryAttributes.tenantId, tenantId), eq(categoryAttributes.id, id));
    if (Object.keys(set).length === 0) {
      const [row] = await tx
        .select({ id: categoryAttributes.id })
        .from(categoryAttributes)
        .where(where)
        .limit(1);
      return Boolean(row);
    }
    const rows = await tx
      .update(categoryAttributes)
      .set(set)
      .where(where)
      .returning({ id: categoryAttributes.id });
    return rows.length > 0;
  });
  if (found) await bustCatalogCache(tenantId);
  return found;
}

export async function deleteAttribute(
  tenantId: string,
  id: string,
): Promise<boolean> {
  const found = await withTenant(tenantId, async (tx) => {
    const [attr] = await tx
      .select({ categoryId: categoryAttributes.categoryId })
      .from(categoryAttributes)
      .where(
        and(eq(categoryAttributes.tenantId, tenantId), eq(categoryAttributes.id, id)),
      )
      .limit(1);
    if (!attr) return false;

    await tx
      .delete(categoryAttributes)
      .where(
        and(eq(categoryAttributes.tenantId, tenantId), eq(categoryAttributes.id, id)),
      );

    // If the parent category now has no attributes, flip hasAttributes off.
    const remaining = await tx
      .select({ id: categoryAttributes.id })
      .from(categoryAttributes)
      .where(
        and(
          eq(categoryAttributes.tenantId, tenantId),
          eq(categoryAttributes.categoryId, attr.categoryId),
        ),
      )
      .limit(1);
    if (remaining.length === 0) {
      await tx
        .update(categories)
        .set({ hasAttributes: false })
        .where(
          and(eq(categories.tenantId, tenantId), eq(categories.id, attr.categoryId)),
        );
    }
    return true;
  });
  if (found) await bustCatalogCache(tenantId);
  return found;
}

// ─────────────────────────────────────────────────────────────────────────────
// Attribute values
// ─────────────────────────────────────────────────────────────────────────────

export async function addAttributeValue(
  tenantId: string,
  branchId: string,
  attributeId: string,
  input: { key: string; label: string; position?: number },
): Promise<{ id: string } | null> {
  const result = await withTenant(tenantId, async (tx) => {
    // SEC-28 / A1-06: the path id must be one of THIS tenant's attributes.
    // The FK check bypasses RLS, and the (attribute_id, key) unique index is
    // global, so a foreign id would let one tenant squat another's keys.
    if (!(await ownsAttribute(tx, tenantId, attributeId))) return null;
    const [created] = await tx
      .insert(categoryAttributeValues)
      .values({
        tenantId,
        branchId,
        attributeId,
        key: input.key,
        label: input.label,
        position: input.position ?? 0,
      })
      .returning({ id: categoryAttributeValues.id });
    return { id: created.id };
  });
  if (result) await bustCatalogCache(tenantId);
  return result;
}

export async function updateAttributeValue(
  tenantId: string,
  id: string,
  patch: { label?: string; position?: number },
): Promise<boolean> {
  const found = await withTenant(tenantId, async (tx) => {
    const set: Record<string, unknown> = {};
    if (patch.label !== undefined) set.label = patch.label;
    if (patch.position !== undefined) set.position = patch.position;
    const where = and(
      eq(categoryAttributeValues.tenantId, tenantId),
      eq(categoryAttributeValues.id, id),
    );
    if (Object.keys(set).length === 0) {
      const [row] = await tx
        .select({ id: categoryAttributeValues.id })
        .from(categoryAttributeValues)
        .where(where)
        .limit(1);
      return Boolean(row);
    }
    const rows = await tx
      .update(categoryAttributeValues)
      .set(set)
      .where(where)
      .returning({ id: categoryAttributeValues.id });
    return rows.length > 0;
  });
  if (found) await bustCatalogCache(tenantId);
  return found;
}

export async function deleteAttributeValue(
  tenantId: string,
  id: string,
): Promise<boolean> {
  const found = await withTenant(tenantId, async (tx) => {
    const rows = await tx
      .delete(categoryAttributeValues)
      .where(
        and(
          eq(categoryAttributeValues.tenantId, tenantId),
          eq(categoryAttributeValues.id, id),
        ),
      )
      .returning({ id: categoryAttributeValues.id });
    return rows.length > 0;
  });
  if (found) await bustCatalogCache(tenantId);
  return found;
}

// ─────────────────────────────────────────────────────────────────────────────
// Brands
// ─────────────────────────────────────────────────────────────────────────────

export interface AddBrandInput {
  categoryId: string | null;
  name: string;
}

export async function addBrand(
  tenantId: string,
  branchId: string,
  input: AddBrandInput,
): Promise<{ id: string }> {
  const result = await withTenant(tenantId, async (tx) => {
    // L-C2 (second review): same foreign-key ownership rule as products —
    // a foreign tenant's category id is refused (400), never stored.
    if (input.categoryId && !(await ownsCategory(tx, tenantId, input.categoryId))) {
      throw new DomainError("CATEGORY_NOT_FOUND", 400);
    }
    const [created] = await tx
      .insert(brands)
      .values({
        tenantId,
        branchId,
        categoryId: input.categoryId,
        name: input.name,
      })
      .returning({ id: brands.id });
    return { id: created.id };
  });
  await bustCatalogCache(tenantId);
  return result;
}

export async function deleteBrand(tenantId: string, id: string): Promise<boolean> {
  const found = await withTenant(tenantId, async (tx) => {
    const rows = await tx
      .delete(brands)
      .where(and(eq(brands.tenantId, tenantId), eq(brands.id, id)))
      .returning({ id: brands.id });
    return rows.length > 0;
  });
  if (found) await bustCatalogCache(tenantId);
  return found;
}

export async function updateBrand(
  tenantId: string,
  id: string,
  patch: { name?: string; categoryId?: string | null },
): Promise<boolean> {
  const found = await withTenant(tenantId, async (tx) => {
    const set: Record<string, unknown> = {};
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.categoryId !== undefined) set.categoryId = patch.categoryId;
    // L-C2: see addBrand.
    if (patch.categoryId && !(await ownsCategory(tx, tenantId, patch.categoryId))) {
      throw new DomainError("CATEGORY_NOT_FOUND", 400);
    }
    const where = and(eq(brands.tenantId, tenantId), eq(brands.id, id));
    if (Object.keys(set).length === 0) {
      const [row] = await tx.select({ id: brands.id }).from(brands).where(where).limit(1);
      return Boolean(row);
    }
    const rows = await tx.update(brands).set(set).where(where).returning({ id: brands.id });
    return rows.length > 0;
  });
  if (found) await bustCatalogCache(tenantId);
  return found;
}

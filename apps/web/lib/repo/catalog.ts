import { ownsCategory, ownsSupplier } from "./tenant-refs";
import { DomainError } from "@/lib/errors";
import { and, eq, asc, desc, inArray, isNull, sql, type SQLWrapper } from "drizzle-orm";
import { db, withTenant } from "@/lib/db";
import {
  branches,
  categories,
  categoryAttributes,
  categoryAttributeValues,
  brands,
  products,
  productAttributeValues,
  productHistory,
  sales,
  suppliers,
} from "@/lib/db/schema";
import { normalizeSku } from "@/lib/sales/scan-cart";
import { recordPriceChange, type PriceChangeAudit } from "@/lib/sales/price-change-audit";
import { toPiasters } from "@/lib/sales/exceptions";
import { logActivity } from "@/lib/repo/activity";
import type {
  CategoryDescriptor,
  CategoryAttribute,
  BrandDescriptor,
  Product,
} from "@/lib/types";
import { cacheBustPrefix, cacheRemember, tenantKey } from "@/lib/cache";
import { deleteTenantUpload } from "@/lib/uploads";
import { logger } from "@/lib/logger";

// 5 min: catalog moves rarely, and every catalog-admin mutation calls
// bustCatalogCache(tenantId) anyway, so the only stale window is when
// someone edits the schema directly in the DB.
const CATALOG_TTL_SEC = 300;
const CATALOG_PREFIX = "catalog";

const categoriesKey = (tenantId: string, branchId: string | null) =>
  tenantKey(tenantId, CATALOG_PREFIX, "categories", branchId ?? "_all");
const attrsKey = (tenantId: string, categoryId: string) =>
  tenantKey(tenantId, CATALOG_PREFIX, "attrs", categoryId);
const brandsKey = (
  tenantId: string,
  branchId: string | null,
  categoryId?: string,
) =>
  tenantKey(
    tenantId,
    CATALOG_PREFIX,
    "brands",
    branchId ?? "_all",
    categoryId ?? "_all",
  );

/**
 * Drop every cached catalog read for one tenant. Cheap because the prefix is
 * narrow (`…:t:<tenantId>:catalog:`) — SCAN over <100 keys in any realistic
 * tenant. Call from every mutation in lib/repo/catalog-admin.ts.
 */
export async function bustCatalogCache(tenantId: string): Promise<void> {
  await cacheBustPrefix(tenantKey(tenantId, CATALOG_PREFIX));
}

// ─────────────────────────────────────────────────────────────────────────────
// Read paths
// ─────────────────────────────────────────────────────────────────────────────

export async function listCategories(
  tenantId: string,
  branchId?: string | null,
): Promise<CategoryDescriptor[]> {
  return cacheRemember(
    categoriesKey(tenantId, branchId ?? null),
    CATALOG_TTL_SEC,
    () =>
      withTenant(tenantId, async (tx) => {
        const filters = [eq(categories.tenantId, tenantId)];
        if (branchId) filters.push(eq(categories.branchId, branchId));
        const rows = await tx
          .select()
          .from(categories)
          .where(and(...filters))
          .orderBy(asc(categories.position), asc(categories.label));
        return rows.map((r) => ({
          id: r.id,
          key: r.key,
          label: r.label,
          icon: r.icon,
          position: r.position,
          hasAttributes: r.hasAttributes,
        }));
      }),
  );
}

export async function listAttributesForCategory(
  tenantId: string,
  categoryId: string,
): Promise<CategoryAttribute[]> {
  return cacheRemember(attrsKey(tenantId, categoryId), CATALOG_TTL_SEC, () =>
    withTenant(tenantId, async (tx) => {
    const attrs = await tx
      .select()
      .from(categoryAttributes)
      .where(
        and(
          eq(categoryAttributes.tenantId, tenantId),
          eq(categoryAttributes.categoryId, categoryId),
        ),
      )
      .orderBy(asc(categoryAttributes.position), asc(categoryAttributes.label));

    if (attrs.length === 0) return [];

    const values = await tx
      .select()
      .from(categoryAttributeValues)
      .where(
        and(
          eq(categoryAttributeValues.tenantId, tenantId),
          inArray(
            categoryAttributeValues.attributeId,
            attrs.map((a) => a.id),
          ),
        ),
      )
      .orderBy(asc(categoryAttributeValues.position));

    return attrs.map((a) => ({
      id: a.id,
      categoryId: a.categoryId,
      key: a.key,
      label: a.label,
      position: a.position,
      required: a.required,
      values: values
        .filter((v) => v.attributeId === a.id)
        .map((v) => ({
          id: v.id,
          attributeId: v.attributeId,
          key: v.key,
          label: v.label,
          position: v.position,
        })),
    }));
    }),
  );
}

export async function listBrands(
  tenantId: string,
  branchId?: string | null,
  categoryId?: string,
): Promise<BrandDescriptor[]> {
  return cacheRemember(
    brandsKey(tenantId, branchId ?? null, categoryId),
    CATALOG_TTL_SEC,
    () =>
      withTenant(tenantId, async (tx) => {
        const filters = [eq(brands.tenantId, tenantId)];
        if (branchId) filters.push(eq(brands.branchId, branchId));
        if (categoryId) filters.push(eq(brands.categoryId, categoryId));
        const rows = await tx
          .select()
          .from(brands)
          .where(and(...filters))
          .orderBy(asc(brands.name));
      return rows.map((r) => ({ id: r.id, categoryId: r.categoryId, name: r.name }));
    }),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Products
// ─────────────────────────────────────────────────────────────────────────────

function rowToProduct(
  p: typeof products.$inferSelect,
  /** This product's attribute values, in the order they were read. */
  myValues: readonly (typeof productAttributeValues.$inferSelect)[],
  attrKeysById: Map<string, string>,
): Product {
  const attributes: Record<string, string> = {};
  for (const v of myValues) {
    const key = attrKeysById.get(v.attributeId);
    if (key) attributes[key] = v.valueLabel;
  }
  return {
    id: p.id,
    name: p.name,
    category: p.categoryId,
    gender: attributes.gender ?? "",
    attributes,
    brand: p.brand ?? undefined,
    quantity: p.quantity,
    price: Number(p.price),
    costPrice: p.costPrice ? Number(p.costPrice) : undefined,
    lowStockThreshold: p.lowStockThreshold,
    sku: p.sku ?? undefined,
    tags: p.tags ?? [],
    supplier: p.supplier ?? undefined,
    supplierId: p.supplierId ?? null,
    location: p.location ?? undefined,
    imageUrl: p.imageUrl ?? null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export async function listProducts(
  tenantId: string,
  /** When set, restricts to products owned by that branch. Null = every
   *  branch in the tenant (owner-only "all branches" view). */
  branchId?: string | null,
): Promise<Product[]> {
  return withTenant(tenantId, async (tx) => {
    const productFilters = [eq(products.tenantId, tenantId), isNull(products.archivedAt)];
    if (branchId) productFilters.push(eq(products.branchId, branchId));
    const ps = await tx
      .select()
      .from(products)
      .where(and(...productFilters))
      .orderBy(desc(products.createdAt));

    if (ps.length === 0) return [];

    // Every snapshot in the tenant, in one read: a full listing touches most
    // of them anyway, and one query beats an IN-list of every product id.
    const pavs = await tx
      .select()
      .from(productAttributeValues)
      .where(eq(productAttributeValues.tenantId, tenantId));

    return hydrateProducts(tx, tenantId, ps, pavs);
  });
}

type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];

// ─────────────────────────────────────────────────────────────────────────────
// One page of products (mobile list, search, SKU) without the whole catalogue
// ─────────────────────────────────────────────────────────────────────────────

/** Case-insensitive contains — the exact predicate the mobile search has
 *  always used (Arabic is unaffected by toLowerCase; it folds Latin text). */
function containsFolded(haystack: string | null | undefined, needle: string): boolean {
  return (haystack ?? "").toLowerCase().includes(needle);
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** (createdAt in ms DESC, id DESC) — the total order the cursor assumes. */
function compareNewestFirst(
  a: { createdAt: Date; id: string },
  b: { createdAt: Date; id: string },
): number {
  const d = b.createdAt.getTime() - a.createdAt.getTime();
  if (d !== 0) return d;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export interface ProductPageOptions {
  /** Exact SKU match, trimmed and case-folded. */
  sku?: string;
  /** Contains-match on name, SKU or brand, case-folded. */
  q?: string;
  /** Keyset cursor: rows strictly after (createdAt ms, id) in newest-first order. */
  cursor?: { at: number; id: string } | null;
  limit: number;
}

/**
 * One page of the branch catalogue with the same results, order, cursor and
 * total that filtering the full `listProducts()` list in memory produced —
 * without loading the whole catalogue (audit 2026-12, A2).
 *
 * - No filter: total by COUNT(*), page by keyset SQL on (createdAt truncated
 *   to ms, id) — milliseconds because the cursor and the old in-memory sort
 *   compared JS Dates.
 * - `sku` / `q`: SQL narrows to a superset of candidates with LIKE on the
 *   lower-cased columns, then the original JS predicate decides, so the
 *   matched set (and `total`) is exactly what it was. Candidates carry only
 *   the columns the predicate and the sort need.
 * - Only the page's products are hydrated (attributes, supplier name).
 */
export async function listProductsPage(
  tenantId: string,
  branchId: string | null | undefined,
  opts: ProductPageOptions,
): Promise<{ data: Product[]; hasMore: boolean; total: number }> {
  return withTenant(tenantId, async (tx) => {
    const scope = [eq(products.tenantId, tenantId), isNull(products.archivedAt)];
    if (branchId) scope.push(eq(products.branchId, branchId));
    const createdMs = sql`date_trunc('milliseconds', ${products.createdAt})`;

    let pageIds: string[];
    let hasMore: boolean;
    let total: number;

    if (opts.sku || opts.q) {
      let narrow: SQLWrapper;
      let exact: (c: { name: string; sku: string | null; brand: string | null }) => boolean;
      if (opts.sku) {
        const target = opts.sku.toLowerCase();
        narrow = sql`lower(${products.sku}) like ${`%${likeEscape(target)}%`}`;
        exact = (c) => (c.sku ?? "").trim().toLowerCase() === target;
      } else {
        const needle = opts.q!.toLowerCase();
        const pattern = `%${likeEscape(needle)}%`;
        narrow = sql`(lower(${products.name}) like ${pattern} or lower(${products.sku}) like ${pattern} or lower(${products.brand}) like ${pattern})`;
        exact = (c) => containsFolded(c.name, needle) || containsFolded(c.sku, needle) || containsFolded(c.brand, needle);
      }
      const candidates = await tx
        .select({
          id: products.id,
          createdAt: products.createdAt,
          name: products.name,
          sku: products.sku,
          brand: products.brand,
        })
        .from(products)
        .where(and(...scope, narrow));
      const matched = candidates.filter(exact).sort(compareNewestFirst);
      total = matched.length;
      const cur = opts.cursor;
      const after = cur
        ? matched.filter((p) => {
            const at = p.createdAt.getTime();
            return at !== cur.at ? at < cur.at : p.id < cur.id;
          })
        : matched;
      const slice = after.slice(0, opts.limit + 1);
      hasMore = slice.length > opts.limit;
      pageIds = slice.slice(0, opts.limit).map((p) => p.id);
    } else {
      const [{ n }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(products)
        .where(and(...scope));
      total = Number(n);
      const cur = opts.cursor;
      const keyset = cur
        ? sql`(${createdMs}, ${products.id}) < (to_timestamp(${cur.at / 1000}), ${cur.id}::uuid)`
        : undefined;
      const rows = await tx
        .select({ id: products.id })
        .from(products)
        .where(keyset ? and(...scope, keyset) : and(...scope))
        .orderBy(desc(createdMs), desc(products.id))
        .limit(opts.limit + 1);
      hasMore = rows.length > opts.limit;
      pageIds = rows.slice(0, opts.limit).map((r) => r.id);
    }

    if (pageIds.length === 0) return { data: [], hasMore: false, total };
    const ps = await tx
      .select()
      .from(products)
      .where(and(eq(products.tenantId, tenantId), inArray(products.id, pageIds)));
    const pavs = await tx
      .select()
      .from(productAttributeValues)
      .where(
        and(
          eq(productAttributeValues.tenantId, tenantId),
          inArray(productAttributeValues.productId, pageIds),
        ),
      );
    const hydrated = await hydrateProducts(tx, tenantId, ps, pavs);
    const byId = new Map(hydrated.map((p) => [p.id, p] as const));
    return { data: pageIds.map((id) => byId.get(id)!), hasMore, total };
  });
}

/**
 * The given products in the same shape and with the same tenant (and, when
 * set, branch) scope as `listProducts()` — so `getProductsByIds(t, b, [id])`
 * returns exactly what `(await listProducts(t, b)).find(p => p.id === id)`
 * did, without reading the whole catalogue (audit 2026-12, A14). Order
 * follows `ids`; unknown or out-of-scope ids are simply absent.
 */
export async function getProductsByIds(
  tenantId: string,
  branchId: string | null | undefined,
  ids: readonly string[],
): Promise<Product[]> {
  const unique = Array.from(new Set(ids));
  if (unique.length === 0) return [];
  return withTenant(tenantId, async (tx) => {
    const filters = [eq(products.tenantId, tenantId), inArray(products.id, unique)];
    if (branchId) filters.push(eq(products.branchId, branchId));
    const ps = await tx.select().from(products).where(and(...filters));
    if (ps.length === 0) return [];
    const pavs = await tx
      .select()
      .from(productAttributeValues)
      .where(
        and(
          eq(productAttributeValues.tenantId, tenantId),
          inArray(
            productAttributeValues.productId,
            ps.map((p) => p.id),
          ),
        ),
      );
    const hydrated = await hydrateProducts(tx, tenantId, ps, pavs);
    const byId = new Map(hydrated.map((p) => [p.id, p] as const));
    return unique.map((id) => byId.get(id)).filter((p): p is Product => !!p);
  });
}

/**
 * Low-stock and out-of-stock products only, in the database (audit 2026-12,
 * A3) — the exact partition the dashboard computed over the full list:
 * quantity = 0 is out of stock; 0 < quantity <= low_stock_threshold is low.
 * (Negative quantities match neither, as before.)
 */
export async function listLowStockProducts(
  tenantId: string,
  branchId?: string | null,
): Promise<Product[]> {
  return withTenant(tenantId, async (tx) => {
    const filters = [
      eq(products.tenantId, tenantId),
      isNull(products.archivedAt),
      sql`(${products.quantity} = 0 or (${products.quantity} > 0 and ${products.quantity} <= ${products.lowStockThreshold}))`,
    ];
    if (branchId) filters.push(eq(products.branchId, branchId));
    const ps = await tx
      .select()
      .from(products)
      .where(and(...filters))
      .orderBy(desc(products.createdAt));
    if (ps.length === 0) return [];
    const pavs = await tx
      .select()
      .from(productAttributeValues)
      .where(
        and(
          eq(productAttributeValues.tenantId, tenantId),
          inArray(
            productAttributeValues.productId,
            ps.map((p) => p.id),
          ),
        ),
      );
    return hydrateProducts(tx, tenantId, ps, pavs);
  });
}

/**
 * Turn raw product rows into the API's Product shape: attribute snapshots
 * keyed by attribute key, and the linked supplier's name folded into the
 * legacy `supplier` text field. Shared by the full listing and the scanner
 * lookup so the two can never disagree about what a Product looks like.
 */
async function hydrateProducts(
  tx: Tx,
  tenantId: string,
  ps: (typeof products.$inferSelect)[],
  pavs: (typeof productAttributeValues.$inferSelect)[],
): Promise<Product[]> {
  // Map attribute_id -> key for value snapshot
  const allAttrIds = Array.from(new Set(pavs.map((v) => v.attributeId)));
  const attrKeysById = new Map<string, string>();
  if (allAttrIds.length > 0) {
    const attrs = await tx
      .select({ id: categoryAttributes.id, key: categoryAttributes.key })
      .from(categoryAttributes)
      .where(
        and(
          eq(categoryAttributes.tenantId, tenantId),
          inArray(categoryAttributes.id, allAttrIds),
        ),
      );
    for (const a of attrs) attrKeysById.set(a.id, a.key);
  }

  // Resolve linked supplier names so the legacy `supplier` text field stays
  // populated for clients that filter/group on it.
  const supplierIds = Array.from(
    new Set(ps.map((p) => p.supplierId).filter((v): v is string => !!v)),
  );
  const supplierNamesById = new Map<string, string>();
  if (supplierIds.length > 0) {
    const rows = await tx
      .select({ id: suppliers.id, name: suppliers.name })
      .from(suppliers)
      .where(
        and(eq(suppliers.tenantId, tenantId), inArray(suppliers.id, supplierIds)),
      );
    for (const r of rows) supplierNamesById.set(r.id, r.name);
  }

  // Group the attribute values by product once (audit 2026-12, A1). The old
  // per-product `pavs.filter(...)` was O(products × values): ~800 ms of
  // pure CPU for a 10k-product store with one attribute each. Grouping keeps
  // each product's values in read order, so the output is identical.
  const pavsByProduct = new Map<string, (typeof productAttributeValues.$inferSelect)[]>();
  for (const v of pavs) {
    const list = pavsByProduct.get(v.productId);
    if (list) list.push(v);
    else pavsByProduct.set(v.productId, [v]);
  }
  const noValues: (typeof productAttributeValues.$inferSelect)[] = [];

  return ps.map((p) => {
    const product = rowToProduct(p, pavsByProduct.get(p.id) ?? noValues, attrKeysById);
    // Linked supplier name takes precedence over the legacy free-text field.
    if (p.supplierId) {
      const linked = supplierNamesById.get(p.supplierId);
      if (linked) product.supplier = linked;
    }
    return product;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Scanner lookup — one code, the whole tenant
// ─────────────────────────────────────────────────────────────────────────────

/** A catalogue row that carries a scanned code, and the branch whose shelf
 *  it is. `product.quantity` is that branch's on-hand count. */
export interface ProductAtBranch {
  product: Product;
  branchId: string;
  branchName: string;
}

/**
 * Mirror of `normalizeSku`'s strip set (lib/sales/scan-cart.ts SKU_STRIP_RE)
 * as a Postgres ARE bracket expression: whitespace, ASCII control bytes,
 * DEL, zero-width space/joiners and the BOM. NUL is omitted because a text
 * column cannot hold one.
 *
 * `\s` is NOT the same character class on the two sides: Postgres reads it
 * as [[:space:]], which (verified live) leaves U+00A0 in place, while JS
 * `\s` also covers NBSP, U+1680, U+2000–U+200A, U+2028/9, U+202F, U+205F
 * and U+3000. Those are enumerated here so a SKU pasted with an NBSP — the
 * write path only trims ASCII space — is still returned by the SQL
 * pre-filter for the JS confirmation pass to see.
 *
 * Kept next to its JS twin on purpose — if the web scanner's rule changes,
 * this must change with it, and the JS confirmation pass below is what
 * catches a drift between the two in the meantime.
 *
 * Inlined into the query as a LITERAL (not a bind parameter) because
 * migration 0053 builds products_tenant_norm_sku_idx on exactly this
 * expression, and the planner only matches an expression index when the
 * query's expression is textually identical — `$1` would never match.
 * tests/unit/sku-strip-index.test.ts pins the migration to this constant;
 * changing it means a new migration that rebuilds the index.
 */
export const SKU_STRIP_PG = String.raw`[\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\u0001-\u001F\u007F\u200B\u200C\u200D\uFEFF]`;

/** The indexed expression, `sku` substituted. Same text as 0053. */
export function normalisedSkuExpr(sku: SQLWrapper) {
  return sql<string>`lower(regexp_replace(${sku}, ${sql.raw(`'${SKU_STRIP_PG}'`)}, '', 'g'))`;
}

/**
 * Resolve a scanned code to every product row in the TENANT that carries it,
 * each with the branch that holds it.
 *
 * Replaces "load the branch catalogue and filter in memory" (what
 * /api/v1/products?barcode= did): one query on the tenant's products,
 * narrowed by the same normalisation the web scanner applies — case-folded,
 * decoder junk stripped, UPC-A ↔ EAN-13 collapsed — and only the matching
 * rows are hydrated. Reads the whole tenant, not one branch, because the
 * question a scan really asks is "do we have this, and where": the Maadi
 * till scanning a code that only Nasr City stocks should hear "Nasr City has
 * 5", not "not found, create it".
 *
 * Normalisation happens on BOTH sides. SQL does the bulk of it — lower() and
 * the strip regex on the stored sku, the leading-zero collapse by asking for
 * both spellings — and `normalizeSku` re-checks every returned row, so the
 * result set is exactly what the web's in-memory filter would have produced.
 *
 * Ordered so the caller can take the first row as "the" match: rows with
 * stock first, then by branch name, then by created_at, so the answer is
 * stable across calls.
 */
export async function findProductBySku(
  tenantId: string,
  rawCode: string,
): Promise<ProductAtBranch[]> {
  const target = normalizeSku(rawCode);
  if (!target) return [];

  // normalizeSku turns a 13-digit "0"+UPC-A into the 12 digits, so a stored
  // sku may be either spelling. Asking for both keeps the collapse in SQL.
  const candidates = /^\d{12}$/.test(target) ? [target, `0${target}`] : [target];

  return withTenant(tenantId, async (tx) => {
    const rows = await tx
      .select({ product: products, branchName: branches.name })
      .from(products)
      .innerJoin(branches, eq(branches.id, products.branchId))
      .where(
        and(
          eq(products.tenantId, tenantId),
          inArray(normalisedSkuExpr(products.sku), candidates),
        ),
      )
      .orderBy(
        desc(sql`${products.quantity} > 0`),
        asc(branches.name),
        asc(products.createdAt),
      );

    // The JS rule is the contract; SQL was the pre-filter.
    const confirmed = rows.filter(
      (r) => normalizeSku(r.product.sku ?? "") === target,
    );
    if (confirmed.length === 0) return [];

    const ids = confirmed.map((r) => r.product.id);
    const pavs = await tx
      .select()
      .from(productAttributeValues)
      .where(
        and(
          eq(productAttributeValues.tenantId, tenantId),
          inArray(productAttributeValues.productId, ids),
        ),
      );
    const hydrated = await hydrateProducts(
      tx,
      tenantId,
      confirmed.map((r) => r.product),
      pavs,
    );

    return hydrated.map((product, i) => ({
      product,
      branchId: confirmed[i]!.product.branchId,
      branchName: confirmed[i]!.branchName,
    }));
  });
}

export interface AddProductInput {
  name: string;
  categoryId: string;
  brand?: string;
  quantity: number;
  price: number;
  costPrice?: number;
  lowStockThreshold: number;
  sku?: string;
  tags?: string[];
  supplier?: string;
  supplierId?: string | null;
  location?: string;
  /** Relative upload URL from POST /api/uploads/product-image. */
  imageUrl?: string | null;
  /** attribute_value_id list — one per category attribute. */
  attributeValueIds?: string[];
}

export async function addProduct(
  tenantId: string,
  branchId: string,
  input: AddProductInput,
): Promise<{ id: string }> {
  return withTenant(tenantId, async (tx) => {
    // SEC-28 / A2-10: body-supplied foreign keys must belong to this tenant
    // (FK checks bypass RLS, so a foreign id would otherwise be stored).
    if (!(await ownsCategory(tx, tenantId, input.categoryId))) {
      throw new DomainError("CATEGORY_NOT_FOUND", 400);
    }
    if (input.supplierId && !(await ownsSupplier(tx, tenantId, input.supplierId))) {
      throw new DomainError("SUPPLIER_NOT_FOUND", 400);
    }
    // Resolve attribute snapshots up front so we can validate they all belong
    // to this tenant + the chosen category.
    let snapshotRows: { attributeId: string; valueId: string; valueLabel: string }[] = [];
    if (input.attributeValueIds && input.attributeValueIds.length > 0) {
      const valueRows = await tx
        .select({
          id: categoryAttributeValues.id,
          attributeId: categoryAttributeValues.attributeId,
          label: categoryAttributeValues.label,
        })
        .from(categoryAttributeValues)
        .innerJoin(
          categoryAttributes,
          eq(categoryAttributes.id, categoryAttributeValues.attributeId),
        )
        .where(
          and(
            eq(categoryAttributeValues.tenantId, tenantId),
            eq(categoryAttributes.categoryId, input.categoryId),
            inArray(categoryAttributeValues.id, input.attributeValueIds),
          ),
        );

      snapshotRows = valueRows.map((v) => ({
        attributeId: v.attributeId,
        valueId: v.id,
        valueLabel: v.label,
      }));
    }

    const [created] = await tx
      .insert(products)
      .values({
        tenantId,
        branchId,
        categoryId: input.categoryId,
        name: input.name,
        brand: input.brand ?? null,
        quantity: input.quantity,
        price: String(input.price),
        costPrice: input.costPrice != null ? String(input.costPrice) : null,
        lowStockThreshold: input.lowStockThreshold,
        sku: input.sku ?? null,
        tags: input.tags ?? [],
        supplier: input.supplier ?? null,
        supplierId: input.supplierId ?? null,
        location: input.location ?? null,
        imageUrl: input.imageUrl ?? null,
      })
      .returning({ id: products.id });

    if (snapshotRows.length > 0) {
      await tx.insert(productAttributeValues).values(
        snapshotRows.map((s) => ({
          productId: created.id,
          attributeId: s.attributeId,
          valueId: s.valueId,
          valueLabel: s.valueLabel,
          tenantId,
          branchId,
        })),
      );
    }

    await tx.insert(productHistory).values({
      tenantId,
      productId: created.id,
      productName: input.name,
      type: "created",
      delta: input.quantity,
      quantityAfter: input.quantity,
    });

    return { id: created.id };
  });
}

/**
 * Deletes the product; false when no row matched (the route answers 404).
 * A product that has sales cannot be removed (sales.product_id is RESTRICT,
 * and the history must stay), so it is archived instead: it leaves every
 * catalogue list, count and stock alert, and its sales keep pointing at it.
 */
export async function deleteProduct(tenantId: string, id: string): Promise<boolean> {
  const deleted = await withTenant(tenantId, async (tx) => {
    const [sold] = await tx
      .select({ one: sql<number>`1` })
      .from(sales)
      .where(and(eq(sales.tenantId, tenantId), eq(sales.productId, id)))
      .limit(1);
    if (sold) {
      const [row] = await tx
        .update(products)
        .set({ archivedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(products.tenantId, tenantId), eq(products.id, id), isNull(products.archivedAt)))
        .returning({ id: products.id });
      return row ? { imageUrl: null } : null;
    }
    const [row] = await tx
      .delete(products)
      .where(and(eq(products.tenantId, tenantId), eq(products.id, id)))
      .returning({ imageUrl: products.imageUrl });
    return row ?? null;
  });
  if (!deleted) return false;
  await discardProductImage(tenantId, deleted.imageUrl ?? null);
  return true;
}

const IMAGE_URL_PREFIX = "/api/uploads/product-image/";

/**
 * Best-effort removal of a product photo the row no longer points at, so
 * replacing or clearing a photo does not leave the old file on the VPS
 * forever. Runs AFTER the transaction commits; a filesystem failure is logged
 * and never fails the request that already succeeded.
 */
async function discardProductImage(
  tenantId: string,
  url: string | null | undefined,
): Promise<void> {
  if (!url || !url.startsWith(`${IMAGE_URL_PREFIX}${tenantId}/products/`)) return;
  try {
    await deleteTenantUpload(tenantId, url.slice(IMAGE_URL_PREFIX.length));
  } catch (err) {
    logger.warn({ event: "product.image.discard_failed", tenantId, url, err: String(err) });
  }
}

export interface UpdateProductInput {
  name?: string;
  brand?: string | null;
  quantity?: number;
  price?: number;
  costPrice?: number | null;
  lowStockThreshold?: number;
  sku?: string | null;
  tags?: string[];
  supplier?: string | null;
  supplierId?: string | null;
  location?: string | null;
  /** Null clears the photo. */
  imageUrl?: string | null;
  /** Re-categorise the product. Caller is trusted to pass a category id
   *  that belongs to the same tenant — RLS would reject otherwise. */
  categoryId?: string;
}

/**
 * Applies the patch; false when no row matched (the route answers 404 — the
 * `before` select below is the lookup, so callers need none of their own).
 */
export async function updateProduct(
  tenantId: string,
  id: string,
  patch: UpdateProductInput,
  /** M-2 (second review): who changed it and through which path. Every
   *  list-price change is written to the append-only product_price_changes
   *  trail (with or without this; without it the actor is unknown) and, when
   *  given, a `product.price_change` activity row carries old → new price
   *  (and cost, which the activity API strips for viewers without
   *  view_cost). */
  audit?: PriceChangeAudit,
): Promise<boolean> {
  const result = await withTenant(tenantId, async (tx) => {
    const set: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.brand !== undefined) set.brand = patch.brand;
    if (patch.quantity !== undefined) set.quantity = patch.quantity;
    if (patch.price !== undefined) set.price = String(patch.price);
    if (patch.costPrice !== undefined)
      set.costPrice = patch.costPrice == null ? null : String(patch.costPrice);
    if (patch.lowStockThreshold !== undefined)
      set.lowStockThreshold = patch.lowStockThreshold;
    if (patch.sku !== undefined) set.sku = patch.sku;
    if (patch.tags !== undefined) set.tags = patch.tags;
    if (patch.supplier !== undefined) set.supplier = patch.supplier;
    if (patch.supplierId !== undefined) set.supplierId = patch.supplierId;
    if (patch.location !== undefined) set.location = patch.location;
    if (patch.imageUrl !== undefined) set.imageUrl = patch.imageUrl;
    if (patch.categoryId !== undefined) set.categoryId = patch.categoryId;

    // SEC-28 / A2-10: same foreign-key ownership rule as addProduct.
    if (patch.categoryId && !(await ownsCategory(tx, tenantId, patch.categoryId))) {
      throw new DomainError("CATEGORY_NOT_FOUND", 400);
    }
    if (patch.supplierId && !(await ownsSupplier(tx, tenantId, patch.supplierId))) {
      throw new DomainError("SUPPLIER_NOT_FOUND", 400);
    }

    const [before] = await tx
      .select({
        name: products.name,
        quantity: products.quantity,
        imageUrl: products.imageUrl,
        price: products.price,
        costPrice: products.costPrice,
      })
      .from(products)
      .where(and(eq(products.tenantId, tenantId), eq(products.id, id)));

    if (!before) return null;

    await tx
      .update(products)
      .set(set)
      .where(and(eq(products.tenantId, tenantId), eq(products.id, id)));

    // M-2: the list-price trail (and the restore-side sale check).
    const priceMoved =
      patch.price !== undefined && toPiasters(patch.price) !== toPiasters(before.price);
    if (priceMoved) {
      await recordPriceChange(tx, {
        tenantId,
        productId: id,
        oldPrice: before.price,
        newPrice: patch.price!,
        audit: audit ?? { actorUserId: null, source: "product_patch" },
      });
    }
    const costMoved =
      patch.costPrice !== undefined &&
      (patch.costPrice == null ? null : toPiasters(patch.costPrice)) !==
        (before.costPrice == null ? null : toPiasters(before.costPrice));

    if (patch.quantity !== undefined && patch.quantity !== before.quantity) {
      const delta = patch.quantity - before.quantity;
      await tx.insert(productHistory).values({
        tenantId,
        productId: id,
        productName: before.name,
        type: delta > 0 ? "restocked" : "decreased",
        delta,
        quantityAfter: patch.quantity,
      });
    } else {
      await tx.insert(productHistory).values({
        tenantId,
        productId: id,
        productName: patch.name ?? before.name,
        type: "updated",
      });
    }
    // The previous file, once the row no longer references it.
    const replacedImage =
      patch.imageUrl !== undefined && before.imageUrl && before.imageUrl !== patch.imageUrl
        ? before.imageUrl
        : null;
    const priceChange =
      priceMoved || costMoved
        ? {
            name: patch.name ?? before.name,
            ...(priceMoved
              ? { price: { from: Number(before.price), to: Number(patch.price) } }
              : {}),
            ...(costMoved
              ? {
                  costPrice: {
                    from: before.costPrice == null ? null : Number(before.costPrice),
                    to: patch.costPrice == null ? null : Number(patch.costPrice),
                  },
                }
              : {}),
          }
        : null;
    return { replacedImage, priceChange };
  });
  if (!result) return false;
  await discardProductImage(tenantId, result.replacedImage);
  if (audit && result.priceChange) {
    const { name, ...change } = result.priceChange;
    logActivity({
      tenantId,
      actorUserId: audit.actorUserId,
      action: "product.price_change",
      category: "product",
      entityType: "product",
      entityId: id,
      entityLabel: name,
      // `costPrice` is a COST_KEY: GET /api/activity strips it for viewers
      // without view_cost.
      metadata: { ...change, source: audit.source },
    });
  }
  return true;
}

export async function bulkUpdateProducts(
  tenantId: string,
  ids: string[],
  patch: UpdateProductInput,
  audit?: PriceChangeAudit,
): Promise<void> {
  for (const id of ids) {
    await updateProduct(tenantId, id, patch, audit);
  }
}

export async function bulkDeleteProducts(
  tenantId: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  await withTenant(tenantId, async (tx) => {
    await tx
      .delete(products)
      .where(
        and(eq(products.tenantId, tenantId), inArray(products.id, ids)),
      );
  });
}

export async function adjustProductQuantity(
  tenantId: string,
  productId: string,
  delta: number,
): Promise<number> {
  return withTenant(tenantId, async (tx) =>
    _applyAdjustment(tx, tenantId, productId, delta).then((r) => r.newQuantity),
  );
}

/**
 * Internal, transaction-scoped adjustment. Callers that already hold a
 * `withTenant` transaction (e.g. the inventory-count confirm handler, which
 * reconciles many products in one atomic step) call this directly so a loop
 * of adjustments commits or rolls back together — no nested transactions,
 * one row lock per product, one `product_history` row per real change.
 *
 * Returns the new quantity AND the product_history row id — so the caller
 * can link it in an audit table (inventory_count_reconciliations) without a
 * follow-up read.
 *
 * `opts.note` is passed through to the history row; useful for marking a
 * movement as "inventory_count:<id>" so the owner can trace a quantity
 * change back to the count that caused it.
 */
export async function _applyAdjustment(
  tx: Parameters<Parameters<typeof withTenant>[1]>[0],
  tenantId: string,
  productId: string,
  delta: number,
  opts?: { note?: string; createdByUserId?: string },
): Promise<{ newQuantity: number; productHistoryId: string | null }> {
  // `SELECT … FOR UPDATE` serializes against every other writer of this row:
  // sales/returns/receives/other adjusts. Guarantees the next read sees our
  // UPDATE and that a concurrent confirm on the same count waits for us.
  const [before] = await tx
    .select({ name: products.name, quantity: products.quantity })
    .from(products)
    .where(and(eq(products.tenantId, tenantId), eq(products.id, productId)))
    .for("update");
  if (!before) throw new Error("المنتج غير موجود");

  if (delta === 0) {
    return { newQuantity: before.quantity, productHistoryId: null };
  }

  const next = Math.max(0, before.quantity + delta);
  await tx
    .update(products)
    .set({ quantity: next, updatedAt: new Date() })
    .where(and(eq(products.tenantId, tenantId), eq(products.id, productId)));

  const [history] = await tx
    .insert(productHistory)
    .values({
      tenantId,
      productId,
      productName: before.name,
      type: delta >= 0 ? "restocked" : "decreased",
      delta,
      quantityAfter: next,
      note: opts?.note ?? null,
    })
    .returning({ id: productHistory.id });

  return { newQuantity: next, productHistoryId: history?.id ?? null };
}

/**
 * Move a set of products to a new category (used by inventory bulk action).
 * Drops attribute snapshots since the new category may have a different
 * attribute schema.
 */
export async function bulkChangeCategory(
  tenantId: string,
  ids: string[],
  newCategoryId: string,
): Promise<void> {
  if (ids.length === 0) return;
  await withTenant(tenantId, async (tx) => {
    await tx
      .delete(productAttributeValues)
      .where(
        and(
          eq(productAttributeValues.tenantId, tenantId),
          inArray(productAttributeValues.productId, ids),
        ),
      );
    await tx
      .update(products)
      .set({ categoryId: newCategoryId, updatedAt: new Date() })
      .where(and(eq(products.tenantId, tenantId), inArray(products.id, ids)));
  });
}

export async function listProductHistory(
  tenantId: string,
  productId: string,
) {
  return withTenant(tenantId, async (tx) => {
    const rows = await tx
      .select()
      .from(productHistory)
      .where(
        and(
          eq(productHistory.tenantId, tenantId),
          eq(productHistory.productId, productId),
        ),
      )
      .orderBy(sql`${productHistory.createdAt} desc`);
    return rows.map((r) => ({
      id: r.id,
      productId: r.productId,
      productName: r.productName,
      type: r.type as
        | "created"
        | "updated"
        | "restocked"
        | "decreased"
        | "sold"
        | "returned",
      delta: r.delta ?? undefined,
      quantityAfter: r.quantityAfter ?? undefined,
      note: r.note ?? undefined,
      createdAt: r.createdAt,
    }));
  });
}

/**
 * Apply a price multiplier to a set of products in a single tx.
 */
export async function bulkScalePrice(
  tenantId: string,
  ids: string[],
  multiplier: number,
): Promise<void> {
  if (ids.length === 0) return;
  await withTenant(tenantId, async (tx) => {
    await tx.execute(sql`
      update products
        set price = round(price * ${multiplier}::numeric, 2),
            updated_at = now()
        where tenant_id = ${tenantId}
          and id = any(${ids}::uuid[])
    `);
  });
}

/**
 * Append a tag to each of the given products (no-op if it's already there).
 */
export async function bulkAddTag(
  tenantId: string,
  ids: string[],
  tag: string,
): Promise<void> {
  if (ids.length === 0 || !tag) return;
  await withTenant(tenantId, async (tx) => {
    await tx.execute(sql`
      update products
        set tags = array(select distinct unnest(tags || array[${tag}])),
            updated_at = now()
        where tenant_id = ${tenantId}
          and id = any(${ids}::uuid[])
    `);
  });
}

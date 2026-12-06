/**
 * Audit 2026-12, A6 — GET /api/v1/customers now narrows a search to the
 * matching customers before aggregating, and takes the first page's total
 * from COUNT(*) OVER () instead of a second aggregation query. Every page,
 * cursor, total and field must equal what the OLD query produced. The old
 * query (search in HAVING via bool_or(COALESCE(...)), separate COUNT) is the
 * reference below, run against the same data.
 *
 * Real DB (skipped unless DATABASE_URL names a "test" database).
 */
import { NextRequest } from "next/server";
import { eq, sql, type SQL } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { OWNER_SALE_AUTHORITY } from "./helpers/sale-authority";

const ctx = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));
vi.mock("@/lib/api/auth-helpers", () => ({ requireTenantWithBranch: async () => ({ ok: true, ctx: ctx.value }) }));
vi.mock("@/lib/api/tenant-rate-limit", () => ({ checkTenantRateLimit: async () => ({ ok: true }) }));

const { db, withTenant } = await import("@/lib/db");
const { branches, categories, sales, shopSettings, tenantMembers, tenants, users } = await import("@/lib/db/schema");
const { addProduct } = await import("@/lib/repo/catalog");
const { recordCartSale } = await import("@/lib/repo/operations");
const { seedCornerStorePreset } = await import("@/lib/seeds/cornerstore");
const { normalizeEgyptPhoneAny } = await import("@/lib/validators/egypt");
const { LAST_PURCHASE_AT_TO_CHAR, decodeCustomerCursor, encodeCustomerCursor } = await import("@/lib/repo/customer-cursor");
const { GET } = await import("@/app/api/v1/customers/route");

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
let tenantId: string;
let branchId: string;

// ── The OLD route query, verbatim in substance ──────────────────────────────
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (ch) => `\\${ch}`);
const asciiDigits = (s: string) =>
  s.replace(/[٠-٩۰-۹]/g, (ch) => {
    const cp = ch.codePointAt(0)!;
    return String(cp - (cp <= 0x0669 ? 0x0660 : 0x06f0));
  });
function oldSearch(raw: string): SQL | null {
  const q = raw.trim();
  if (!q) return null;
  const clauses: SQL[] = [];
  const canonical = normalizeEgyptPhoneAny(q);
  const digitsOnly = sql`regexp_replace(customer_phone, '[^0-9]', '', 'g')`;
  if (canonical) {
    clauses.push(sql`${digitsOnly} LIKE ${`%${canonical.slice(3)}`}`);
  } else {
    const typed = asciiDigits(q).replace(/[^0-9]/g, "");
    for (const f of new Set([typed, typed.replace(/^0+/, ""), typed.replace(/^20/, "")].filter((f) => f.length >= 3)))
      clauses.push(sql`${digitsOnly} LIKE ${`%${f}%`}`);
  }
  clauses.push(sql`bool_or(COALESCE(customer_name, '') ILIKE ${`%${escapeLike(q)}%`})`);
  return sql`(${sql.join(clauses, sql` OR `)})`;
}
async function oldPage(q: string | null, cursorRaw: string | null, limit: number) {
  const searchFilter = q ? oldSearch(q) : null;
  const cursor = decodeCustomerCursor(cursorRaw ?? undefined);
  const baseWhere = sql`WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND is_returned = false AND customer_phone IS NOT NULL AND btrim(customer_phone) <> ''`;
  const havingParts: SQL[] = [];
  if (searchFilter) havingParts.push(searchFilter);
  if (cursor) havingParts.push(sql`(MAX(sale_date), customer_phone) < (${cursor.lastPurchaseAt}::timestamptz, ${cursor.phone})`);
  const having = havingParts.length ? sql`HAVING ${sql.join(havingParts, sql` AND `)}` : sql``;
  return withTenant(tenantId, async (tx) => {
    const rows = (await tx.execute(sql`
      SELECT customer_phone AS phone,
        (array_agg(customer_name ORDER BY sale_date DESC, id DESC) FILTER (WHERE customer_name IS NOT NULL AND btrim(customer_name) <> ''))[1] AS name,
        SUM(CAST(total_price AS numeric(14,2)))::text AS total_spend,
        COUNT(DISTINCT COALESCE(invoice_id, id::text))::int AS invoice_count,
        MAX(sale_date) AS last_purchase_at,
        to_char(MAX(sale_date) AT TIME ZONE 'UTC', ${LAST_PURCHASE_AT_TO_CHAR}) AS last_purchase_at_iso,
        COALESCE(SUM(GREATEST(CAST(total_price AS numeric(14,2)) - amount_paid, 0)), 0)::text AS outstanding,
        MIN(sale_date) FILTER (WHERE CAST(total_price AS numeric(14,2)) - amount_paid > 0) AS oldest_unpaid_at
      FROM sales ${baseWhere} GROUP BY customer_phone ${having}
      ORDER BY MAX(sale_date) DESC, customer_phone DESC LIMIT ${limit + 1}`)) as unknown as Array<Record<string, string | number | null>>;
    let total: number | null = null;
    if (!cursor) {
      const [row] = (await tx.execute(sql`SELECT COUNT(*)::int AS total FROM (SELECT customer_phone FROM sales ${baseWhere} GROUP BY customer_phone ${searchFilter ? sql`HAVING ${searchFilter}` : sql``}) g`)) as unknown as Array<{ total: number }>;
      total = row?.total ?? 0;
    }
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const toIso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
    return {
      data: page.map((r) => ({
        phone: r.phone, name: r.name, totalSpend: Number(r.total_spend), invoiceCount: r.invoice_count,
        lastPurchaseAt: toIso(r.last_purchase_at), outstanding: Number(r.outstanding), oldestUnpaidAt: toIso(r.oldest_unpaid_at),
      })),
      nextCursor: hasMore && last ? encodeCustomerCursor({ lastPurchaseAt: last.last_purchase_at_iso as string, phone: last.phone as string }) : null,
      total,
    };
  });
}
// ────────────────────────────────────────────────────────────────────────────

async function newPage(q: string | null, cursor: string | null, limit: number) {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (q !== null) qs.set("q", q);
  if (cursor) qs.set("cursor", cursor);
  const res = await GET(new NextRequest(`http://localhost/api/v1/customers?${qs}`));
  expect(res.status).toBe(200);
  const j = await res.json();
  return { data: j.data, nextCursor: j.nextCursor, total: j.total };
}

beforeAll(async () => {
  if (!hasTestDb) return;
  const tag = Math.random().toString(36).slice(2, 8);
  const made = await db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `v1cust-${tag}@iso.test`, name: "V1Cust", passwordHash: "x" }).returning({ id: users.id });
    const [t] = await tx.insert(tenants).values({ name: "V1Cust", slug: `v1cust-${tag}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t!.id}, true)`);
    const [b] = await tx.insert(branches).values({ tenantId: t!.id, slug: "main", name: "الفرع الرئيسي", isPrimary: true }).returning({ id: branches.id });
    await tx.insert(tenantMembers).values({ tenantId: t!.id, userId: u!.id, role: "owner" });
    await tx.insert(shopSettings).values({ tenantId: t!.id, branchId: b!.id, shopName: "V1Cust" });
    await seedCornerStorePreset(tx, t!.id, b!.id);
    return { tenantId: t!.id, branchId: b!.id, userId: u!.id };
  });
  tenantId = made.tenantId;
  branchId = made.branchId;
  ctx.value = { tenantId, branchId, branchName: "الفرع الرئيسي", userId: made.userId, role: "owner", permissions: [] };
  const [cat] = await withTenant(tenantId, (tx) => tx.select({ id: categories.id }).from(categories).where(eq(categories.tenantId, tenantId)).limit(1));
  const { id: productId } = await addProduct(tenantId, branchId, { name: "V1 item", categoryId: cat!.id, quantity: 10_000, price: 25, lowStockThreshold: 0 });
  const people = [
    { name: "أحمد محمود", phone: "+201001234567" }, { name: "Mona Ali", phone: "+201001234568" }, { name: "mona", phone: "+201112223334" },
    { name: undefined, phone: "+201223334445" }, { name: "  ", phone: "+201556667778" }, { name: "Sara 100%_x", phone: "+201009998887" },
    { name: "أحمد", phone: "+201001234567" }, { name: "Karim", phone: "+201234567890" },
  ];
  for (let i = 0; i < 48; i++) {
    const p = people[i % people.length]!;
    await recordCartSale(tenantId, [{ productId, quantity: 1 + (i % 3), pricePerUnit: 25 + (i % 4) * 0.35 }], {
      branchId, recordedByUserId: made.userId, authority: OWNER_SALE_AUTHORITY, recordedByRole: "owner",
      paymentMethod: i % 4 === 0 ? "deferred" : "cash", amountPaidNow: i % 8 === 0 ? 10.07 : 0,
      customerName: p.name, customerPhone: p.phone, invoiceId: `INV-V1-${tag}-${Math.floor(i / 2)}`,
      customDate: new Date(Date.UTC(2026, 1, 1 + (i % 20), 9, i)),
    });
  }
  // Two customers sharing MAX(sale_date) to the microsecond (cursor tiebreak), and a returned line.
  await withTenant(tenantId, async (tx) => {
    await tx.execute(sql`update sales set sale_date = '2026-03-01 12:00:00.123456+00' where tenant_id = ${tenantId} and customer_phone in ('+201112223334', '+201223334445')`);
    const [one] = await tx.select({ id: sales.id }).from(sales).where(eq(sales.customerPhone, "+201234567890")).limit(1);
    await tx.update(sales).set({ isReturned: true }).where(eq(sales.id, one!.id));
  });
});

describe.skipIf(!hasTestDb)("GET /api/v1/customers ≡ the old query", () => {
  it.each([null, "أحم", "mona", "MONA", "%", "_", "100%", "0100", "1234567", "+201001234567", "01001234568", "٠١٠٠", "zzz"])(
    "q=%j: every page, cursor, total and field identical (limit 3)",
    async (q) => {
      let curOld: string | null = null;
      let curNew: string | null = null;
      for (let guard = 0; guard < 20; guard++) {
        const o = await oldPage(q, curOld, 3);
        const n = await newPage(q, curNew, 3);
        expect(n).toEqual(o);
        if (!o.nextCursor) break;
        curOld = o.nextCursor;
        curNew = n.nextCursor;
      }
    },
  );
});

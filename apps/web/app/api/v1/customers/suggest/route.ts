// GET /api/v1/customers/suggest?q=…  — customer picker at the till.
//
// Up to 8 past customers of THIS branch whose name contains q, or whose
// phone contains the digits of q. One row per phone, the most recent name
// that phone was sold under. Cheap on purpose (it fires while the cashier
// types): the predicate is a plain ILIKE / LIKE on the columns so the
// trigram indexes from migration 0077 serve it, nothing is aggregated, and
// the client debounces and caches. The full customer list with totals stays
// on /api/v1/customers.

import { NextRequest, NextResponse } from "next/server";
import { sql, type SQL } from "drizzle-orm";
import { requireTenantWithBranch } from "@/lib/api/auth-helpers";
import { checkTenantRateLimit } from "@/lib/api/tenant-rate-limit";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/permissions";
import { normalizeDigits } from "@matgary/domain/collections/normalize";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LIMIT = 8;

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** Arabic-Indic / Persian digits → ASCII (same ranges as /api/v1/customers). */
function asciiDigits(s: string): string {
  // The shared digit folder (input-validation pass) — same two ranges.
  return normalizeDigits(s);
}

export async function GET(req: NextRequest) {
  const r = await requireTenantWithBranch();
  if (!r.ok) return r.response;
  if (!can(r.ctx, "record_sales") && !can(r.ctx, "view_customers")) {
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  }
  const rl = await checkTenantRateLimit(r.ctx.tenantId, "list.default");
  if (!rl.ok) return rl.response;

  const q = (req.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 60);
  if (q.length < 2) return NextResponse.json({ data: [] });

  const clauses: SQL[] = [sql`s.customer_name ILIKE ${`%${escapeLike(q)}%`}`];
  // Phone fragment: digits only, leading 0 dropped (phones are stored
  // canonical +20…), at least 3 digits so "01" doesn't match everyone.
  const digits = asciiDigits(q).replace(/[^0-9]/g, "").replace(/^0+/, "").replace(/^20(?=\d{9,})/, "");
  if (digits.length >= 3) clauses.push(sql`s.customer_phone LIKE ${`%${digits}%`}`);

  const rows = (await withTenant(r.ctx.tenantId, (tx) =>
    tx.execute(sql`
      SELECT phone, name, last_at FROM (
        SELECT DISTINCT ON (s.customer_phone)
               s.customer_phone AS phone,
               s.customer_name  AS name,
               s.sale_date      AS last_at
          FROM sales s
         WHERE s.tenant_id = ${r.ctx.tenantId}
           AND s.branch_id = ${r.ctx.branchId}
           AND s.customer_phone IS NOT NULL
           AND (${sql.join(clauses, sql` OR `)})
         ORDER BY s.customer_phone, s.sale_date DESC
      ) x
      ORDER BY last_at DESC
      LIMIT ${LIMIT}
    `),
  )) as unknown as { phone: string; name: string | null; last_at: Date | string }[];

  return NextResponse.json({
    data: rows.map((row) => ({ phone: row.phone, name: row.name })),
  });
}

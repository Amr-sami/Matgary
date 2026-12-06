// SEC-20 — AI read-tool gates, central money redaction, and import binding.
// Real Postgres, real tool registry (executeTool), no LLM.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { withTenant } from "@/lib/db";
import { aiImportSessions, products } from "@/lib/db/schema";
import { executeTool } from "@/lib/ai/tools";
import type { AgentContext } from "@/lib/ai/context";
import { LEVEL_PERMISSIONS, type Permission } from "@/lib/permissions";
import { ingestFile, ImportError, loadRows } from "@/lib/ai/import/session";
import { importRowsHash } from "@/lib/ai/import/binding";
import { executeImport } from "@/lib/ai/import/execute";
import { consumePending } from "@/lib/ai/write/pending";
import type { ToolResult } from "@/lib/ai/tools/types";

import { seedPayrollTenant, seedProduct, recordSale, type PayrollTenantSeed } from "./payroll-fixtures";

let T: PayrollTenantSeed;
let productId = "";

function ctx(role: "owner" | "staff", permissions: string[]): AgentContext {
  return {
    tenantId: T.tenantId,
    userId: T.ownerId,
    role,
    permissions: permissions as Permission[],
    locale: "en",
  } as AgentContext;
}
const owner = () => ctx("owner", []);
const admin = () => ctx("staff", LEVEL_PERMISSIONS.admin);

function keysDeep(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      keysDeep(x, out);
    }
  }
  return out;
}

beforeAll(async () => {
  T = await seedPayrollTenant("secai");
  process.env.AUTH_SECRET ||= "test-secret-for-sec-ai-visibility-0123456789";
  productId = await seedProduct(T.tenantId, {
    branchId: T.branchId,
    categoryId: T.categoryId,
    name: "Cost Gadget",
    price: 100,
    cost: 60,
  });
  await recordSale(T.tenantId, {
    productId,
    categoryId: T.categoryId,
    recordedByUserId: T.ownerId,
    totalPrice: 100,
    saleDate: new Date(Date.now() - 60_000),
    branchId: T.branchId,
  });
});

afterAll(async () => {
  await T?.cleanup();
});

describe("SEC-20 read-tool gates", () => {
  const INSIGHTS_TOOLS = [
    ["get_sales_overview", '{"period":"month"}'],
    ["get_sales_trend", "{}"],
    ["get_sales_comparison", "{}"],
    ["get_top_brands", "{}"],
    ["get_payment_mix", "{}"],
    ["render_sales_summary", '{"period":"month"}'],
  ] as const;

  it.each(INSIGHTS_TOOLS)("%s → FORBIDDEN for use_ai_agent without view_insights", async (name, args) => {
    const r = await executeTool(ctx("staff", ["use_ai_agent"]), name, args);
    expect(r).toMatchObject({ ok: false, error: "FORBIDDEN" });
  });

  it("get_payroll_summary needs manage_payroll, not view_financials", async () => {
    const r = await executeTool(ctx("staff", ["use_ai_agent", "view_financials"]), "get_payroll_summary", "{}");
    expect(r).toMatchObject({ ok: false, error: "FORBIDDEN", reason: expect.stringContaining("manage_payroll") });
  });

  it("get_inventory_value (valuation at cost) needs view_cost: admin refused, owner allowed", async () => {
    expect(await executeTool(admin(), "get_inventory_value", "{}")).toMatchObject({ ok: false, error: "FORBIDDEN" });
    const ok = await executeTool(owner(), "get_inventory_value", "{}");
    expect(ok.ok).toBe(true);
  });

  it("get_supplier_price_history: view_purchases alone refused; manage_purchases allowed past the gate", async () => {
    const args = JSON.stringify({ supplier_id: T.tenantId, product_id: productId });
    expect(
      await executeTool(ctx("staff", ["use_ai_agent", "view_purchases"]), "get_supplier_price_history", args),
    ).toMatchObject({ ok: false, error: "FORBIDDEN" });
    const r = await executeTool(
      ctx("staff", ["use_ai_agent", "view_purchases", "manage_purchases"]),
      "get_supplier_price_history",
      args,
    );
    expect(r).not.toMatchObject({ error: "FORBIDDEN" });
  });
});

describe("SEC-20 central money redaction on tool results", () => {
  it("get_dead_stock_products: costPrice / tiedUpValue only for view_cost holders", async () => {
    await seedProduct(T.tenantId, {
      branchId: T.branchId,
      categoryId: T.categoryId,
      name: "Shelf Warmer",
      price: 50,
      cost: 30,
    });
    const asAdmin = await executeTool(admin(), "get_dead_stock_products", "{}");
    expect(asAdmin.ok).toBe(true);
    expect(JSON.stringify(asAdmin)).toContain("Shelf Warmer");
    expect(keysDeep(asAdmin).has("costPrice")).toBe(false);
    expect(keysDeep(asAdmin).has("tiedUpValue")).toBe(false);
    const asOwner = await executeTool(owner(), "get_dead_stock_products", "{}");
    expect(keysDeep(asOwner).has("costPrice")).toBe(true);
  });

  it("financial tools: view_financials without view_profit → profit AND cogs null", async () => {
    const r = (await executeTool(
      ctx("staff", ["use_ai_agent", "view_financials"]),
      "get_financials_overview",
      '{"preset":"this_month"}',
    )) as Extract<ToolResult, { data: unknown }>;
    expect(r.ok).toBe(true);
    const flat = JSON.stringify(r.data);
    expect(flat).not.toMatch(/"(netProfit|grossProfit|cogs)":\s*-?\d/);
  });

  it("get_product_profitability is per product: admin (no view_cost) gets no profit numbers", async () => {
    const r = (await executeTool(admin(), "get_product_profitability", '{"preset":"this_month"}')) as Extract<
      ToolResult,
      { data: unknown }
    >;
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r.data)).not.toMatch(/"(grossProfit|margin|cogs)":\s*-?\d/);
    const o = (await executeTool(owner(), "get_product_profitability", '{"preset":"this_month"}')) as Extract<
      ToolResult,
      { data: unknown }
    >;
    expect(JSON.stringify(o.data)).toMatch(/"grossProfit":\s*-?\d/);
  });

  it("preview_update_product refuses a cost change without view_cost", async () => {
    const r = await executeTool(
      admin(),
      "preview_update_product",
      JSON.stringify({ product_id: productId, cost_price: 1 }),
    );
    expect(r).toMatchObject({ ok: false, error: "FORBIDDEN", reason: expect.stringContaining("view_cost") });
  });
});

// ── Import binding ──────────────────────────────────────────────────────────

const CSV = (rows: string[]) =>
  Buffer.from(["name,category,price,quantity,sku", ...rows].join("\n"), "utf8");

async function upload(tag: string) {
  return ingestFile({
    tenantId: T.tenantId,
    userId: T.ownerId,
    branchId: null,
    conversationId: null,
    locale: "en",
    fileName: `import-${tag}.csv`,
    mimeType: "text/csv",
    buffer: CSV([`Imported ${tag} A,Default,150,5,SKU-${tag}-A`, `Imported ${tag} B,Default,90,3,SKU-${tag}-B`]),
  });
}

function tokenOf(r: ToolResult): string {
  if (!r.ok || !("blocks" in r)) throw new Error(`no blocks: ${JSON.stringify(r)}`);
  const c = r.blocks.find((b) => b.kind === "confirmation") as { token?: string } | undefined;
  if (!c?.token) throw new Error(`no confirmation: ${JSON.stringify(r.blocks.map((b) => b.kind))}`);
  return c.token;
}

async function confirm(token: string) {
  const c = await consumePending({ tenantId: T.tenantId, userId: T.ownerId, token });
  if (!c.ok) throw new Error(c.reason);
  return executeImport({ pendingRow: c.row, actorUserId: T.ownerId, actorName: null, conversationId: null });
}

async function countImported(tag: string): Promise<number> {
  const [r] = await withTenant(T.tenantId, (tx) =>
    tx
      .select({ n: sql<number>`count(*)::int` })
      .from(products)
      .where(and(eq(products.tenantId, T.tenantId), sql`${products.name} like ${`Imported ${tag}%`}`)),
  );
  return Number(r?.n ?? 0);
}

describe("SEC-20 import: bound to the previewed rows, single execution", () => {
  it("the pending params carry the hash of exactly the previewed rows", async () => {
    const s = await upload("hash");
    expect(s.status).toBe("ready_for_preview");
    const preview = await executeTool(owner(), "preview_import", JSON.stringify({ session_id: s.sessionId }));
    const token = tokenOf(preview);
    const [row] = (await withTenant(T.tenantId, (tx) => tx.execute(sql`select params from ai_pending_actions where id = ${token.split(".")[0]}`))) as unknown as Array<{ params: Record<string, unknown> }>;
    const rows = await loadRows({ tenantId: T.tenantId, sessionId: s.sessionId });
    expect(row!.params.rowsHash).toBe(importRowsHash(rows));
    expect(row!.params.importSessionId).toBe(s.sessionId);
  });

  it("an edit after the preview invalidates the confirmation (IMPORT_NOT_CONFIRMABLE / IMPORT_CHANGED); nothing written", async () => {
    const s = await upload("edit");
    const token = tokenOf(await executeTool(owner(), "preview_import", JSON.stringify({ session_id: s.sessionId })));
    const edit = await executeTool(
      owner(),
      "apply_import_correction",
      JSON.stringify({
        session_id: s.sessionId,
        correction: { kind: "set_row_field", payload: { rowIndex: 1, field: "price", value: 1 } },
      }),
    );
    expect(edit.ok).toBe(true);
    const res = await confirm(token);
    expect(res.ok).toBe(false);
    expect(["IMPORT_NOT_CONFIRMABLE", "IMPORT_CHANGED"]).toContain(res.debug.reason);
    expect(await countImported("edit")).toBe(0);

    // A NEW preview binds the edited rows and executes them.
    const token2 = tokenOf(await executeTool(owner(), "preview_import", JSON.stringify({ session_id: s.sessionId })));
    const ok = await confirm(token2);
    expect(ok.ok).toBe(true);
    expect(await countImported("edit")).toBe(2);
  });

  it("rows changed behind the status (race with the claim) → IMPORT_CHANGED, status restored", async () => {
    const s = await upload("race");
    const token = tokenOf(await executeTool(owner(), "preview_import", JSON.stringify({ session_id: s.sessionId })));
    // Mutate a row directly, leaving the session in awaiting_confirmation.
    await withTenant(T.tenantId, (tx) =>
      tx.execute(sql`update ai_import_rows set normalised = jsonb_set(normalised, '{price}', '1'::jsonb)
                     where import_session_id = ${s.sessionId} and row_index = 1`),
    );
    const res = await confirm(token);
    expect(res.ok).toBe(false);
    expect(res.debug.reason).toBe("IMPORT_CHANGED");
    expect(await countImported("race")).toBe(0);
    const [sess] = await withTenant(T.tenantId, (tx) =>
      tx.select().from(aiImportSessions).where(eq(aiImportSessions.id, s.sessionId)),
    );
    expect(sess!.status).not.toBe("importing");
  });

  it("two tokens for one session execute once; a completed session cannot be re-previewed", async () => {
    const s = await upload("twice");
    const t1 = tokenOf(await executeTool(owner(), "preview_import", JSON.stringify({ session_id: s.sessionId })));
    const t2 = tokenOf(await executeTool(owner(), "preview_import", JSON.stringify({ session_id: s.sessionId })));
    const [a, b] = await Promise.all([confirm(t1), confirm(t2)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(await countImported("twice")).toBe(2);

    const again = await executeTool(owner(), "preview_import", JSON.stringify({ session_id: s.sessionId }));
    expect(again).toMatchObject({ ok: false, error: "SESSION_CLOSED" });
    const fix = await executeTool(
      owner(),
      "apply_import_correction",
      JSON.stringify({ session_id: s.sessionId, correction: { kind: "skip_rows", payload: { rowIndexes: [1] } } }),
    );
    expect(fix).toMatchObject({ ok: false, error: "SESSION_CLOSED" });
  });

  it("a replayed token is refused by the atomic consume", async () => {
    const s = await upload("replay");
    const token = tokenOf(await executeTool(owner(), "preview_import", JSON.stringify({ session_id: s.sessionId })));
    expect((await confirm(token)).ok).toBe(true);
    await expect(confirm(token)).rejects.toThrow("ALREADY_CONSUMED");
    expect(await countImported("replay")).toBe(2);
  });

  it("upload content limits: oversized cell and too many columns are refused", async () => {
    const big = "x".repeat(1_001);
    await expect(
      ingestFile({
        tenantId: T.tenantId, userId: T.ownerId, branchId: null, conversationId: null, locale: "en",
        fileName: "big.csv", mimeType: "text/csv",
        buffer: CSV([`${big},Default,1,1,SKU-BIG`]),
      }),
    ).rejects.toMatchObject({ code: "CELL_TOO_LONG" });

    const cols = Array.from({ length: 61 }, (_, i) => `c${i}`);
    await expect(
      ingestFile({
        tenantId: T.tenantId, userId: T.ownerId, branchId: null, conversationId: null, locale: "en",
        fileName: "wide.csv", mimeType: "text/csv",
        buffer: Buffer.from([["name", "category", "price", "quantity", ...cols].join(","), ["W", "Default", "1", "1", ...cols].join(",")].join("\n")),
      }),
    ).rejects.toBeInstanceOf(ImportError);
  });
});

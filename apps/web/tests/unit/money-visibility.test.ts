// SEC-08/09/10 — the central visibility rules (lib/finance/visibility.ts),
// per role preset. Pure: no DB.

import { describe, expect, it } from "vitest";

import {
  moneyVisibility,
  nullProfit,
  redactCountReport,
  redactMoney,
  redactPurchaseOrderItems,
  redactSalesHistory,
  redactUnitMoney,
  stripCost,
} from "@/lib/finance/visibility";
import { LEVEL_PERMISSIONS, type Permission } from "@/lib/permissions";
import { productsToCsv } from "@/lib/csv";
import type { Product } from "@/lib/types";

const P = (role: string, permissions: Permission[]) => ({ role, permissions });
const ROLES = {
  owner: P("owner", []),
  admin: P("staff", LEVEL_PERMISSIONS.admin),
  supervisor: P("staff", LEVEL_PERMISSIONS.supervisor),
  cashier: P("staff", LEVEL_PERMISSIONS.cashier),
  trusted: P("staff", ["view_cost", "view_profit"]),
  costOnly: P("staff", ["view_cost"]),
};

describe("moneyVisibility per role", () => {
  it.each([
    ["owner", true, true, true],
    ["admin", true, false, false], // admin preset excludes owner-granted view_cost
    ["supervisor", false, false, false],
    ["cashier", false, false, false],
    ["trusted", true, true, true],
    ["costOnly", false, true, false],
  ] as const)("%s → profit=%s cost=%s unitProfit=%s", (role, profit, cost, unitProfit) => {
    expect(moneyVisibility(ROLES[role])).toEqual({ profit, cost, unitProfit });
  });

  it("no principal sees nothing", () => {
    expect(moneyVisibility(null)).toEqual({ profit: false, cost: false, unitProfit: false });
  });
});

describe("redaction helpers never change authorised values", () => {
  const payload = {
    metrics: { totalRevenue: 200, totalCostOfGoods: 120, grossProfit: 80, netProfit: 50.25 },
    rows: [{ id: "a", price: 100, costPrice: 60, costPriceAtSale: 60, margin: 40 }],
    when: new Date("2026-01-01T00:00:00Z"),
  };

  it("full visibility returns identical values", () => {
    expect(redactMoney(payload, moneyVisibility(ROLES.owner))).toEqual(payload);
    expect(redactUnitMoney(payload, moneyVisibility(ROLES.owner))).toEqual(payload);
  });

  it("does not mutate its input", () => {
    const copy = structuredClone(payload);
    redactMoney(payload, moneyVisibility(ROLES.cashier));
    expect(payload).toEqual(copy);
  });

  it("nullProfit nulls aggregate keys at any depth, keeps the rest", () => {
    const out = nullProfit(payload);
    expect(out.metrics).toEqual({ totalRevenue: 200, totalCostOfGoods: null, grossProfit: null, netProfit: null });
    expect(out.rows[0]!.margin).toBeNull();
    expect(out.rows[0]!.price).toBe(100);
    expect(out.when).toEqual(payload.when);
  });

  it("stripCost removes unit-cost keys (absent, not null)", () => {
    const out = stripCost(payload);
    expect("costPrice" in out.rows[0]!).toBe(false);
    expect("costPriceAtSale" in out.rows[0]!).toBe(false);
    expect(out.metrics.grossProfit).toBe(80);
  });

  it("admin: aggregate profit kept, unit cost removed, per-product profit nulled", () => {
    const v = moneyVisibility(ROLES.admin);
    const agg = redactMoney(payload, v);
    expect(agg.metrics.grossProfit).toBe(80);
    expect("costPrice" in agg.rows[0]!).toBe(false);
    const unit = redactUnitMoney({ grossProfit: 80, margin: 0.4, cogs: 120, revenue: 200 }, v);
    expect(unit).toEqual({ grossProfit: null, margin: null, cogs: null, revenue: 200 });
  });
});

describe("feature-specific redactors", () => {
  it("sales history: profit/loss cards need view_cost AND view_profit", () => {
    const data = {
      rows: [{ id: "s", costPriceAtSale: 60, totalPrice: 100 }],
      kpis: { revenue: 100, profit: 40, lossAmount: 0, lossLines: 0, invoices: 1 },
    };
    const admin = redactSalesHistory(data, moneyVisibility(ROLES.admin));
    expect(admin.kpis).toEqual({ revenue: 100, profit: null, lossAmount: null, lossLines: null, invoices: 1 });
    expect("costPriceAtSale" in admin.rows[0]!).toBe(false);
    expect(redactSalesHistory(data, moneyVisibility(ROLES.trusted))).toEqual(data);
  });

  it("inventory-count report: value impact nulled without view_cost", () => {
    const report = {
      header: { ref: "C-1" },
      summary: { linesTotal: 1, financialImpact: -120 },
      lines: [{ productId: "p", adjustment: -2, valueImpact: -120 }],
    };
    const sup = redactCountReport(report, moneyVisibility(ROLES.supervisor));
    expect(sup.summary.financialImpact).toBeNull();
    expect(sup.lines[0]!.valueImpact).toBeNull();
    expect(sup.lines[0]!.adjustment).toBe(-2);
    expect(redactCountReport(report, moneyVisibility(ROLES.costOnly))).toBe(report);
  });

  it("purchase orders: unit cost for view_cost or manage_purchases; read-only viewers get totals only", () => {
    const po = { id: "po", total: 500, items: [{ productName: "x", quantity: 5, unitCost: 100, lineTotal: 500 }] };
    expect(redactPurchaseOrderItems(po, ROLES.supervisor)).toBe(po); // manage_purchases
    expect(redactPurchaseOrderItems(po, ROLES.costOnly)).toBe(po);
    const viewer = redactPurchaseOrderItems(po, P("staff", ["view_purchases"]));
    expect(viewer.total).toBe(500);
    expect(viewer.items[0]).toEqual({ productName: "x", quantity: 5 });
  });

  it("product CSV export drops cost / unit profit / margin columns when cost is hidden", () => {
    const p = {
      id: "1", name: "N", category: "c", gender: "", attributes: {}, quantity: 1, price: 100,
      lowStockThreshold: 3, tags: [], createdAt: new Date(0), updatedAt: new Date(0),
    } as unknown as Product;
    const header = (csv: string) => csv.replace(/^﻿/, "").split("\n")[0]!.split(",");
    expect(header(productsToCsv([p]))).toHaveLength(16);
    const hidden = header(productsToCsv([p], false));
    expect(hidden).toHaveLength(13);
    expect(hidden).not.toContain("سعر الشراء");
    expect(productsToCsv([p], false).split("\n")[1]!.split(",")).toHaveLength(13);
  });
});

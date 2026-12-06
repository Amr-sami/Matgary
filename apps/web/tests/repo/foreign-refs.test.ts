// SEC-28 / A2-10 / A1-06 — body-supplied foreign ids must belong to the
// caller's tenant. FK checks bypass RLS, so without these guards tenant A
// could store references to tenant B's users / categories / suppliers /
// attributes (and read B's user names back through task joins).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/lib/db";
import { tasks } from "@/lib/db/schema";
import { createTask, listTasks, updateTask, TaskConflictError } from "@/lib/repo/tasks";
import { recordAttendanceEvent, AttendanceStateError } from "@/lib/repo/attendance-events";
import { createPayrollAdjustment, PayrollLifecycleError } from "@/lib/repo/payroll-periods";
import { createCompensation } from "@/lib/repo/payroll";
import { addAttribute, addAttributeValue } from "@/lib/repo/catalog-admin";
import { addProduct, updateProduct } from "@/lib/repo/catalog";
import { addSupplier } from "@/lib/repo/suppliers";
import { addExpense } from "@/lib/repo/expenses";
import { createPurchaseOrder, PurchaseOrderConflictError } from "@/lib/repo/purchase-orders";
import { isDomainError } from "@/lib/errors";
import { addStaff, seedPayrollTenant, type PayrollTenantSeed } from "./payroll-fixtures";

let A: PayrollTenantSeed;
let B: PayrollTenantSeed;
let staffA: string;
let staffB: string;
let supplierA: string;
let supplierB: string;
let attrB: string;
let productA: string;

const domainCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return "NO_ERROR";
  } catch (e) {
    return isDomainError(e) ? e.code : (e as Error).name;
  }
};

beforeAll(async () => {
  A = await seedPayrollTenant("fref-a");
  B = await seedPayrollTenant("fref-b");
  staffA = await addStaff(A.tenantId, { name: "Fref A Staff" });
  staffB = await addStaff(B.tenantId, { name: "Fref B Secret Name" });
  supplierA = (await addSupplier(A.tenantId, A.branchId, { name: "Sup A" })).id;
  supplierB = (await addSupplier(B.tenantId, B.branchId, { name: "Sup B" })).id;
  attrB = (await addAttribute(B.tenantId, B.branchId, { categoryId: B.categoryId, key: "color", label: "Color" })).id;
  productA = (
    await addProduct(A.tenantId, A.branchId, {
      name: "Widget",
      categoryId: A.categoryId,
      quantity: 1,
      price: 10,
      lowStockThreshold: 0,
    })
  ).id;
});

afterAll(async () => {
  await A?.cleanup();
  await B?.cleanup();
});

describe("tasks", () => {
  it("refuses a foreign assignee on create and update; own member works", async () => {
    await expect(
      createTask(A.tenantId, A.branchId, A.ownerId, { title: "t", assignedToUserId: staffB }),
    ).rejects.toBeInstanceOf(TaskConflictError);
    const own = await createTask(A.tenantId, A.branchId, A.ownerId, { title: "t", assignedToUserId: staffA });
    await expect(updateTask(A.tenantId, own.id, { assignedToUserId: staffB })).rejects.toBeInstanceOf(
      TaskConflictError,
    );
  });

  it("never reads a foreign user's name back through a (legacy) planted row", async () => {
    await withTenant(A.tenantId, (tx) =>
      tx.insert(tasks).values({
        tenantId: A.tenantId,
        branchId: A.branchId,
        createdByUserId: A.ownerId,
        assignedToUserId: staffB,
        title: "planted",
        status: "open",
        priority: "normal",
      }),
    );
    const list = await listTasks(A.tenantId, {});
    const planted = list.find((t) => t.title === "planted")!;
    expect(planted.assignedToName).toBeNull();
    expect(JSON.stringify(list)).not.toContain("Fref B Secret Name");
  });
});

describe("people references", () => {
  it("attendance event for a foreign employee is refused", async () => {
    await expect(
      recordAttendanceEvent(A.tenantId, {
        employeeId: staffB,
        type: "check_in",
        source: "manual",
        recordedByUserId: A.ownerId,
      }),
    ).rejects.toBeInstanceOf(AttendanceStateError);
  });

  it("payroll adjustment for a foreign employee is refused", async () => {
    await expect(
      createPayrollAdjustment(A.tenantId, {
        employeeId: staffB,
        periodStart: new Date("2026-05-01T00:00:00Z"),
        kind: "bonus",
        amount: 1,
        reason: null,
        createdByUserId: A.ownerId,
      }),
    ).rejects.toBeInstanceOf(PayrollLifecycleError);
  });

  it("compensation for a foreign employee is refused", async () => {
    expect(
      await domainCode(
        createCompensation(A.tenantId, {
          employeeId: staffB,
          payType: "fixed",
          baseSalaryMonthly: 1000,
          hourlyRate: null,
          standardMonthlyHours: null,
          effectiveFrom: new Date(),
          createdByUserId: A.ownerId,
        }),
      ),
    ).toBe("EMPLOYEE_NOT_FOUND");
  });
});

describe("catalog / supplier references", () => {
  it("attribute value on another tenant's attribute is refused (no key squat)", async () => {
    expect(await addAttributeValue(A.tenantId, A.branchId, attrB, { key: "red", label: "r" })).toBeNull();
    // B can still create its own key afterwards.
    expect(await addAttributeValue(B.tenantId, B.branchId, attrB, { key: "red", label: "r" })).not.toBeNull();
  });

  it("product with a foreign category or supplier is refused", async () => {
    const base = { name: "X", quantity: 1, price: 1, lowStockThreshold: 0 };
    expect(await domainCode(addProduct(A.tenantId, A.branchId, { ...base, categoryId: B.categoryId }))).toBe(
      "CATEGORY_NOT_FOUND",
    );
    expect(
      await domainCode(addProduct(A.tenantId, A.branchId, { ...base, categoryId: A.categoryId, supplierId: supplierB })),
    ).toBe("SUPPLIER_NOT_FOUND");
    expect(await domainCode(updateProduct(A.tenantId, productA, { categoryId: B.categoryId }))).toBe("CATEGORY_NOT_FOUND");
    expect(await domainCode(updateProduct(A.tenantId, productA, { supplierId: supplierB }))).toBe("SUPPLIER_NOT_FOUND");
    expect(await updateProduct(A.tenantId, productA, { supplierId: supplierA })).toBe(true);
  });

  it("expense with a foreign supplier is refused", async () => {
    expect(
      await domainCode(addExpense(A.tenantId, { title: "e", amount: 1, category: "supplier", supplierId: supplierB })),
    ).toBe("SUPPLIER_NOT_FOUND");
  });

  it("purchase order with a foreign supplier / product / category is refused", async () => {
    const item = { productId: productA, productName: "Widget", quantity: 1, unitCost: 1 };
    await expect(createPurchaseOrder(A.tenantId, { supplierId: supplierB, items: [item] })).rejects.toBeInstanceOf(
      PurchaseOrderConflictError,
    );
    await expect(
      createPurchaseOrder(A.tenantId, {
        supplierId: supplierA,
        items: [{ productId: null, productName: "Ext", quantity: 1, unitCost: 1, categoryId: B.categoryId }],
      }),
    ).rejects.toBeInstanceOf(PurchaseOrderConflictError);
    const ok = await createPurchaseOrder(A.tenantId, { supplierId: supplierA, items: [item] });
    expect(ok.id).toBeTruthy();
  });
});

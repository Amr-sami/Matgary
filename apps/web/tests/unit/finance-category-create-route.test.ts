// POST /api/financials/categories — permission gate, validation and error
// mapping. The mobile manager and the web /insights/financials/categories
// page both create custom subcategories through this handler.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const PARENT = "33333333-3333-4333-8333-333333333333";

const holds = new Set<string>();

vi.mock("@/lib/api/auth-helpers", () => ({
  requirePermission: vi.fn(async (perm: string) =>
    holds.has(perm)
      ? {
          ok: true as const,
          ctx: { userId: USER, tenantId: TENANT, role: "staff", permissions: [...holds] },
        }
      : {
          ok: false as const,
          response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
        },
  ),
}));

vi.mock("@/lib/finance/categories", () => ({
  listCategoriesTree: vi.fn(async () => []),
}));

const { audit, create, CategoryParentInvalidError, CategorySlugConflictError } =
  vi.hoisted(() => ({
    audit: vi.fn(async (_input: unknown) => undefined),
    create: vi.fn(),
    CategoryParentInvalidError: class extends Error {},
    CategorySlugConflictError: class extends Error {},
  }));
vi.mock("@/lib/finance/audit", () => ({ auditFinancial: audit }));

vi.mock("@/lib/finance/category-mutations", () => ({
  CategoryParentInvalidError,
  CategorySlugConflictError,
  createCustomCategory: create,
}));

import { POST } from "@/app/api/financials/categories/route";

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/financials/categories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const valid = { parentId: PARENT, nameEn: "Fuel", nameAr: "بنزين", slug: "ignored" };

describe("POST /api/financials/categories", () => {
  beforeEach(() => {
    holds.clear();
    create.mockReset();
    audit.mockClear();
  });

  it("403 without manage_expense_categories", async () => {
    holds.add("view_financials");
    const res = await POST(post(valid));
    expect(res.status).toBe(403);
    expect(create).not.toHaveBeenCalled();
  });

  it("400 on a missing name", async () => {
    holds.add("manage_expense_categories");
    const res = await POST(post({ parentId: PARENT, nameEn: "", nameAr: "x" }));
    expect(res.status).toBe(400);
  });

  it("201 + audit on success; client slug is not forwarded", async () => {
    holds.add("manage_expense_categories");
    create.mockResolvedValue({ id: "new-id" });
    const res = await POST(post(valid));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "new-id" });
    expect(create).toHaveBeenCalledWith(TENANT, {
      parentId: PARENT,
      nameEn: "Fuel",
      nameAr: "بنزين",
      createdByUserId: USER,
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "finance.category.create", entityId: "new-id" }),
    );
  });

  it("maps slug conflict to 409 and bad parent to 400", async () => {
    holds.add("manage_expense_categories");
    create.mockRejectedValueOnce(new CategorySlugConflictError());
    const a = await POST(post(valid));
    expect(a.status).toBe(409);
    expect((await a.json()).error).toBe("SLUG_CONFLICT");

    create.mockRejectedValueOnce(new CategoryParentInvalidError());
    const b = await POST(post(valid));
    expect(b.status).toBe(400);
    expect((await b.json()).error).toBe("PARENT_INVALID");
  });
});

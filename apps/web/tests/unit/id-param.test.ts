import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isUuidParam } from "@/lib/api/id-param";

describe("malformed route ids answer 404, never a 500 cast error", () => {
  it("isUuidParam", () => {
    expect(isUuidParam("0b7f3a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b")).toBe(true);
    for (const bad of ["not-a-uuid", "", "1", "0b7f3a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5", "'; drop table x;--"]) {
      expect(isUuidParam(bad)).toBe(false);
    }
  });
  it.each([
    "app/api/suppliers/[id]/route.ts",
    "app/api/team/[userId]/route.ts",
    "app/api/team/[userId]/password/route.ts",
    "app/api/team/[userId]/compensation/route.ts",
  ])("%s guards every handler", (rel) => {
    const src = readFileSync(path.resolve(__dirname, "../..", rel), "utf8");
    const handlers = (src.match(/export async function (GET|POST|PATCH|PUT|DELETE)/g) ?? []).length;
    const guards = (src.match(/if \(!isUuidParam\(/g) ?? []).length;
    expect(guards).toBeGreaterThanOrEqual(handlers);
  });
});

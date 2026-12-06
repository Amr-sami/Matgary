/**
 * SEC-27 — the `x-admin-bypass` header no longer skips the admin IP
 * allowlist, whatever ADMIN_IP_ALLOWLIST_BYPASS_USER holds.
 */
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

describe("admin IP allowlist", () => {
  it("ignores x-admin-bypass", async () => {
    vi.resetModules();
    process.env.ADMIN_IP_ALLOWLIST = "203.0.113.10";
    process.env.ADMIN_IP_ALLOWLIST_BYPASS_USER = "ops@example.test";
    const { gateAdminRequest } = await import("@/lib/admin/middleware");
    const req = (headers: Record<string, string>) => new NextRequest("http://localhost/admin", { headers });
    expect(gateAdminRequest(req({ "x-forwarded-for": "198.51.100.1", "x-admin-bypass": "ops@example.test" }))?.status).toBe(404);
    expect(gateAdminRequest(req({ "x-forwarded-for": "203.0.113.10" }))).toBeNull();
    delete process.env.ADMIN_IP_ALLOWLIST;
    delete process.env.ADMIN_IP_ALLOWLIST_BYPASS_USER;
  });
});

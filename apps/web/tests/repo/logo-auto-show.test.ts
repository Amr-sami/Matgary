// Owner report 2026-12-19: a logo uploaded on a branch whose receipt logo
// size was "hidden" saved fine but never showed. A new logo now flips the
// size to "small" unless the same patch picks a size.

import { afterAll, describe, expect, it } from "vitest";
import sharp from "sharp";

const fx = await import("./payroll-fixtures");
const { saveShopSettings, getShopSettings } = await import("@/lib/repo/settings");

const seed = await fx.seedPayrollTenant("logo-auto-show");
afterAll(() => seed.cleanup());

const png = async () =>
  `data:image/png;base64,${(
    await sharp({ create: { width: 400, height: 200, channels: 3, background: "#123456" } }).png().toBuffer()
  ).toString("base64")}`;

describe("receipt logo upload", () => {
  it("shows a new logo small when the branch had the logo hidden", async () => {
    await saveShopSettings(seed.tenantId, seed.branchId, { receiptLogoSize: "hidden" });
    await saveShopSettings(seed.tenantId, seed.branchId, { receiptLogoUrl: await png() });
    const s = await getShopSettings(seed.tenantId, seed.branchId);
    expect(s.receiptLogoUrl.startsWith("data:image/webp;base64,")).toBe(true);
    expect(s.receiptLogoSize).toBe("small");
  });

  it("keeps a size the owner already picked", async () => {
    await saveShopSettings(seed.tenantId, seed.branchId, { receiptLogoSize: "large" });
    await saveShopSettings(seed.tenantId, seed.branchId, { receiptLogoUrl: await png() });
    expect((await getShopSettings(seed.tenantId, seed.branchId)).receiptLogoSize).toBe("large");
  });

  it("respects an explicit size in the same patch", async () => {
    await saveShopSettings(seed.tenantId, seed.branchId, { receiptLogoUrl: await png(), receiptLogoSize: "hidden" });
    expect((await getShopSettings(seed.tenantId, seed.branchId)).receiptLogoSize).toBe("hidden");
  });
});

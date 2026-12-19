/**
 * Doc 15 spec 13 §4.15 / acceptance 11 — the web side of the receipt payment
 * row: `receiptPaymentInfo` builds the ASCII masks from account rows, the
 * WhatsApp PDF prints the row (and survives an untrusted `payment`), and no
 * web receipt renderer can print a confirmation status. The pure helper's
 * rules are pinned in packages/domain/src/escpos/__tests__/escpos.test.ts (T8).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateReceiptPdf, type PdfInvoiceData } from "@/lib/pdfReceipt";
import { receiptPaymentInfo, receiptPaymentRows } from "@/lib/receipt-strings";

const base: PdfInvoiceData = {
  invoiceId: "INV-DC13PDF",
  saleDate: "2026-09-30T10:00:00.000Z",
  lines: [{ productName: "Watch", quantity: 1, pricePerUnit: 3200, subtotal: 3200, lineDiscountAmount: 0 }],
  cartSubtotal: 3200,
  orderDiscountAmount: 0,
  totalPrice: 3200,
  shopName: "Amr Store",
  shopPhone: "0100",
};

describe("receiptPaymentInfo (13 §4.15)", () => {
  it("masks each account with 06's accountMask; empty accounts → method only", () => {
    expect(
      receiptPaymentInfo("instapay", [{ accountLast4: "0150" }, { walletMsisdn: "+201012345678" }, { ipaHandle: "shop@instapay" }]),
    ).toEqual({ method: "instapay", accountMasks: ["***0150", "***5678", "***@instapay"] });
    expect(receiptPaymentInfo("wallet", [])).toEqual({ method: "wallet", accountMasks: [] });
    expect(receiptPaymentInfo(null, [])).toBeUndefined();
    expect(receiptPaymentRows(receiptPaymentInfo("instapay", [{ accountLast4: "0150" }]), "ar")).toEqual([
      { label: "الدفع", value: "إنستاباي ***0150" },
    ]);
  });
});

describe("generateReceiptPdf payment row (13 §4.15)", () => {
  it("prints PAYMENT + method (+ mask for transfers) after the total, for every method", async () => {
    const drawn = async (payment?: unknown) => {
      const t: string[] = [];
      await generateReceiptPdf({ ...base, ...(payment ? { payment: payment as never } : {}) }, null, t);
      return t;
    };
    const withPay = await drawn({ method: "instapay", accountMasks: ["***0150"] });
    expect(withPay).toContain("PAYMENT");
    expect(withPay).toContain("InstaPay ***0150");
    expect(withPay.indexOf("TOTAL")).toBeLessThan(withPay.indexOf("PAYMENT"));
    expect(withPay.join("\n")).not.toMatch(/pending|awaiting|confirm/i);

    // Owner request 2026-12-19: cash prints too (no mask); Visa / Vodafone Cash wording.
    const cash = await drawn({ method: "cash", accountMasks: ["***0150"] });
    expect(cash).toContain("Cash");
    expect(cash.join("\n")).not.toContain("***0150");
    expect(await drawn({ method: "card" })).toContain("Visa");
    expect(await drawn({ method: "wallet" })).toContain("Vodafone Cash");
    expect(await drawn()).not.toContain("PAYMENT");
  });

  it("an untrusted payment shape never throws", async () => {
    for (const payment of ["instapay", { method: 5 }, { method: "wallet", accountMasks: "x" }, { method: "card", accountMasks: [1, "<b>"] }]) {
      await expect(generateReceiptPdf({ ...base, payment: payment as never })).resolves.toBeInstanceOf(Uint8Array);
    }
  });
});

describe("no web receipt renderer prints a status (acceptance 11)", () => {
  const files = ["components/sales/Receipt.tsx", "components/sales/InvoiceReceipt.tsx", "lib/pdfReceipt.ts", "lib/receipt-strings.ts"];
  for (const f of files) {
    it(`${f} renders payment rows through the shared helper, with no status field`, () => {
      const src = readFileSync(fileURLToPath(new URL(`../../${f}`, import.meta.url)), "utf8");
      expect(src).toContain("receiptPaymentRows");
      expect(src).not.toMatch(/collectionStatus|collection_status/);
    });
  }
});

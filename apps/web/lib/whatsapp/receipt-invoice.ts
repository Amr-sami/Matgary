import { z } from "zod";

/**
 * Structural check of the receipt body the send-pdf routes render
 * (lib/pdfReceipt.ts PdfInvoiceData). It used to be `z.unknown()`, so a
 * malformed invoice (missing lines, a non-numeric total, an object for the
 * invoice id) reached the PDF renderer and came back as a 500. Now it is a
 * 400 under the shared validation contract. Only the fields the renderer
 * dereferences unconditionally are required; the optional identity / payment
 * fields pass through and the renderer keeps filtering them as before.
 */
const money = z.number().finite();
const text = (max: number) => z.string().max(max);

export const receiptInvoiceSchema = z
  .object({
    invoiceId: text(80).min(1),
    saleDate: text(40).min(1),
    lines: z
      .array(
        z
          .object({
            productName: text(300).nullable(),
            quantity: z.number().finite(),
            pricePerUnit: money,
            subtotal: money,
            lineDiscountAmount: money,
          })
          .passthrough(),
      )
      .min(1)
      .max(1000),
    cartSubtotal: money,
    orderDiscountAmount: money,
    totalPrice: money,
    // Settings may not have these yet; the renderer already copes.
    shopName: text(300).nullable().optional(),
    shopPhone: text(60).nullable().optional(),
  })
  .passthrough();

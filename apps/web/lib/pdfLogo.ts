import { and, eq, isNotNull } from "drizzle-orm";
import type { PDFDocument, PDFImage } from "pdf-lib";
import { withTenant } from "@/lib/db";
import { shopSettings } from "@/lib/db/schema";
import { getShopSettings } from "@/lib/repo/settings";
import { logoForPdf } from "@/lib/logo-image";

/**
 * The store's OWN uploaded logo for server-rendered PDFs (WhatsApp receipt,
 * stock-count report). There is deliberately no fallback image: a store that
 * has not uploaded a logo gets no logo, never another shop's artwork.
 *
 * Logos are stored as data URIs in shop_settings.logo_path (per branch).
 * pdf-lib embeds PNG and JPEG only, so webp/svg uploads are skipped.
 */
export interface PdfLogo {
  bytes: Uint8Array;
  kind: "png" | "jpg";
}

export function decodeLogoDataUri(uri: string | null | undefined): PdfLogo | null {
  if (!uri) return null;
  const m = /^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=]+)$/.exec(uri);
  if (!m) return null;
  return {
    kind: m[1] === "png" ? "png" : "jpg",
    bytes: new Uint8Array(Buffer.from(m[2]!, "base64")),
  };
}

/** Branch's logo when a branch is known; otherwise any branch's logo. */
export async function tenantPdfLogo(
  tenantId: string,
  branchId?: string | null,
): Promise<PdfLogo | null> {
  try {
    if (branchId) {
      const s = await getShopSettings(tenantId, branchId);
      if (s.receiptLogoSize === "hidden") return null;
      return await logoForPdf(s.receiptLogoUrl);
    }
    const [row] = await withTenant(tenantId, (tx) =>
      tx
        .select({ logoPath: shopSettings.logoPath, size: shopSettings.receiptLogoSize })
        .from(shopSettings)
        .where(and(eq(shopSettings.tenantId, tenantId), isNotNull(shopSettings.logoPath)))
        .limit(1),
    );
    if (!row || row.size === "hidden") return null;
    return await logoForPdf(row.logoPath);
  } catch {
    return null;
  }
}

export async function embedPdfLogo(pdf: PDFDocument, logo: PdfLogo | null | undefined): Promise<PDFImage | null> {
  if (!logo) return null;
  try {
    return logo.kind === "png" ? await pdf.embedPng(logo.bytes) : await pdf.embedJpg(logo.bytes);
  } catch {
    return null;
  }
}

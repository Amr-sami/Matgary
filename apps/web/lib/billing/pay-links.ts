import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";

import { withTenant, withTokenLookup } from "@/lib/db";
import { billingPayLinks, tenants } from "@/lib/db/schema";

/**
 * Pay-by-link — the owner renews from a link in an email (later WhatsApp /
 * SMS), with no sign-in. The app never sells (App Store / Play rules).
 *
 * Security model
 *  - 32 random bytes, base64url: unguessable. Only SHA-256(token) is stored.
 *  - A link can do ONE thing: start a checkout for its own store's plan. It
 *    shows the store name and subscription status — no sales, customers or
 *    any other data. Someone who gets a forwarded link can, at worst, pay for
 *    that store.
 *  - Expires after PAY_LINK_TTL_DAYS; a successful payment marks every live
 *    link of the store used. A newer email does NOT cancel older links —
 *    owners open whichever email they find first (Gmail threads them), and
 *    a dead link there is a dead end.
 *  - billing_pay_links is FORCE-RLS (migration 0082). The public page looks
 *    a link up by its token hash only (withTokenLookup admits that one row);
 *    every write runs inside the link's tenant.
 */

export const PAY_LINK_TTL_DAYS = 7;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Public base for links in emails (falls back for local dev). */
export function payBaseUrl(): string {
  return (
    process.env.PAYMENT_RETURN_BASE_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "http://localhost:3000"
  ).replace(/\/+$/, "");
}

/** Mint a link for the store. Returns the URL. */
export async function createPayLink(tenantId: string, reason: string): Promise<{ url: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + PAY_LINK_TTL_DAYS * 24 * 60 * 60 * 1000);
  await withTenant(tenantId, (tx) =>
    tx.insert(billingPayLinks).values({ tenantId, tokenHash: hashToken(token), reason, expiresAt }),
  );
  return { url: `${payBaseUrl()}/pay/${token}`, expiresAt };
}

export interface ResolvedPayLink {
  linkId: string;
  tenantId: string;
  storeName: string;
}

/** The live link for this token, or null (unknown, expired, revoked or used). */
export async function resolvePayLink(token: string): Promise<ResolvedPayLink | null> {
  if (!token || token.length < 30 || token.length > 80 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const tokenHash = hashToken(token);
  const [row] = await withTokenLookup(tokenHash, (tx) =>
    tx
      .select({ linkId: billingPayLinks.id, tenantId: billingPayLinks.tenantId, storeName: tenants.name })
      .from(billingPayLinks)
      .innerJoin(tenants, eq(tenants.id, billingPayLinks.tenantId))
      .where(
        and(
          eq(billingPayLinks.tokenHash, tokenHash),
          isNull(billingPayLinks.revokedAt),
          isNull(billingPayLinks.usedAt),
          gt(billingPayLinks.expiresAt, sql`now()`),
        ),
      )
      .limit(1),
  );
  return row ?? null;
}

/** After a successful payment: every live link of the store stops working. */
export async function markPayLinksUsed(tenantId: string): Promise<void> {
  await withTenant(tenantId, (tx) =>
    tx
      .update(billingPayLinks)
      .set({ usedAt: sql`now()` })
      .where(and(eq(billingPayLinks.tenantId, tenantId), isNull(billingPayLinks.usedAt), isNull(billingPayLinks.revokedAt))),
  );
}

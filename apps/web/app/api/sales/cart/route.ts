import { internalErrorResponse } from "@/lib/api/safe-error";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireTenantWithBranch, requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { findCartSaleByIdempotencyKey, recordCartSale } from "@/lib/repo/operations";
import { parseAlertOrigin } from "@/lib/notifications/sale-alerts";
import { logActivity } from "@/lib/repo/activity";
import { normalizeEgyptPhone } from "@/lib/validators/egypt";
import { isDomainError, domainErrorBody } from "@/lib/errors";
import { checkTenantRateLimit } from "@/lib/api/tenant-rate-limit";
import { saleAuthorityFor } from "@/lib/sales/exceptions";
import {
  IDEMPOTENCY_MISMATCH_BODY,
  SALES_IDEMPOTENCY_INDEX,
  isUniqueViolation,
  lookupIdempotent,
  rememberResponse,
  requestFingerprint,
  sameCart,
  validateIdempotencyKey,
} from "@/lib/api/idempotency";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zMoney, zText } from "@/lib/validation/schemas";
import { capPercentDiscount } from "@/lib/validation/request-rules";

const lineSchema = z.object({
  productId: z.string().uuid(),
  quantity: zInt({ min: 1 }),
  // Must equal the catalogue price unless the recorder holds override_price
  // (enforced in recordCartSale, SEC-06). The cap only keeps the value inside
  // numeric(12,2).
  pricePerUnit: zMoney({ max: 10_000_000 }),
  lineDiscountType: z.enum(["percentage", "fixed"]).optional(),
  // Fixed: EGP (≤ 2 dp). Percentage: 0–100 (capped below).
  lineDiscountValue: zMoney().optional(),
}).superRefine(capPercentDiscount("lineDiscountType", "lineDiscountValue"));

const schema = z.object({
  lines: z.array(lineSchema).min(1),
  options: z
    .object({
      note: zText(500).optional(),
      orderDiscountType: z.enum(["percentage", "fixed"]).optional(),
      orderDiscountValue: zMoney().optional(),
      customDate: z.string().datetime().optional(),
      customerName: zText(120).optional(),
      customerPhone: zText(40).optional(),
      paymentMethod: z.enum(["cash", "instapay", "wallet", "card", "deferred"]).optional(),
      // Digital collections (03 §B.17, 05 §4.6). Malformed input is a client
      // bug (400); an unknown or archived account is NOT — the sale books and
      // the part is flagged (book and flag, never refuse).
      collectionAccountId: z.string().uuid().optional(),
      payerPhoneLast4: z.string().regex(/^\d{4}$/).optional(),
      payerReference: z.string().regex(/^[0-9A-Za-z]{4,16}$/).optional(),
      collectionParts: z
        .array(
          z.object({
            accountId: z.string().uuid(),
            amount: zMoney({ min: 0.01, max: 10_000_000 }),
            payerPhoneLast4: z.string().regex(/^\d{4}$/).optional(),
            payerReference: z.string().regex(/^[0-9A-Za-z]{4,16}$/).optional(),
          }),
        )
        .min(1)
        .max(4)
        .optional(),
      // Client-supplied invoice id, used by the offline POS so the receipt
      // the cashier already printed matches the eventual server record.
      invoiceId: z
        .string()
        .max(80)
        .regex(/^[A-Za-z0-9_\-:.]+$/)
        .optional(),
      // Loyalty redemption — refused by recordCartSale if customerPhone
      // is missing, the loyalty programme is disabled for the branch, or
      // the wallet balance is short.
      redeemPoints: zInt({ max: 1_000_000 }).optional(),
      applyCreditEgp: zMoney({ max: 1_000_000 }).optional(),
      // Partial payment: amount the customer paid at the counter on a
      // deferred sale. Distributed proportionally across the lines.
      amountPaidNow: zMoney({ max: 10_000_000 }).optional(),
      // Sales channel (migration 0057). Omit = store. Online tags WhatsApp /
      // Instagram / phone orders so analytics can split the two numbers.
      channel: z.enum(["store", "online"]).optional(),
      // S7 (doc 06 §6.5): offline replay of a sale the customer already
      // walked out with. Books the sale even when a line exceeds stock —
      // quantity floors at 0 and a discrepancy row lands in product_history.
      // Interactive sales leave it false and keep the INSUFFICIENT_STOCK 400.
      allowOversell: z.boolean().default(false),
      // SEC-06: optional justification stored with every exception this sale
      // uses (price override, backdate beyond 72 h, oversell).
      overrideReason: zText(500).optional(),
    })
    .superRefine(capPercentDiscount("orderDiscountType", "orderDiscountValue"))
    .optional(),
});

/** M-4: refusals an offline replay is held for (see apps/mobile
 *  src/offline/classify.ts PERMISSION_HOLD_CODES). */
const REPLAY_HOLD_CODES: ReadonlySet<string> = new Set([
  "PRICE_OVERRIDE_FORBIDDEN",
  "BACKDATE_FORBIDDEN",
  "OVERSELL_FORBIDDEN",
]);

export async function POST(req: NextRequest) {
  const r = await requirePermissionWithBranch("record_sales");
  if (!r.ok) return r.response;

  // L-D1: an outbox row is bound to the user who rang it up. If the cookie
  // now belongs to someone else (account switched in another tab mid-drain),
  // refuse with 401 so the web outbox HOLDS the row (classifyResponse: 401 →
  // "session", kept pending, attempt not counted) until its own user signs
  // back in. Never booked under the wrong cashier. Absent / empty header
  // (mobile, legacy rows) → no check.
  const outboxUser = req.headers.get("X-Outbox-User");
  if (outboxUser && outboxUser !== r.ctx.userId) {
    return NextResponse.json({ error: "OUTBOX_USER_MISMATCH" }, { status: 401 });
  }

  // Per-tenant rate guard. Cap a runaway POS or leaked-cookie attack to a
  // few hundred carts/min before it can DoS the DB pool. Checked AFTER
  // idempotency so a legitimate retry on the same key doesn't burn a
  // bucket slot.

  // Offline POS: replays of the same outbox row carry the same
  // Idempotency-Key. Short-circuit on a known key so the second POST
  // returns the original response without re-running the sale. The body is
  // read first because the cached entry is bound to (user, body): the same
  // key with a different sender or payload is refused (409), not replayed.
  const body = await req.json().catch(() => null);
  const idemp = validateIdempotencyKey(req.headers.get("Idempotency-Key"));
  const fingerprint = idemp ? requestFingerprint(r.ctx.userId, body) : null;
  if (idemp && fingerprint) {
    const hit = await lookupIdempotent(r.ctx.tenantId, idemp, fingerprint);
    if (hit.kind === "mismatch") {
      return NextResponse.json(IDEMPOTENCY_MISMATCH_BODY, { status: 409 });
    }
    if (hit.kind === "replay") {
      return NextResponse.json(hit.cached.body, { status: hit.cached.status });
    }
  }

  const rl = await checkTenantRateLimit(r.ctx.tenantId, "write.default");
  if (!rl.ok) return rl.response;

  // Multi-store sanity check: if the outbox row was rung up at a branch
  // the cashier later switched away from, refuse rather than book the
  // sale at the wrong branch. The header is set by the outbox client.
  const outboxBranch = req.headers.get("X-Outbox-Branch");
  if (outboxBranch && outboxBranch !== r.ctx.branchId) {
    return NextResponse.json(
      {
        error:
          "هذه الفاتورة كانت مُسجَّلة لفرع آخر. بدّل للفرع الصحيح ثم أعد المزامنة.",
      },
      { status: 409 },
    );
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  // S7 guard (doc 02 S13): a bare POST with the flag and no Idempotency-Key
  // is refused outright. The key is client-minted, so it grants nothing —
  // the actual gate is the `oversell` permission, checked in recordCartSale
  // against the real stock (SEC-06).
  if (parsed.data.options?.allowOversell && !idemp) {
    return NextResponse.json(
      { error: "OVERSELL_REQUIRES_IDEMPOTENCY_KEY" },
      { status: 400 },
    );
  }
  // Customer phone normalises to canonical +20 form so the customer-history
  // lookup matches across "0100…" and "+20100…" entries. Junk input becomes
  // null rather than rejecting the sale (the cashier shouldn't be blocked
  // from ringing up because of a typo).
  const normalisedCustomerPhone = parsed.data.options?.customerPhone
    ? normalizeEgyptPhone(parsed.data.options.customerPhone) ?? null
    : null;
  const { overrideReason, ...cartOptions } = parsed.data.options ?? {
    allowOversell: false,
  };
  try {
    const result = await recordCartSale(r.ctx.tenantId, parsed.data.lines, {
      ...cartOptions,
      customerPhone: normalisedCustomerPhone ?? undefined,
      customDate: parsed.data.options?.customDate
        ? new Date(parsed.data.options.customDate)
        : undefined,
      recordedByUserId: r.ctx.userId,
      recordedByRole: r.ctx.role === "owner" ? "owner" : "staff",
      branchId: r.ctx.branchId,
      // M3: lands on the anchor sales row under a partial unique index, so
      // the replay guard survives a Redis flush / TTL expiry.
      idempotencyKey: idemp ?? undefined,
      // Sale alerts (doc 16 §2): the recording device stays silent; an
      // offline sale syncing late says so. An idempotent replay never gets
      // here, so it can never ring twice.
      alertOrigin: parseAlertOrigin(req.headers.get("X-Alert-Origin")),
      outboxReplay: req.headers.get("X-Outbox-Replay") === "1",
      // SEC-06: price override / backdate / oversell come from the session's
      // permissions only — never from a header or body flag.
      authority: saleAuthorityFor(r.ctx),
      exceptionReason: overrideReason,
    });
    const totalQty = result.lines.reduce((s, l) => s + l.quantity, 0);
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "sale.create",
      category: "sale",
      entityType: "sale",
      entityId: result.saleIds[0] ?? null,
      entityLabel: result.invoiceId,
      branchId: r.ctx.branchId,
      metadata: {
        invoiceId: result.invoiceId,
        lineCount: result.lines.length,
        totalQuantity: totalQty,
        total: result.total,
        paymentMethod: result.paymentMethod,
        customerName: result.customerName,
        customerPhone: result.customerPhone,
        note: result.note,
        lines: result.lines,
        // S7: who booked an oversell, and by how much — auditable without
        // joining stock_discrepancies.
        ...(result.oversold.length > 0 ? { oversold: result.oversold } : {}),
        // Digital collections: the pending parts this cart created.
        ...(result.collectionIds?.length ? { collectionIds: result.collectionIds } : {}),
      },
    });
    // Cache the response so a replay of the same Idempotency-Key returns
    // the original instead of re-running the sale.
    if (idemp && fingerprint) {
      await rememberResponse(r.ctx.tenantId, idemp, 201, result, fingerprint);
    }
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    // M3 durable replay: the Redis entry was gone (flushed / expired / Redis
    // down) but the key is already on a sales row for this tenant. The
    // anchor INSERT is the first write of the transaction, so nothing was
    // booked twice. Answer exactly what the first call answered — after
    // checking it is the same user and the same cart, since there is no
    // fingerprint left to compare; anything else is 409 like the fast path.
    if (idemp && fingerprint && isUniqueViolation(err, SALES_IDEMPOTENCY_INDEX)) {
      const existing = await findCartSaleByIdempotencyKey(r.ctx.tenantId, idemp);
      if (existing) {
        const same = sameCart(
          { userId: existing.recordedByUserId, lines: existing.lineKeys },
          {
            userId: r.ctx.userId,
            lines: parsed.data.lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
          },
        );
        if (!same) {
          return NextResponse.json(IDEMPOTENCY_MISMATCH_BODY, { status: 409 });
        }
        // Re-warm the fast path so the next retry never reaches the DB.
        await rememberResponse(r.ctx.tenantId, idemp, 201, existing.sale, fingerprint);
        return NextResponse.json(existing.sale, { status: 201 });
      }
    }
    // Failures are NOT cached — only a 2xx is. A domain refusal (or a 500)
    // means nothing was booked, so replaying the key cannot double-post,
    // and the offline POS retries a refused sale under the SAME key with
    // corrected options (S7: `allowOversell: true` after the cashier
    // confirms the sell-anyway sheet) — a cached 400 would answer that
    // corrected retry with the stale refusal for 24h.
    if (isDomainError(err)) {
      // Second review M-4: an offline sale (goods already gone) refused for a
      // permission the cashier lacks is held on the device for review; tell
      // the owner too, so it never sits unnoticed in one till's queue.
      if (
        req.headers.get("X-Outbox-Replay") === "1" &&
        REPLAY_HOLD_CODES.has(err.code)
      ) {
        logActivity({
          tenantId: r.ctx.tenantId,
          actorUserId: r.ctx.userId,
          action: "sale.replay_held",
          category: "sale",
          entityType: "sale",
          entityLabel: parsed.data.options?.invoiceId ?? null,
          branchId: r.ctx.branchId,
          metadata: {
            code: err.code,
            invoiceId: parsed.data.options?.invoiceId ?? null,
            lineCount: parsed.data.lines.length,
            total: Math.round(
              parsed.data.lines.reduce((s, l) => s + l.quantity * l.pricePerUnit, 0) * 100,
            ) / 100,
            customDate: parsed.data.options?.customDate ?? null,
            detail: err.detail ?? null,
          },
        });
      }
      return NextResponse.json(domainErrorBody(err), { status: err.httpStatus });
    }
    // Truly unexpected — log and 500. Sentry breadcrumb already captured
    // by the global handler.
    // SEC-24: generic body + request id; the redacted cause goes to the log.
    return internalErrorResponse(err, "sales.cart.failed");
  }
}

import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";

import { requireTenant } from "@/lib/api/auth-helpers";
import { withTenant } from "@/lib/db";
import { tenants, users } from "@/lib/db/schema";
import { sendMail } from "@/lib/mailer";
import { rateLimit } from "@/lib/ratelimit";
import { logger } from "@/lib/logger";
import { zText } from "@/lib/validation/schemas";

/**
 * POST /api/support/contact { subject, message }
 * In-app "contact support" form (mobile + web). Emails the support inbox with
 * the store and sender details; Reply-To is the sender, so answering the
 * email from any mail client goes straight back to them.
 *
 * Reachable on an inactive (read-only) store — that is when people most
 * need help. Plain support channel: no payment links or prices are sent from
 * here (App Store 3.1.1).
 */
const SUPPORT_INBOX = (process.env.SUPPORT_INBOX || "support@thestoro.com").trim();

const schema = z.object({
  subject: zText(150, 2),
  message: zText(5000, 5),
});

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export async function POST(req: Request) {
  const r = await requireTenant({ allowSubscriptionRequired: true });
  if (!r.ok) return r.response;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "INVALID" }, { status: 400 });

  // 5 messages / hour / user: plenty for a real conversation, stops spam loops.
  const rl = await rateLimit("support.contact", r.ctx.userId, { limit: 5, windowSec: 60 * 60 });
  if (!rl.ok) return NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });

  const [row] = await withTenant(r.ctx.tenantId, (tx) =>
    tx
      .select({ store: tenants.name, slug: tenants.slug, email: users.email, name: users.name })
      .from(tenants)
      .innerJoin(users, eq(users.id, r.ctx.userId))
      .where(eq(tenants.id, r.ctx.tenantId))
      .limit(1),
  );
  const store = row?.store ?? "—";
  const from = row?.email ?? "";
  const who = row?.name ? `${row.name} <${from}>` : from;
  const { subject, message } = parsed.data;
  const platform = req.headers.get("authorization")?.startsWith("Bearer") ? "app" : "web";

  const facts: Array<[string, string]> = [
    ["المتجر", `${store} (${row?.slug ?? "—"})`],
    ["المرسل", who],
    ["الدور", r.ctx.role ?? "—"],
    ["المصدر", platform],
    ["حالة الاشتراك", r.ctx.walls?.includes("SUBSCRIPTION_REQUIRED") ? "غير نشط" : "نشط"],
  ];
  const text = [...facts.map(([k, v]) => `${k}: ${v}`), "", message].join("\n");
  const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:14px;color:#1A1A1A">
<table cellpadding="0" cellspacing="0" style="font-size:13px;color:#555;margin-bottom:14px">
${facts.map(([k, v]) => `<tr><td style="padding:2px 0 2px 14px">${esc(k)}</td><td style="font-weight:700;color:#1A1A1A">${esc(v)}</td></tr>`).join("")}
</table>
<div style="white-space:pre-wrap;line-height:1.8;border-top:1px solid #EEE;padding-top:12px">${esc(message)}</div>
</div>`;

  const res = await sendMail({
    to: SUPPORT_INBOX,
    subject: `[دعم] ${subject} — ${store}`,
    text,
    html,
    replyTo: from || undefined,
  });
  logger.info({ event: "support.contact", tenantId: r.ctx.tenantId, delivered: res.delivered });
  if (!res.delivered) return NextResponse.json({ error: "SEND_FAILED" }, { status: 502 });
  return NextResponse.json({ ok: true });
}

// Owner alerts — "someone installed the app", "a new store signed up",
// "a payment came in", mailed from the support mailbox to the platform owner.
//
// Recipients: OWNER_ALERT_EMAILS (comma-separated) in the server env. Unset →
// every call is a no-op (local dev, tests). Demo stores never alert.
// Fire-and-forget: callers `void notifyOwner(...)`; this never throws and
// never slows the request that triggered it.

import { sql } from "drizzle-orm";
import { isAuthInstallSeen, withTenant } from "@/lib/db";
import { logger } from "@/lib/logger";
import { sendMail } from "@/lib/mailer";
import { redis } from "@/lib/redis";

export type OwnerAlert =
  | {
      kind: "install";
      email: string;
      store: string | null;
      platform: string;
      appVersion: string | null;
      deviceName: string | null;
    }
  | { kind: "signup"; email: string; store: string; country: string | null; region: string | null; via: "app" | "web" }
  | { kind: "payment"; store: string; plan: string; amountEgp: number; method: string | null };

function recipients(): string[] {
  return (process.env.OWNER_ALERT_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /.+@.+\..+/.test(s));
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function render(a: OwnerAlert): { subject: string; rows: [string, string][] } {
  const when = new Date().toLocaleString("ar-EG", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" });
  switch (a.kind) {
    case "install":
      return {
        subject: `📲 حد نزّل ستورو: ${a.email}`,
        rows: [
          ["الإيميل", a.email],
          ["المتجر", a.store ?? "—"],
          ["الجهاز", `${a.platform === "ios" ? "iPhone" : "Android"} ${a.appVersion ?? ""} ${a.deviceName ?? ""}`.trim()],
          ["الوقت", when],
        ],
      };
    case "signup":
      return {
        subject: `🆕 متجر جديد اشترك: ${a.store}`,
        rows: [
          ["المتجر", a.store],
          ["الإيميل", a.email],
          ["المكان", [a.region, a.country].filter(Boolean).join("، ") || "—"],
          ["من", a.via === "app" ? "الأبليكيشن" : "الموقع"],
          ["الوقت", when],
        ],
      };
    case "payment":
      return {
        subject: `💰 دفع جديد: ${a.amountEgp.toLocaleString("en-US")} ج.م من ${a.store}`,
        rows: [
          ["المتجر", a.store],
          ["الباقة", a.plan],
          ["المبلغ", `${a.amountEgp.toLocaleString("en-US")} ج.م`],
          ["طريقة الدفع", a.method ?? "EasyKash"],
          ["الوقت", when],
        ],
      };
  }
}

export async function notifyOwner(alert: OwnerAlert): Promise<void> {
  const to = recipients();
  if (to.length === 0) return;
  try {
    const { subject, rows } = render(alert);
    const text = rows.map(([k, v]) => `${k}: ${v}`).join("\n") + "\n\nلوحة IT: https://thestoro.com/admin/it";
    const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:14px;color:#111">
<table cellpadding="6" style="border-collapse:collapse">${rows
      .map(([k, v]) => `<tr><td style="color:#666">${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`)
      .join("")}</table>
<p><a href="https://thestoro.com/admin/it">افتح لوحة IT</a></p></div>`;
    await Promise.all(to.map((addr) => sendMail({ to: addr, subject, text, html })));
  } catch (err) {
    logger.warn({ event: "owner_alert.failed", kind: alert.kind, reason: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * First time this install_id signs in, for a real (non-demo) store → alert.
 * Called BEFORE the device row is written, so "seen before" means a row from
 * an earlier sign-in. Redis SET NX guards against two parallel sign-ins.
 */
export async function alertIfNewInstall(input: {
  installId: string | undefined;
  tenantId: string;
  email: string;
  platform: string | undefined;
  appVersion: string | undefined;
  deviceName: string | undefined;
}): Promise<void> {
  if (recipients().length === 0) return;
  if (!input.installId || (input.platform !== "ios" && input.platform !== "android")) return;
  try {
    // "Seen on any store" is a platform-wide question: answered by the
    // boolean SECURITY DEFINER auth_install_seen() (0088), never by reading
    // other tenants' session rows.
    if (await isAuthInstallSeen(input.installId)) return;
    const rows = (await withTenant(input.tenantId, (tx) => tx.execute(sql`
      SELECT t.is_demo, t.name FROM tenants t WHERE t.id = ${input.tenantId}
    `))) as unknown as { is_demo: boolean; name: string }[];
    const r = rows[0];
    if (!r || r.is_demo) return;
    if (redis) {
      const fresh = await redis.set(`owner-alert:install:${input.installId}`, "1", "EX", 86_400, "NX");
      if (fresh !== "OK") return;
    }
    await notifyOwner({
      kind: "install",
      email: input.email,
      store: r.name,
      platform: input.platform,
      appVersion: input.appVersion ?? null,
      deviceName: input.deviceName ?? null,
    });
  } catch (err) {
    logger.warn({ event: "owner_alert.install_check_failed", reason: err instanceof Error ? err.message : String(err) });
  }
}

import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { notifyOwner } from "@/lib/ops/owner-alerts";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { db, isTenantSlugTaken } from "@/lib/db";
import {
  users,
  tenants,
  tenantMembers,
  shopSettings,
  branches,
} from "@/lib/db/schema";
import { DEFAULT_MESSAGE_TEMPLATE } from "@/lib/settings.defaults";
import { ensureSubscription } from "@/lib/repo/subscriptions";
import { sendMail } from "@/lib/mailer";
import { buildWelcomeEmail } from "@/lib/mail/welcome";
import type { Locale } from "@/lib/i18n/config";
import { findCountry } from "@matgary/domain/geo/arab-countries";
import { zText } from "@/lib/validation/schemas";

/**
 * Create an owner account and its store.
 *
 * Lifted out of the signupAction server action so a native client can reach
 * it. Everything the action did — validation, the uniqueness checks, the
 * user + tenant + primary branch + membership + shop settings transaction, and
 * the subscription bootstrap — is here, unchanged. The ONLY thing left behind
 * in the action is the final signIn(), because that is the one step the two
 * transports genuinely differ on: the web sets a cookie, native mints bearer
 * tokens. Neither gets a second copy of the account creation.
 */

export const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8).max(128),
  storeName: zText(80, 1),
  // The store handle becomes the @-suffix of every staff login (ahmed@<handle>).
  // Owner-chosen and editable so they end up with something they can actually
  // dictate to their cashier — auto-derived slugs from Arabic names produce
  // unusable random strings.
  storeHandle: z
    .string()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/),
  // Sign-up step 03 — where the store is. ISO code of one of the 22 Arab
  // League countries plus a division id from @matgary/domain/geo. Optional so
  // a client that predates the step still signs up; when sent, both must be
  // present and the division must belong to the country.
  country: z.string().length(2).toUpperCase().optional(),
  region: zText(60, 1).optional(),
}).superRefine((v, ctx) => {
  if (v.country === undefined && v.region === undefined) return;
  const country = findCountry(v.country);
  if (!country || !country.divisions.some((d) => d.id === v.region)) {
    ctx.addIssue({ code: "custom", path: ["location"], message: "LOCATION_INVALID" });
  }
});

export type SignupInput = z.infer<typeof signupSchema>;

export type SignupErrorCode =
  | "RATE_LIMITED"
  | "BAD_EMAIL_FORMAT"
  | "WEAK_PASSWORD"
  | "STORE_NAME_REQUIRED"
  | "HANDLE_INVALID"
  | "EMAIL_TAKEN"
  | "HANDLE_TAKEN"
  | "LOCATION_INVALID"
  | "AUTO_LOGIN_FAILED"
  | "INTERNAL";

export type SignupField = "email" | "password" | "storeName" | "storeHandle" | "location";

export type CreateAccountResult =
  | { ok: true; userId: string; email: string; tenantId: string }
  | { ok: false; code: SignupErrorCode; field?: SignupField };

// Map zod path → code so the per-field validation message is locale-agnostic.
export function signupCodeForField(field: SignupField | undefined): SignupErrorCode {
  switch (field) {
    case "email":
      return "BAD_EMAIL_FORMAT";
    case "password":
      return "WEAK_PASSWORD";
    case "storeName":
      return "STORE_NAME_REQUIRED";
    case "location":
      return "LOCATION_INVALID";
    case "storeHandle":
    default:
      return "HANDLE_INVALID";
  }
}

export async function createAccount(
  raw: unknown,
  locale: Locale,
  opts: { via?: "app" | "web" } = {},
): Promise<CreateAccountResult> {
  const parsed = signupSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const head = first?.path[0];
    const field = (head === "country" || head === "region" ? "location" : head) as SignupField | undefined;
    return { ok: false, code: signupCodeForField(field), field };
  }

  const { email, password, storeName, storeHandle, country, region } = parsed.data;

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (existing) {
    return { ok: false, code: "EMAIL_TAKEN", field: "email" };
  }

  const passwordHash = await bcrypt.hash(password, 12);

  const slug = storeHandle.toLowerCase();
  // Cross-tenant existence check: boolean SECURITY DEFINER (0088).
  if (await isTenantSlugTaken(slug)) {
    return { ok: false, code: "HANDLE_TAKEN", field: "storeHandle" };
  }

  const created = await db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ email, passwordHash, name: null, locale })
      .returning({ id: users.id });

    // Enter the new tenant's context BEFORE inserting it (0088: tenants is
    // only visible / writable inside its own context).
    const newTenantId = randomUUID();
    await tx.execute(sql`select set_config('app.tenant_id', ${newTenantId}, true)`);
    const [tenant] = await tx
      .insert(tenants)
      .values({ id: newTenantId, name: storeName, slug, country: country ?? null, region: region ?? null })
      .returning({ id: tenants.id });

    const [primaryBranch] = await tx
      .insert(branches)
      .values({
        tenantId: tenant.id,
        slug: "main",
        name: storeName,
        isPrimary: true,
        isActive: true,
      })
      .returning({ id: branches.id });

    await tx.insert(tenantMembers).values({
      tenantId: tenant.id,
      userId: user.id,
      role: "owner",
    });

    await tx.insert(shopSettings).values({
      tenantId: tenant.id,
      branchId: primaryBranch.id,
      shopName: "",
      messageTemplate: DEFAULT_MESSAGE_TEMPLATE,
    });

    return { userId: user.id, tenantId: tenant.id };
  });

  try {
    await ensureSubscription(created.tenantId);
  } catch (err) {
    console.warn("[signup] ensureSubscription failed (non-fatal):", err);
  }

  // Welcome email. Not awaited: SMTP can take a second or two and must never
  // slow down or fail the signup itself (sendMail never throws).
  void sendWelcomeEmail(email, storeName, locale);
  // Owner alert: a new store signed up (lib/ops/owner-alerts; no-op without
  // OWNER_ALERT_EMAILS). Demo stores never come through createAccount.
  void notifyOwner({
    kind: "signup",
    email,
    store: storeName,
    country: country ?? null,
    region: region ?? null,
    via: opts.via ?? "web",
  });

  return { ok: true, userId: created.userId, email, tenantId: created.tenantId };
}

async function sendWelcomeEmail(to: string, storeName: string, locale: Locale): Promise<void> {
  try {
    const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://thestoro.com").replace(/\/+$/, "");
    const mail = buildWelcomeEmail(locale, { storeName, appUrl });
    const res = await sendMail({ to, ...mail });
    if (!res.delivered) console.warn("[signup] welcome email not delivered:", res.reason);
  } catch (err) {
    console.warn("[signup] welcome email failed (non-fatal):", err);
  }
}

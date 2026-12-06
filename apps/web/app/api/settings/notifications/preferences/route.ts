// Notification Center — user preference + tenant override CRUD.
//
// GET  → current resolved preferences for the caller (user row ∪ tenant override
//        ∪ system default) per event.
// PATCH → update ONE event. Scope = 'user' writes notification_preferences;
//        scope = 'tenant' writes tenant_notification_overrides. Tenant-scope
//        edits are owner-only (or any user with manage_settings).
//
// Every PATCH emits an activity_logs row so the owner can see who changed
// what.

import { can } from "@/lib/permissions";
import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";

import { withTenant } from "@/lib/db";
import {
  notificationPreferences,
  tenantNotificationOverrides,
} from "@/lib/db/schema";
import { requireTenant } from "@/lib/api/auth-helpers";
import {
  DEFAULT_EVENT_PREFERENCE,
  isNotificationEventType,
  type NotificationEventType,
  type TenantMemberRole,
} from "@/lib/notifications/event-types";
import { DEFAULT_PUSH } from "@/lib/repo/notifications";
import { logActivity } from "@/lib/repo/activity";
import { legacyCodeValidationResponse } from "@/lib/api/validation-response";
import { zText } from "@/lib/validation/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z.object({
  eventType: zText(80, 3),
  scope: z.enum(["user", "tenant"]),
  // user-scope fields
  inApp: z.boolean().optional(),
  push: z.boolean().optional(),
  email: z.boolean().optional(),
  digestMode: z.enum(["instant", "digest"]).optional(),
  // tenant-scope field
  enabled: z.boolean().optional(),
});

export async function GET() {
  const r = await requireTenant();
  if (!r.ok) return r.response;

  const [userRows, tenantRows] = await withTenant(r.ctx.tenantId, (tx) =>
    Promise.all([
      tx
        .select()
        .from(notificationPreferences)
        .where(
          and(
            eq(notificationPreferences.tenantId, r.ctx.tenantId),
            eq(notificationPreferences.userId, r.ctx.userId),
          ),
        ),
      tx
        .select()
        .from(tenantNotificationOverrides)
        .where(eq(tenantNotificationOverrides.tenantId, r.ctx.tenantId)),
    ]),
  );

  return NextResponse.json({
    tenantId: r.ctx.tenantId,
    userId: r.ctx.userId,
    userPreferences: userRows.map((row) => ({
      eventType: row.eventType,
      inApp: row.inApp,
      push: row.push,
      email: row.email,
      digestMode: row.digestMode,
    })),
    tenantOverrides: tenantRows.map((row) => ({
      eventType: row.eventType,
      enabled: row.enabled,
      updatedByUserId: row.updatedByUserId,
      updatedAt: row.updatedAt.toISOString(),
    })),
  });
}

export async function PATCH(req: Request) {
  const r = await requireTenant();
  if (!r.ok) return r.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "INVALID_JSON" }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return legacyCodeValidationResponse("INVALID_BODY", parsed.error, req);
  }
  if (!isNotificationEventType(parsed.data.eventType)) {
    return NextResponse.json({ error: "UNKNOWN_EVENT_TYPE" }, { status: 400 });
  }
  const eventType = parsed.data.eventType as NotificationEventType;

  // SEC-28 / A2-13: tenant-wide overrides silence alerts for EVERY member,
  // so they need a manage permission (owner always), not view_settings.
  if (parsed.data.scope === "tenant") {
    const canManage =
      can(r.ctx, "manage_digest_settings");
    if (!canManage) {
      return NextResponse.json(
        { error: "FORBIDDEN", reason: "manage_digest_settings required" },
        { status: 403 },
      );
    }
    if (parsed.data.enabled === undefined) {
      return NextResponse.json(
        { error: "INVALID_BODY", reason: "enabled required for tenant scope" },
        { status: 400 },
      );
    }

    const enabled: boolean = parsed.data.enabled;
    // Read current state for the audit trail, then UPSERT — one tenant tx
    // (tenant_notification_overrides is FORCE-RLS since migration 0082).
    const existing = await withTenant(r.ctx.tenantId, async (tx) => {
      const [existing] = await tx
        .select({ enabled: tenantNotificationOverrides.enabled })
        .from(tenantNotificationOverrides)
        .where(
          and(
            eq(tenantNotificationOverrides.tenantId, r.ctx.tenantId),
            eq(tenantNotificationOverrides.eventType, eventType),
          ),
        )
        .limit(1);

      // UPSERT the override row.
      if (existing) {
        await tx
          .update(tenantNotificationOverrides)
          .set({
            enabled,
            updatedByUserId: r.ctx.userId,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(tenantNotificationOverrides.tenantId, r.ctx.tenantId),
              eq(tenantNotificationOverrides.eventType, eventType),
            ),
          );
      } else {
        await tx.insert(tenantNotificationOverrides).values({
          tenantId: r.ctx.tenantId,
          eventType,
          enabled,
          updatedByUserId: r.ctx.userId,
        });
      }
      return existing;
    });

    await logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "notification.preference.changed",
      category: "settings",
      entityType: "tenant_notification_override",
      // activity_logs.entity_id is uuid; the event name moves into metadata.
      entityId: r.ctx.tenantId,
      entityLabel: eventType,
      metadata: {
        scope: "tenant",
        eventType,
        before: existing ? { enabled: existing.enabled } : null,
        after: { enabled: parsed.data.enabled },
      },
    });

    return NextResponse.json({ ok: true });
  }

  // User-scope write — anyone can edit their own channel preferences.
  const role: TenantMemberRole = r.ctx.role === "owner" ? "owner" : "staff";
  const systemDefault = DEFAULT_EVENT_PREFERENCE[role][eventType];
  const defaultPush = (DEFAULT_PUSH[role] ?? DEFAULT_PUSH.staff)[eventType];

  // notification_preferences is FORCE-RLS: read and write inside the
  // caller's tenant tx (the plain pool saw no rows and the insert failed).
  const { existing, next } = await withTenant(r.ctx.tenantId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(notificationPreferences)
      .where(
        and(
          eq(notificationPreferences.tenantId, r.ctx.tenantId),
          eq(notificationPreferences.userId, r.ctx.userId),
          eq(notificationPreferences.eventType, eventType),
        ),
      )
      .limit(1);

    // Compose the new row — unspecified channels fall back to the existing row
    // if any, else the system default. This lets the UI toggle one channel at
    // a time without round-tripping the whole shape.
    const next = {
      inApp: parsed.data.inApp ?? existing?.inApp ?? systemDefault.inApp,
      push: parsed.data.push ?? existing?.push ?? defaultPush,
      email: parsed.data.email ?? existing?.email ?? systemDefault.email,
      digestMode:
        parsed.data.digestMode ??
        (existing?.digestMode === "digest" ? "digest" : "instant"),
    };

    if (existing) {
      await tx
        .update(notificationPreferences)
        .set({
          inApp: next.inApp,
          push: next.push,
          email: next.email,
          digestMode: next.digestMode,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(notificationPreferences.tenantId, r.ctx.tenantId),
            eq(notificationPreferences.userId, r.ctx.userId),
            eq(notificationPreferences.eventType, eventType),
          ),
        );
    } else {
      await tx.insert(notificationPreferences).values({
        tenantId: r.ctx.tenantId,
        userId: r.ctx.userId,
        eventType,
        inApp: next.inApp,
        push: next.push,
        email: next.email,
        digestMode: next.digestMode,
      });
    }
    return { existing, next };
  });

  await logActivity({
    tenantId: r.ctx.tenantId,
    actorUserId: r.ctx.userId,
    action: "notification.preference.changed",
    category: "settings",
    entityType: "notification_preference",
    entityId: r.ctx.userId,
    entityLabel: eventType,
    metadata: {
      scope: "user",
      eventType,
      before: existing
        ? {
            inApp: existing.inApp,
            push: existing.push,
            email: existing.email,
            digestMode: existing.digestMode,
          }
        : null,
      after: next,
    },
  });

  return NextResponse.json({ ok: true });
}

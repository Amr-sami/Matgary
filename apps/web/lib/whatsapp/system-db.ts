// The one DB handle the WhatsApp webhook pipeline uses for wa_webhook_events
// and for routing an inbound event to its tenant.
//
// Why not the tenant pool: wa_webhook_events is FORCE-RLS (migration 0081)
// with the standard tenant policy, so a NULL-tenant (quarantined / orphaned)
// row is invisible to matgary_app. Ingest, routing and the state machine run
// before — or regardless of — any tenant session, so they need the BYPASSRLS
// handle. Every query through it filters by an explicit id; tenant-facing
// reads of this table go through withTenant instead (webhook-events.ts
// listTenantEvents) and never through this module.
//
// Import this ONLY from the webhook pipeline (webhook-events.ts,
// webhook-processor.ts, connections.ts resolution, jobs.ts) and admin routes.

import "server-only";
// eslint-disable-next-line no-restricted-imports -- webhook ingest is a system path with no tenant yet; see header.
import { getAdminDb } from "@/lib/admin/db";

export function whatsappSystemDb() {
  return getAdminDb();
}

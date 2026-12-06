/**
 * SEC-01 — no tenant may read, count, replay or identify another tenant's or
 * an unassigned (quarantined / deleted-tenant) WhatsApp webhook event.
 *
 * Real DB (skipped unless DATABASE_URL names a "test" database). Rows are
 * seeded through the webhook pipeline's own BYPASSRLS handle, exactly as
 * ingest writes them; every read under test goes through the tenant pool,
 * the tenant routes, or the platform-admin routes.
 */
import { NextRequest } from "next/server";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

const tenantCtx = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));
const adminSession = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));
vi.mock("@/lib/api/auth-helpers", () => ({
  requireTenantWithBranch: async () => ({ ok: true, ctx: tenantCtx.value }),
}));
vi.mock("@/lib/admin/session", () => ({
  resolveSessionFromCookies: async () => adminSession.value,
}));
// Inline replay path (no BullMQ job leaves the test).
vi.mock("@/lib/whatsapp/queue", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isQueueEnabled: () => false,
}));

const { db, withTenant } = await import("@/lib/db");
const { tenants, tenantMembers, users, branches, waWebhookEvents, admins } = await import("@/lib/db/schema");
const { whatsappSystemDb } = await import("@/lib/whatsapp/system-db");
const { listTenantEvents } = await import("@/lib/whatsapp/webhook-events");
const eventsRoute = await import("@/app/api/whatsapp/webhook/events/route");
const replayRoute = await import("@/app/api/whatsapp/webhook/events/[id]/replay/route");
const adminList = await import("@/app/api/admin/whatsapp/quarantine/route");
const adminReplay = await import("@/app/api/admin/whatsapp/quarantine/[id]/replay/route");

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
const tag = () => Math.random().toString(36).slice(2, 8);

interface Shop { tenantId: string; userId: string; branchId: string }
async function makeShop(name: string): Promise<Shop> {
  return db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `wa-${tag()}-${Date.now()}@sec.test`, passwordHash: "x" }).returning({ id: users.id });
    const [t] = await tx.insert(tenants).values({ name, slug: `wa-${tag()}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true)`);
    const [b] = await tx.insert(branches).values({ tenantId: t.id, slug: "main", name, isPrimary: true }).returning({ id: branches.id });
    await tx.insert(tenantMembers).values({ tenantId: t.id, userId: u.id, role: "owner" });
    return { tenantId: t.id, userId: u.id, branchId: b.id };
  });
}

async function seedEvent(tenantId: string | null, branchId: string | null, status: string, body: string): Promise<string> {
  const [row] = await whatsappSystemDb()
    .insert(waWebhookEvents)
    .values({
      providerEventId: `msg:sec-${tag()}-${Date.now()}`,
      eventType: "message.received",
      tenantId,
      branchId,
      phoneNumberId: `pn-${tag()}`,
      wabaId: null,
      payload: { message: { id: "x", from: "201000000000", text: { body } } },
      processingStatus: status,
      receivedAt: new Date(),
    })
    .returning({ id: waWebhookEvents.id });
  return row!.id;
}

const asOwner = (s: Shop) => {
  tenantCtx.value = { tenantId: s.tenantId, userId: s.userId, branchId: s.branchId, role: "owner", permissions: [] };
};
const getEvents = (qs: string) => eventsRoute.GET(new NextRequest(`http://localhost/api/whatsapp/webhook/events?${qs}`));
const replay = (id: string) => replayRoute.POST(new Request("http://localhost"), { params: Promise.resolve({ id }) });

let A: Shop, B: Shop;
let evA: string, evB: string, evNull: string, evOrphan: string, evAQuarantined: string;

beforeAll(async () => {
  if (!hasTestDb) return;
  A = await makeShop("WA Store A");
  B = await makeShop("WA Store B");
  evA = await seedEvent(A.tenantId, A.branchId, "processed", "A-SECRET-MESSAGE");
  evAQuarantined = await seedEvent(A.tenantId, A.branchId, "quarantined", "A-QUARANTINED");
  evB = await seedEvent(B.tenantId, B.branchId, "processed", "B-OWN-MESSAGE");
  evNull = await seedEvent(null, null, "quarantined", "UNROUTED-OTHER-STORE");
  // What a pre-0081 tenant deletion left behind: processed, tenant gone.
  evOrphan = await seedEvent(null, null, "processed", "DELETED-STORE-MESSAGE");
});

describe.skipIf(!hasTestDb)("SEC-01 wa_webhook_events quarantine", () => {
  it("the tenant pool sees only the caller's rows — never A's or unassigned ones (RLS)", async () => {
    const rows = await withTenant(B.tenantId, (tx) => tx.select({ id: waWebhookEvents.id, t: waWebhookEvents.tenantId }).from(waWebhookEvents));
    expect(rows.map((r) => r.id)).toContain(evB);
    expect(rows.every((r) => r.t === B.tenantId)).toBe(true);
    const [{ n }] = (await withTenant(B.tenantId, (tx) =>
      tx.execute(sql`select count(*)::int as n from wa_webhook_events where tenant_id is null or tenant_id <> ${B.tenantId}`),
    )) as unknown as Array<{ n: number }>;
    expect(n).toBe(0);
    // No tenant set at all: nothing.
    const [{ n: none }] = (await db.execute(sql`select count(*)::int as n from wa_webhook_events`)) as unknown as Array<{ n: number }>;
    expect(none).toBe(0);
  });

  it("the app role cannot write an unassigned or foreign row", async () => {
    await expect(
      withTenant(B.tenantId, (tx) =>
        tx.insert(waWebhookEvents).values({ providerEventId: `x-${tag()}`, eventType: "unknown", tenantId: null, payload: {}, processingStatus: "quarantined" }),
      ),
    ).rejects.toThrow();
    await withTenant(B.tenantId, (tx) => tx.update(waWebhookEvents).set({ processingStatus: "failed" }).where(eq(waWebhookEvents.id, evNull)));
    const [still] = await whatsappSystemDb().select({ s: waWebhookEvents.processingStatus }).from(waWebhookEvents).where(eq(waWebhookEvents.id, evNull));
    expect(still!.s).toBe("quarantined");
  });

  it("listTenantEvents for B returns none of A's or unassigned events", async () => {
    const rows = await listTenantEvents({ tenantId: B.tenantId, status: "all", limit: 200 });
    const ids = rows.map((r) => r.id);
    expect(ids).toContain(evB);
    for (const foreign of [evA, evAQuarantined, evNull, evOrphan]) expect(ids).not.toContain(foreign);
  });

  it("GET ?scope=quarantine is refused to a tenant owner (no count, no rows)", async () => {
    asOwner(B);
    for (const qs of ["scope=quarantine&status=all", "scope=quarantine&status=quarantined&limit=200"]) {
      const res = await getEvents(qs);
      expect(res.status).toBe(403);
      const text = await res.text();
      expect(text).not.toContain("UNROUTED-OTHER-STORE");
      expect(text).not.toContain("DELETED-STORE-MESSAGE");
      expect(text).not.toMatch(/"count"/);
    }
  });

  it("GET (tenant scope) returns only the caller's events, never A's message text", async () => {
    asOwner(B);
    const res = await getEvents("status=all&limit=200");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { events: Array<{ id: string; tenantId: string | null }> };
    expect(body.events.every((e) => e.tenantId === B.tenantId)).toBe(true);
    const text = JSON.stringify(body);
    for (const s of ["A-SECRET-MESSAGE", "A-QUARANTINED", "UNROUTED-OTHER-STORE", "DELETED-STORE-MESSAGE", A.tenantId]) {
      expect(text).not.toContain(s);
    }
  });

  it("B cannot replay A's quarantined event, an unassigned one, or an orphan — same 404, no tenant id echoed", async () => {
    asOwner(B);
    for (const id of [evAQuarantined, evNull, evOrphan, evA]) {
      const res = await replay(id);
      expect(res.status).toBe(404);
      const text = await res.text();
      expect(text).not.toContain(A.tenantId);
      expect(text).toBe(JSON.stringify({ ok: false, error: "Not found" }));
    }
    const rows = await whatsappSystemDb()
      .select({ id: waWebhookEvents.id, t: waWebhookEvents.tenantId, s: waWebhookEvents.processingStatus })
      .from(waWebhookEvents)
      .where(sql`${waWebhookEvents.id} in (${evAQuarantined}, ${evNull})`);
    expect(rows.find((r) => r.id === evNull)).toMatchObject({ t: null, s: "quarantined" });
    expect(rows.find((r) => r.id === evAQuarantined)).toMatchObject({ t: A.tenantId, s: "quarantined" });
  });

  it("A's owner can replay A's own quarantined event; the response carries no tenant id", async () => {
    asOwner(A);
    const res = await replay(evAQuarantined);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("tenantId");
    // No connection matches the synthetic phone id → still unrouted, row untouched.
    expect(body.ok).toBe(false);
  });

  it("platform admin with it.read lists the unassigned quarantine; ops_admin gets 404", async () => {
    const [root] = await whatsappSystemDb().select({ id: admins.id }).from(admins).limit(1);
    adminSession.value = { sessionId: "s", adminId: root!.id, adminEmail: "root@x", adminRole: "it_admin", mustRotate: false, mfaVerified: true, displayName: null, expiresAt: new Date(Date.now() + 60_000) };
    const res = await adminList.GET(new NextRequest("http://localhost/api/admin/whatsapp/quarantine?status=all&limit=200"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { events: Array<{ id: string; tenantId: string | null }> };
    const ids = body.events.map((e) => e.id);
    expect(ids).toContain(evNull);
    expect(ids).toContain(evOrphan);
    expect(ids).not.toContain(evB);
    expect(body.events.every((e) => e.tenantId === null)).toBe(true);

    adminSession.value = { ...adminSession.value, adminRole: "ops_admin" };
    expect((await adminList.GET(new NextRequest("http://localhost/api/admin/whatsapp/quarantine"))).status).toBe(404);
    adminSession.value = null;
    expect((await adminList.GET(new NextRequest("http://localhost/api/admin/whatsapp/quarantine"))).status).toBe(404);
  });

  it("platform admin replay (it.manage) re-resolves an unassigned event; still unrouted without a connection", async () => {
    const [root] = await whatsappSystemDb().select({ id: admins.id }).from(admins).limit(1);
    adminSession.value = { sessionId: "s", adminId: root!.id, adminEmail: "root@x", adminRole: "it_admin", mustRotate: false, mfaVerified: true, displayName: null, expiresAt: new Date(Date.now() + 60_000) };
    const res = await adminReplay.POST(new Request("http://localhost"), { params: Promise.resolve({ id: evNull }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, reason: "still_unrouted" });
    adminSession.value = { ...adminSession.value, adminRole: "ops_admin" };
    const denied = await adminReplay.POST(new Request("http://localhost"), { params: Promise.resolve({ id: evNull }) });
    expect(denied.status).toBe(404);
    adminSession.value = null;
  });

  it("deleting a store deletes its webhook events (ON DELETE CASCADE) — nothing becomes an orphan", async () => {
    const C = await makeShop("WA Store C");
    const evC = await seedEvent(C.tenantId, C.branchId, "processed", "C-MESSAGE");
    await whatsappSystemDb().delete(tenants).where(eq(tenants.id, C.tenantId));
    const left = await whatsappSystemDb().select({ id: waWebhookEvents.id }).from(waWebhookEvents).where(eq(waWebhookEvents.id, evC));
    expect(left).toHaveLength(0);
    asOwner(B);
    const text = await (await getEvents("status=all&limit=200")).text();
    expect(text).not.toContain("C-MESSAGE");
  });
});

import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { redis } from "@/lib/redis";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Check = { ok: true; status: string } | { ok: false; err: string };

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(
        () => reject(new Error(`${label} timeout after ${ms}ms`)),
        ms,
      ),
    ),
  ]);
}

async function checkDb(): Promise<Check> {
  try {
    // SEC-19: the runtime pool must not be a superuser / BYPASSRLS role —
    // RLS would be void with no error. In production that is "not ready".
    const res = (await withTimeout(
      db.execute(sql`select (rolsuper or rolbypassrls) as privileged from pg_roles where rolname = current_user`),
      1000,
      "db",
    )) as unknown;
    const rows = (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as Array<{
      privileged?: boolean;
    }>;
    if (rows[0]?.privileged) {
      if (process.env.NODE_ENV === "production") return { ok: false, err: "privileged-db-role" };
      return { ok: true, status: "ok (privileged role: RLS not enforced)" };
    }
    return { ok: true, status: "ok" };
  } catch (err) {
    return { ok: false, err: err instanceof Error ? err.message : String(err) };
  }
}

async function checkRedis(): Promise<Check> {
  if (!redis) return { ok: true, status: "disabled" };
  try {
    await withTimeout(redis.ping(), 1000, "redis");
    return { ok: true, status: "ok" };
  } catch (err) {
    return { ok: false, err: err instanceof Error ? err.message : String(err) };
  }
}

export async function GET() {
  const [dbRes, redisRes] = await Promise.all([checkDb(), checkRedis()]);
  const ready = dbRes.ok && redisRes.ok;
  return NextResponse.json(
    {
      status: ready ? "ready" : "not-ready",
      db: dbRes.ok ? dbRes.status : "fail",
      redis: redisRes.ok ? redisRes.status : "fail",
    },
    { status: ready ? 200 : 503 },
  );
}

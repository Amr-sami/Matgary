// IT dashboard probes — run every 5 minutes by /api/cron/it-probe.
//
// Each probe times one dependency and records { ms, ok } into Redis
// (lib/it/telemetry). Together they give the latency + uptime charts and
// the "is this API key still valid" signals on /admin/it:
//
//   db      SELECT 1 on the tenant pool
//   redis   PING
//   site    GET <app url>/readyz through Cloudflare + nginx (what users hit)
//   ai      GET the Gemini model list WITH the key → 200 means key valid
//   smtp    nodemailer verify() → login works
//   expo    Expo push API reachable
//   meta    Graph API reachable (WhatsApp Cloud)
//
// A probe that is not configured (no key) records nothing, so the dashboard
// shows "not configured" instead of a red bar.

import { sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import { db } from "@/lib/db";
import { redis } from "@/lib/redis";
import { recordProbe } from "@/lib/it/telemetry";

const TIMEOUT_MS = 8000;

export const PROBES = ["db", "redis", "site", "ai", "smtp", "expo", "meta"] as const;
export type ProbeName = (typeof PROBES)[number];

async function timed(fn: () => Promise<boolean | string>): Promise<{ ms: number; ok: boolean; detail?: string }> {
  const t0 = performance.now();
  try {
    const r = await Promise.race([
      fn(),
      new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), TIMEOUT_MS)),
    ]);
    const ms = Math.round(performance.now() - t0);
    if (r === true) return { ms, ok: true };
    return { ms, ok: false, detail: typeof r === "string" ? r : "failed" };
  } catch (e) {
    return { ms: Math.round(performance.now() - t0), ok: false, detail: e instanceof Error ? e.message.slice(0, 120) : "error" };
  }
}

async function httpOk(url: string, init?: RequestInit): Promise<boolean | string> {
  const res = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  return res.ok ? true : `HTTP ${res.status}`;
}

function appUrl(): string | null {
  const u = process.env.NEXT_PUBLIC_APP_URL;
  return u ? u.replace(/\/+$/, "") : null;
}

/** Which probes have what they need to run. */
export function probeConfigured(name: ProbeName): boolean {
  switch (name) {
    case "db":
    case "expo":
    case "meta":
      return true;
    case "redis":
      return !!redis;
    case "site":
      return !!appUrl();
    case "ai":
      return !!process.env.GEMINI_API_KEY;
    case "smtp":
      return !!process.env.SMTP_HOST;
  }
}

async function run(name: ProbeName): Promise<{ ms: number; ok: boolean; detail?: string }> {
  switch (name) {
    case "db":
      return timed(async () => {
        await db.execute(sql`select 1`);
        return true;
      });
    case "redis":
      return timed(async () => (await redis!.ping()) === "PONG");
    case "site":
      return timed(() => httpOk(`${appUrl()}/readyz`));
    case "ai":
      return timed(() =>
        httpOk("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", {
          headers: { "x-goog-api-key": process.env.GEMINI_API_KEY ?? "" },
        }),
      );
    case "smtp":
      return timed(async () => {
        const t = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port: Number(process.env.SMTP_PORT ?? 587),
          secure: process.env.SMTP_SECURE === "1",
          auth: process.env.SMTP_USER
            ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? "" }
            : undefined,
          connectionTimeout: TIMEOUT_MS,
        });
        try {
          return await t.verify();
        } finally {
          t.close();
        }
      });
    case "expo":
      // Any HTTP answer means the service is up; only a network failure is down.
      return timed(async () => {
        const res = await fetch("https://exp.host/--/api/v2/push/getReceipts", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ids: [] }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        return res.status < 500 ? true : `HTTP ${res.status}`;
      });
    case "meta":
      return timed(async () => {
        const res = await fetch("https://graph.facebook.com/", { signal: AbortSignal.timeout(TIMEOUT_MS) });
        return res.status < 500 ? true : `HTTP ${res.status}`;
      });
  }
}

/** Runs every configured probe in parallel and records the results. */
export async function runProbes(): Promise<Record<string, { ms: number; ok: boolean; detail?: string } | null>> {
  const out: Record<string, { ms: number; ok: boolean; detail?: string } | null> = {};
  await Promise.all(
    PROBES.map(async (name) => {
      if (!probeConfigured(name)) {
        out[name] = null;
        return;
      }
      const r = await run(name);
      out[name] = r;
      await recordProbe(name, r);
    }),
  );
  return out;
}

// IT dashboard — what expires, and what is (not) configured.
//
//   certificate  TLS certificate the public site serves (valid_to)
//   domain       registry expiry date via RDAP (rdap.org bootstrap)
//   config       which third-party integrations have their keys set
//
// Certificate + domain are network lookups, cached 6 h in Redis so a page
// load never waits on them twice. Values are never secrets: only "set" /
// "missing", dates and hostnames leave this module.

import tls from "node:tls";
import { redis } from "@/lib/redis";

const CACHE_KEY = "it:expiry:v1";
const CACHE_SEC = 6 * 3600;

export interface ExpiryInfo {
  host: string | null;
  certificate: { validTo: string | null; issuer: string | null; error: string | null };
  domain: { name: string | null; expiresOn: string | null; registrar: string | null; error: string | null };
  checkedAt: string;
}

export interface ConfigItem {
  key: string;
  /** Group shown on the dashboard. */
  group: "ai" | "messaging" | "email" | "push" | "payments" | "monitoring" | "platform";
  configured: boolean;
  /** Optional = the app works without it (feature off). */
  optional: boolean;
}

function publicHost(): string | null {
  const u = process.env.NEXT_PUBLIC_APP_URL;
  if (!u) return null;
  try {
    return new URL(u).hostname;
  } catch {
    return null;
  }
}

/** Registrable domain: last two labels (thestoro.com from www.thestoro.com). */
function apexOf(host: string): string {
  const parts = host.split(".");
  return parts.length <= 2 ? host : parts.slice(-2).join(".");
}

function certExpiry(host: string): Promise<{ validTo: string | null; issuer: string | null; error: string | null }> {
  return new Promise((resolve) => {
    const sock = tls.connect({ host, port: 443, servername: host, timeout: 8000 }, () => {
      const c = sock.getPeerCertificate();
      sock.end();
      const issuer = (c?.issuer as { O?: string; CN?: string } | undefined) ?? undefined;
      resolve({
        validTo: c?.valid_to ? new Date(c.valid_to).toISOString() : null,
        issuer: issuer?.O ?? issuer?.CN ?? null,
        error: null,
      });
    });
    sock.on("timeout", () => {
      sock.destroy();
      resolve({ validTo: null, issuer: null, error: "timeout" });
    });
    sock.on("error", (e) => resolve({ validTo: null, issuer: null, error: e.message.slice(0, 120) }));
  });
}

async function domainExpiry(name: string): Promise<{ expiresOn: string | null; registrar: string | null; error: string | null }> {
  try {
    const res = await fetch(`https://rdap.org/domain/${encodeURIComponent(name)}`, {
      headers: { accept: "application/rdap+json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!res.ok) return { expiresOn: null, registrar: null, error: `HTTP ${res.status}` };
    const j = (await res.json()) as {
      events?: { eventAction?: string; eventDate?: string }[];
      entities?: { roles?: string[]; vcardArray?: [string, [string, unknown, string, string][]] }[];
    };
    const exp = j.events?.find((e) => e.eventAction === "expiration")?.eventDate ?? null;
    const reg = j.entities?.find((e) => e.roles?.includes("registrar"));
    const fn = reg?.vcardArray?.[1]?.find((v) => v[0] === "fn")?.[3] ?? null;
    return { expiresOn: exp, registrar: typeof fn === "string" ? fn : null, error: null };
  } catch (e) {
    return { expiresOn: null, registrar: null, error: e instanceof Error ? e.message.slice(0, 120) : "error" };
  }
}

export async function getExpiryInfo(force = false): Promise<ExpiryInfo> {
  if (!force && redis) {
    try {
      const hit = await redis.get(CACHE_KEY);
      if (hit) return JSON.parse(hit) as ExpiryInfo;
    } catch {
      /* fall through */
    }
  }
  const host = publicHost();
  const apex = host ? apexOf(host) : null;
  const [certificate, domain] = await Promise.all([
    host ? certExpiry(host) : Promise.resolve({ validTo: null, issuer: null, error: "NEXT_PUBLIC_APP_URL not set" }),
    apex ? domainExpiry(apex) : Promise.resolve({ expiresOn: null, registrar: null, error: "NEXT_PUBLIC_APP_URL not set" }),
  ]);
  const info: ExpiryInfo = {
    host,
    certificate,
    domain: { name: apex, ...domain },
    checkedAt: new Date().toISOString(),
  };
  if (redis) {
    try {
      await redis.set(CACHE_KEY, JSON.stringify(info), "EX", CACHE_SEC);
    } catch {
      /* ignore */
    }
  }
  return info;
}

const has = (k: string) => !!process.env[k] && process.env[k] !== "";

/** Integration checklist — booleans only, never values. */
export function getConfigStatus(): ConfigItem[] {
  return [
    { key: "GEMINI_API_KEY", group: "ai", configured: has("GEMINI_API_KEY"), optional: false },
    { key: "GROQ_API_KEY", group: "ai", configured: has("GROQ_API_KEY"), optional: true },
    { key: "META_APP_ID", group: "messaging", configured: has("META_APP_ID") && has("META_APP_SECRET"), optional: true },
    { key: "WHATSAPP_WEBHOOK_VERIFY_TOKEN", group: "messaging", configured: has("WHATSAPP_WEBHOOK_VERIFY_TOKEN"), optional: true },
    { key: "SMTP_HOST", group: "email", configured: has("SMTP_HOST") && has("SMTP_USER"), optional: false },
    { key: "EXPO_ACCESS_TOKEN", group: "push", configured: has("EXPO_ACCESS_TOKEN"), optional: true },
    { key: "EASYKASH_API_KEY", group: "payments", configured: has("EASYKASH_API_KEY"), optional: true },
    { key: "PAYMOB_API_KEY", group: "payments", configured: has("PAYMOB_API_KEY"), optional: true },
    { key: "SENTRY_DSN", group: "monitoring", configured: has("SENTRY_DSN") || has("NEXT_PUBLIC_SENTRY_DSN"), optional: true },
    { key: "CRON_SECRET", group: "platform", configured: has("CRON_SECRET"), optional: false },
    { key: "REDIS_URL", group: "platform", configured: has("REDIS_URL"), optional: false },
  ];
}

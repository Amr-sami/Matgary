// Google Play install statistics for the IT dashboard.
//
// Play Console writes daily install CSVs to a Cloud Storage bucket owned by
// the developer account: gs://pubsite_prod_…/stats/installs/
//   installs_<package>_<YYYYMM>_overview.csv   (UTF-16LE)
// A service account invited in Play Console with "View app information and
// download bulk reports (read only)" can read it. Credentials come from
// PLAY_REPORTS_SA_JSON_B64 (base64 of the key JSON); the bucket from
// PLAY_REPORTS_BUCKET, or it is discovered from PLAY_DEVELOPER_ID.
//
// Google only starts writing these files a few days after an app's first
// release, so "no report yet" is a normal state, not an error.
// Results are cached 6 h in Redis — the CSVs change once a day.

import crypto from "node:crypto";
import { redis } from "@/lib/redis";

const CACHE_KEY = "it:play:v1";
const CACHE_SEC = 6 * 3600;
const PACKAGE = process.env.PLAY_PACKAGE_NAME || "com.thestoro.app";

export interface PlayStats {
  configured: boolean;
  /** null when configured but Google has not published a report yet. */
  latestDay: string | null;
  totalUserInstalls: number | null;
  activeDeviceInstalls: number | null;
  /** Last 30 days, oldest first. */
  daily: { day: string; installs: number; uninstalls: number }[];
  error: string | null;
  checkedAt: string;
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

function serviceAccount(): ServiceAccount | null {
  const b64 = process.env.PLAY_REPORTS_SA_JSON_B64;
  if (!b64) return null;
  try {
    const j = JSON.parse(Buffer.from(b64, "base64").toString("utf8")) as ServiceAccount;
    return j.client_email && j.private_key ? j : null;
  } catch {
    return null;
  }
}

const b64url = (b: Buffer | string) =>
  Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

/** OAuth2 JWT-bearer grant → access token with read-only storage scope. */
async function accessToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/devstorage.read_only",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const sig = crypto.createSign("RSA-SHA256").update(`${header}.${claims}`).sign(sa.private_key);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${b64url(sig)}`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`token HTTP ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

function bucketCandidates(): string[] {
  if (process.env.PLAY_REPORTS_BUCKET) return [process.env.PLAY_REPORTS_BUCKET.replace(/^gs:\/\//, "").split("/")[0]!];
  const dev = process.env.PLAY_DEVELOPER_ID;
  return dev ? [`pubsite_prod_rev_${dev}`, `pubsite_prod_${dev}`] : [];
}

async function listObjects(token: string, bucket: string, prefix: string): Promise<string[] | null> {
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o?prefix=${encodeURIComponent(prefix)}&fields=items(name)`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) throw new Error(`list HTTP ${res.status}`);
  const j = (await res.json()) as { items?: { name: string }[] };
  return (j.items ?? []).map((i) => i.name);
}

async function download(token: string, bucket: string, name: string): Promise<string> {
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(name)}?alt=media`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`download HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  // Play writes UTF-16LE with a BOM; fall back to UTF-8.
  return buf[0] === 0xff && buf[1] === 0xfe ? buf.subarray(2).toString("utf16le") : buf.toString("utf8");
}

interface Row {
  day: string;
  dailyUserInstalls: number;
  dailyUserUninstalls: number;
  totalUserInstalls: number | null;
  activeDeviceInstalls: number | null;
}

/** Parses an installs overview CSV by header name (column order varies). */
export function parseInstallsCsv(csv: string): Row[] {
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const head = lines[0]!.split(",").map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const iDate = col("date");
  const iInst = col("daily user installs", "install events");
  const iUninst = col("daily user uninstalls", "uninstall events");
  const iTotal = col("total user installs");
  const iActive = col("active device installs");
  const num = (v: string | undefined) => (v === undefined || v.trim() === "" ? null : Number(v.trim()));
  return lines.slice(1).map((l) => {
    const c = l.split(",");
    return {
      day: (c[iDate] ?? "").trim(),
      dailyUserInstalls: num(c[iInst]) ?? 0,
      dailyUserUninstalls: num(c[iUninst]) ?? 0,
      totalUserInstalls: iTotal >= 0 ? num(c[iTotal]) : null,
      activeDeviceInstalls: iActive >= 0 ? num(c[iActive]) : null,
    };
  });
}

function empty(configured: boolean, error: string | null): PlayStats {
  return {
    configured,
    latestDay: null,
    totalUserInstalls: null,
    activeDeviceInstalls: null,
    daily: [],
    error,
    checkedAt: new Date().toISOString(),
  };
}

export async function getPlayStats(force = false): Promise<PlayStats> {
  const sa = serviceAccount();
  if (!sa) return empty(false, null);
  if (!force && redis) {
    try {
      const hit = await redis.get(CACHE_KEY);
      if (hit) return JSON.parse(hit) as PlayStats;
    } catch {
      /* fall through */
    }
  }
  let out: PlayStats;
  try {
    const token = await accessToken(sa);
    const prefix = `stats/installs/installs_${PACKAGE}_`;
    let bucket: string | null = null;
    let names: string[] = [];
    for (const b of bucketCandidates()) {
      const r = await listObjects(token, b, prefix);
      if (r !== null) {
        bucket = b;
        names = r;
        break;
      }
    }
    const overviews = names.filter((n) => n.endsWith("_overview.csv")).sort().slice(-2); // this + last month
    if (!bucket || overviews.length === 0) {
      out = empty(true, bucket ? null : "bucket_not_found");
    } else {
      const rows: Row[] = [];
      for (const n of overviews) rows.push(...parseInstallsCsv(await download(token, bucket, n)));
      rows.sort((a, b) => a.day.localeCompare(b.day));
      const last = rows[rows.length - 1] ?? null;
      out = {
        configured: true,
        latestDay: last?.day ?? null,
        totalUserInstalls: last?.totalUserInstalls ?? null,
        activeDeviceInstalls: last?.activeDeviceInstalls ?? null,
        daily: rows.slice(-30).map((r) => ({ day: r.day, installs: r.dailyUserInstalls, uninstalls: r.dailyUserUninstalls })),
        error: null,
        checkedAt: new Date().toISOString(),
      };
    }
  } catch (e) {
    out = empty(true, e instanceof Error ? e.message.slice(0, 120) : "error");
  }
  if (redis) {
    try {
      // Errors are cached briefly so a broken key does not hammer Google.
      await redis.set(CACHE_KEY, JSON.stringify(out), "EX", out.error ? 600 : CACHE_SEC);
    } catch {
      /* ignore */
    }
  }
  return out;
}

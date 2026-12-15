import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api/auth-helpers";
import { validationErrorResponse } from "@/lib/api/validation";
import { fieldErrorResponse } from "@/lib/api/validation-response";

const SHORTLINK_HOSTS = ["maps.app.goo.gl", "goo.gl"];

// Hosts the resolver may FETCH while following a short link's redirects.
// Anything else (an internal address, another site) is never requested: the
// redirect target is handed back as the resolved URL for the client parser
// instead (sibling of audit SEC-03 — no server-side fetch to arbitrary hosts).
const FOLLOW_HOST = /^(?:goo\.gl|maps\.app\.goo\.gl|(?:[a-z0-9-]+\.)*google\.com)$/;
const MAX_HOPS = 5;

async function followShortLink(start: string, headers: Record<string, string>, signal: AbortSignal) {
  let current = start;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const u = new URL(current);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.port || u.username || u.password || !FOLLOW_HOST.test(u.hostname)) {
      return { url: current, res: null as Response | null };
    }
    const res = await fetch(current, { redirect: "manual", headers, signal });
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!loc) return { url: current, res };
    current = new URL(loc, current).toString();
  }
  return { url: current, res: null as Response | null };
}

const bodySchema = z.object({
  url: z.string().url().max(500),
});

/**
 * Resolve a Google Maps short link (maps.app.goo.gl/xxxx) into the long URL
 * that contains the actual coordinates. The client then parses lat/lng out
 * of the resolved URL.
 *
 * We don't return parsed coords here — the same client-side parser handles
 * both the short-link-resolved URL and any long URL the user pastes directly.
 */
export async function POST(req: NextRequest) {
  const r = await requirePermission("manage_team");
  if (!r.ok) return r.response;

  const body = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }

  const url = parsed.data.url;
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    return fieldErrorResponse([{ path: "url", code: "INVALID_FORMAT" }], req);
  }
  if (!SHORTLINK_HOSTS.includes(host)) {
    // Not a short link — caller should parse it directly.
    return NextResponse.json({ resolvedUrl: url });
  }

  try {
    const followed = await followShortLink(
      url,
      {
        // Some Google CDN edges 403 a default-UA fetch; pretend to be a browser.
        "User-Agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9,ar;q=0.8",
      },
      // 5-second timeout via AbortSignal (Node 18+).
      AbortSignal.timeout(5000),
    );
    const res = followed.res;

    let resolvedUrl = followed.url;

    // Some short links redirect into a `consent.google.com` interstitial whose
    // continue= param holds the real URL. Unwrap it once.
    try {
      const parsed = new URL(resolvedUrl);
      const cont = parsed.searchParams.get("continue");
      if (cont && /google\.com\/maps/.test(cont)) {
        resolvedUrl = cont;
      }
    } catch {
      // ignore — we'll just return whatever we have
    }

    // Last-ditch: if response.url didn't change but the body has the long URL
    // (some servers return an HTML page that does a meta-refresh / JS redirect),
    // try to extract it from the body.
    if (resolvedUrl === url && res) {
      try {
        const text = await res.text();
        const m = text.match(/https?:\/\/(?:www\.)?google\.com\/maps[^"'\s<>]+/);
        if (m) resolvedUrl = m[0];
      } catch {
        // ignore
      }
    }

    // A shared PLACE (not a dropped pin) resolves to ?q=<name, address>&ftid=…
    // with no coordinates (field report 2026-12-15). Google's embed view of
    // that same URL carries the place's exact lat/lng; return it as a
    // "?q=lat,lng" URL the client parser already reads.
    const coords = await placeCoords(resolvedUrl);
    if (coords) {
      resolvedUrl = `https://maps.google.com/?q=${coords.lat},${coords.lng}`;
    }

    return NextResponse.json({ resolvedUrl });
  } catch {
    return NextResponse.json(
      { error: "تعذر الوصول للرابط — جرّب لصق الإحداثيات مباشرة" },
      { status: 502 },
    );
  }
}

const HAS_COORDS = /-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}|@-?\d|!3d-?\d/;

/** Exact coordinates of a coordinate-less Google Maps place URL, or null. */
async function placeCoords(resolved: string): Promise<{ lat: number; lng: number } | null> {
  let u: URL;
  try {
    u = new URL(resolved);
  } catch {
    return null;
  }
  if (!/^(?:maps\.google\.com|(?:www\.)?google\.com)$/.test(u.hostname)) return null;
  if (HAS_COORDS.test(decodeURIComponent(resolved))) return null;
  const ftid = u.searchParams.get("ftid");
  if (!u.searchParams.get("q") && !ftid) return null;
  const embed = new URL("https://maps.google.com/maps");
  for (const k of ["q", "ftid"]) {
    const v = u.searchParams.get(k);
    if (v) embed.searchParams.set(k, v);
  }
  embed.searchParams.set("output", "embed");
  try {
    const res = await fetch(embed, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36",
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    // The place record: ["<ftid>","<name, address>",[lat,lng], …]. Prefer the
    // one for this ftid; otherwise the first place record on the page.
    const esc = ftid?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = esc
      ? new RegExp(`"${esc}","[^"]*",\\[(-?\\d+\\.\\d+),(-?\\d+\\.\\d+)\\]`)
      : /"0x[0-9a-f]+:0x[0-9a-f]+","[^"]*",\[(-?\d+\.\d+),(-?\d+\.\d+)\]/;
    const m = html.match(re);
    if (!m) return null;
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat, lng };
  } catch {
    return null;
  }
}

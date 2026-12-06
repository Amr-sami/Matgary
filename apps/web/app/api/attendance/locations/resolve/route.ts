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

    return NextResponse.json({ resolvedUrl });
  } catch {
    return NextResponse.json(
      { error: "تعذر الوصول للرابط — جرّب لصق الإحداثيات مباشرة" },
      { status: 502 },
    );
  }
}

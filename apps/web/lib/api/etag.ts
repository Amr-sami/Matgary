import "server-only";

import { createHash } from "node:crypto";

// Conditional JSON responses for large, frequently re-fetched lists (audit
// 2026-12 follow-up: the full product list is ~4 MB for a 10k-product store
// and the web app re-fetches it on every focus/stale cycle).
//
// The ETag is a SHA-256 of the exact bytes we would send, so a 304 is only
// ever returned when the client already holds byte-identical data — there is
// no "approximately fresh" case. The server still builds the list; this saves
// the transfer and the client-side parse, not the query.
//
// Cache-Control stays `no-store`: nothing is written to the browser's HTTP
// cache (product lists carry cost prices). The client keeps the previous body
// in memory and sends `If-None-Match` itself.

export function jsonWithEtag(
  req: Request,
  body: unknown,
  init?: { headers?: Record<string, string> },
): Response {
  const text = JSON.stringify(body);
  const etag = `"${createHash("sha256").update(text).digest("base64url")}"`;
  const headers: Record<string, string> = {
    ...(init?.headers ?? {}),
    "cache-control": "private, no-store",
    etag,
  };
  const inm = req.headers.get("if-none-match");
  if (inm && inm.split(",").some((t) => t.trim() === etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(text, {
    status: 200,
    headers: { ...headers, "content-type": "application/json" },
  });
}

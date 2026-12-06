// Pure allow-list validator for the tenant-supplied Green API base URL
// (SEC-03). Kept free of server-only imports so the settings repo and tests
// can use it directly; the transport lives in ./green-api.ts.

export const GREEN_API_DEFAULT_BASE = "https://api.green-api.com";

const GREEN_API_HOST =
  /^(?:api\.green-?api\.com|[0-9]{4}\.api\.green-?api\.com)$/;

export type GreenApiUrlError = "INVALID_GREEN_API_URL";

/**
 * Validate a tenant-supplied Green API base URL. Returns the canonical
 * origin (`https://<host>`) on success. An empty / blank value is valid and
 * means "use the default shared host".
 */
export function validateGreenApiBaseUrl(
  input: string | null | undefined,
): { ok: true; base: string } | { ok: false; code: GreenApiUrlError } {
  const raw = (input ?? "").trim();
  if (!raw) return { ok: true, base: GREEN_API_DEFAULT_BASE };
  const bad = { ok: false as const, code: "INVALID_GREEN_API_URL" as const };
  if (raw.length > 200) return bad;
  // Control characters / whitespace / backslashes inside the URL are never
  // part of a legitimate console URL and only serve parser-confusion tricks.
  if (/[\s\\\u0000-\u001f\u007f]/.test(raw)) return bad;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return bad;
  }
  if (u.protocol !== "https:") return bad;
  if (u.username || u.password) return bad;
  if (u.port !== "" && u.port !== "443") return bad;
  if (u.pathname !== "/" && u.pathname !== "") return bad;
  if (u.search || u.hash || raw.includes("?") || raw.includes("#")) return bad;
  const host = u.hostname.toLowerCase();
  if (!GREEN_API_HOST.test(host)) return bad;
  return { ok: true, base: `https://${host}` };
}


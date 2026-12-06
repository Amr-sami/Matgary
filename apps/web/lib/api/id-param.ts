// Route ids are uuids; a malformed one would make Postgres refuse the cast
// and the route answer 500. Callers answer it like an unknown id (404).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidParam(value: string | undefined | null): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

// /sales must not re-navigate itself on mount: offline, router.replace()
// fails its RSC fetch, Next falls back to a full navigation, the service
// worker serves the cached POS shell again → endless reload loop.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = readFileSync(path.resolve(__dirname, "../../app/sales/page.tsx"), "utf8");

describe("/sales URL sync is shallow (offline reload loop)", () => {
  it("never calls router.replace / router.push for the URL-state effect", () => {
    expect(src).not.toMatch(/router\.(replace|push)\(\s*qs/);
    expect(src).not.toMatch(/router\.(replace|push)\(`\/sales/);
  });
  it("writes the URL with history.replaceState only when it differs", () => {
    expect(src).toMatch(/window\.history\.replaceState\(/);
    expect(src).toMatch(/window\.location\.pathname\}\$\{window\.location\.search\}`\s*!==\s*next/);
  });
});

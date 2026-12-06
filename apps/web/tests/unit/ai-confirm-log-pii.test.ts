// The /api/ai/confirm executed-log and the AI write failure logs must not
// carry tenant data (customer names / phones / before-after values / SQL
// params). Source-level guard: these lines go to stdout, not through the
// redacting logger's per-field rules.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");

describe("AI confirm / write logs carry no tenant data", () => {
  it("confirm logs only the action and a reason CODE, never result.debug", () => {
    const src = read("app/api/ai/confirm/route.ts");
    expect(src).not.toMatch(/debug:\s*result\.debug/);
    expect(src).toMatch(/\^\[A-Z_\]\{2,40\}\$/);
    expect(src).not.toMatch(/reason:\s*e instanceof Error \? e\.message/);
  });
  it("write failure logs use redactErrorForLog, not the raw message", () => {
    const src = read("lib/ai/write/execute.ts");
    expect(src).toContain("error: redactErrorForLog(e)");
    expect(src).not.toMatch(/console\.error\([^)]*\{[^}]*\n\s*reason,\n/);
  });
});

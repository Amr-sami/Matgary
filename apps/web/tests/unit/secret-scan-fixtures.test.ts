/**
 * M-6 / L-D2 — the fallback secret scanner no longer skips seed scripts or
 * fixture files wholesale. Runs scripts/secret-scan.mjs (tree mode) in a
 * throwaway git repo. Every credential-looking value below is generated at
 * run time; nothing real-looking is committed in this file.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const SCANNER = fileURLToPath(new URL("../../../../scripts/secret-scan.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "secret-scan-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A credential-shaped value: high entropy, no synthetic marker. */
const realLooking = () => randomBytes(18).toString("base64url").replace(/[-_]/g, "Q") + "9z";

function scan(files: Record<string, string>): { code: number; out: string } {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), body);
  }
  execFileSync("git", ["add", "-A"], { cwd: dir });
  const r = spawnSync(process.execPath, [SCANNER], { cwd: dir, encoding: "utf8" });
  return { code: r.status ?? -1, out: r.stdout };
}

describe("secret-scan.mjs — seeds and fixtures", () => {
  it("a seed script with a real-looking password is reported", () => {
    const v = realLooking();
    const r = scan({ "apps/web/scripts/seed-demo.ts": `const TEMPLATE_PASSWORD = "${v}";\n` });
    expect(r.code).toBe(1);
    expect(r.out).toContain("apps/web/scripts/seed-demo.ts\tgeneric-secret-assignment");
    expect(r.out).not.toContain(v); // values are never printed
  });

  it("a test file with a real-looking password is reported; self-describing synthetic values are not", () => {
    const v = realLooking();
    const bad = scan({ "apps/web/tests/unit/x.test.ts": `const password = "${v}";\n` });
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("x.test.ts\tgeneric-secret-assignment");

    const ok = scan({
      "apps/web/tests/unit/y.test.ts": [
        `const password = "Fixture-Pass-${randomBytes(4).toString("hex")}";`,
        `const secret = "cron-test-secret-${randomBytes(6).toString("hex")}";`,
        `const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";`,
      ].join("\n"),
    });
    expect(ok.code).toBe(0);
  });

  it("a value merely starting with test/matgary outside fixtures is reported", () => {
    const value = ["mat", "gary", realLooking()].join("");
    const r = scan({ "apps/web/lib/x.ts": `const apiKey = "${value}";\n` });
    expect(r.code).toBe(1);
  });
});

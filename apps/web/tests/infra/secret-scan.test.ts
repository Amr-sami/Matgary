/**
 * L-D2 — scripts/secret-scan.mjs placeholder rule is exact: a real-looking
 * value that merely starts with "matgary" / "test" / "example" is reported;
 * the documented dummy values are not. Runs the scanner in --staged mode
 * against a throwaway git repo; synthetic values only (built at runtime so
 * this file itself never matches).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SCANNER = path.resolve(__dirname, "../../../../scripts/secret-scan.mjs");

function scanStaged(content: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "scan-test-"));
  const git = (...a: string[]) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(dir, "deploy.env"), content);
  git("add", "deploy.env");
  const r = spawnSync(process.execPath, [SCANNER, "--staged"], { cwd: dir, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const key = ["DB", "PASSWORD"].join("_");

describe("L-D2 secret-scan placeholders are exact", () => {
  it.each(["matgary", "test", "example"])("a high-entropy value starting with %s is reported", (prefix) => {
    const value = `${prefix}Q7v!x9Lr2Kp4Zt8Wm3Hs`;
    const r = scanStaged(`${key}=${value}\n`);
    expect(r.status).toBe(1);
    expect(r.out).toContain("dotenv-secret");
    expect(r.out).not.toContain(value);
  });

  it("documented dummy values pass", () => {
    const r = scanStaged(`${key}=changeme\n${key}=your_password_here\n`);
    expect(r.status).toBe(0);
  });
});

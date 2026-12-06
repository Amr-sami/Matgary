/**
 * L-B4 — infra/backup.sh must never keep a truncated dump. A stub pg_dump
 * (no database involved) emits SQL, then either finishes, dies mid-stream,
 * or exits 0 without pg_dump's end-of-dump marker.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = path.resolve(__dirname, "../../../../infra/backup.sh");

function run(mode: "ok" | "fail" | "nomark", extraEnv: Record<string, string> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "bk-test-"));
  const bin = path.join(dir, "bin");
  execFileSync("mkdir", ["-p", bin]);
  writeFileSync(
    path.join(bin, "pg_dump"),
    `#!/bin/sh
i=0; while [ $i -lt 300 ]; do echo "INSERT INTO t VALUES ($i, 'synthetic-row-$i-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');"; i=$((i+1)); done
[ "${mode}" = fail ] && { echo "pg_dump: error: connection lost" >&2; exit 1; }
[ "${mode}" = nomark ] || echo "-- PostgreSQL database dump complete"
exit 0
`,
  );
  chmodSync(path.join(bin, "pg_dump"), 0o755);
  const out = path.join(dir, "out");
  const r = spawnSync("sh", [SCRIPT], {
    env: { PATH: `${bin}:${process.env.PATH}`, BACKUP_DIR: out, TMPDIR: dir, ...extraEnv } as unknown as NodeJS.ProcessEnv,
    encoding: "utf8",
  });
  const files = (() => {
    try {
      return readdirSync(out);
    } catch {
      return [];
    }
  })();
  return { status: r.status, log: `${r.stdout}${r.stderr}`, files };
}

describe("L-B4 backup.sh", () => {
  it("keeps a complete dump", () => {
    const r = run("ok");
    expect(r.status).toBe(0);
    expect(r.files.filter((f) => f.endsWith(".sql.gz"))).toHaveLength(1);
    expect(r.files.some((f) => f.endsWith(".partial"))).toBe(false);
  });

  it("fails loudly and keeps nothing when pg_dump dies mid-stream", () => {
    const r = run("fail");
    expect(r.status).not.toBe(0);
    expect(r.log).toContain("FAIL: dump exited with status 1");
    expect(r.files).toEqual([]);
  });

  it("rejects a dump without the end-of-dump marker", () => {
    const r = run("nomark");
    expect(r.status).not.toBe(0);
    expect(r.log).toContain("end-of-dump marker missing");
    expect(r.files).toEqual([]);
  });

  it("BACKUP_REQUIRE_ENCRYPTION=1 without a recipient refuses to write plaintext", () => {
    const r = run("ok", { BACKUP_REQUIRE_ENCRYPTION: "1" });
    expect(r.status).not.toBe(0);
    expect(r.files).toEqual([]);
  });
});

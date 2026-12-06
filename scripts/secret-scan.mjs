#!/usr/bin/env node
// Dependency-free secret scanner (audit SEC-04). A fallback for machines
// without gitleaks; CI runs gitleaks with .gitleaks.toml. The two share the
// same intent: catch credentials before they land in git.
//
// Usage (from the repo root):
//   node scripts/secret-scan.mjs              # tracked files at HEAD (working tree)
//   node scripts/secret-scan.mjs --staged     # staged changes (pre-commit)
//   node scripts/secret-scan.mjs --history    # every added line in all commits
//
// Output is file / commit / rule / line only. The matched VALUE IS NEVER
// PRINTED — not even partially — so the output is safe to paste in tickets.
// Exit code 1 when anything is found.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";

const RULES = [
  { id: "private-key", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY-----/ },
  { id: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: "github-token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/ },
  { id: "slack-token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: "stripe-live-key", re: /\b[rs]k_live_[0-9A-Za-z]{20,}\b/ },
  { id: "groq-api-key", re: /\bgsk_[A-Za-z0-9]{40,}\b/ },
  { id: "openai-api-key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/ },
  { id: "anthropic-api-key", re: /\bsk-ant-[A-Za-z0-9_-]{32,}\b/ },
  { id: "meta-access-token", re: /\bEAA[A-Za-z0-9]{80,}\b/ },
  { id: "sendgrid-key", re: /\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/ },
  { id: "jwt", re: /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\b/ },
  // Green API instance token: 50 hex chars next to a token-ish key.
  { id: "green-api-token", re: /(?:apiTokenInstance|greenApiToken|token)["'\s]*[:=]\s*["'`][0-9a-f]{50}["'`]/i },
  {
    id: "url-credentials",
    re: /\b(?:postgres(?:ql)?|mysql|redis|rediss|mongodb(?:\+srv)?|amqp|smtps?):\/\/[^:/\s"'@]+:([^@\s"'/]{6,})@/i,
    value: (m) => m[1],
  },
  {
    id: "dotenv-secret",
    re: /^\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASS|API_KEY|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*["']?([^"'\s#]{16,})/,
    value: (m) => m[1],
    entropy: 3.5,
  },
  {
    id: "generic-secret-assignment",
    re: /\b[A-Za-z0-9_]*(?:secret|passw(?:or)?d|api[_-]?key|access[_-]?key|auth[_-]?token|private[_-]?key)[A-Za-z0-9_]*["']?\s*[:=]\s*["'`]([^"'`\s]{16,})["'`]/i,
    value: (m) => m[1],
    entropy: 3.5,
  },
];

// Values that are obviously placeholders / local-dev defaults. EXACT forms
// only (L-D2): the old prefix rules (`test.*`, `matgary.*`, `example.*` …)
// let any real value that merely STARTED with those words through, e.g. a
// production password beginning with "matgary".
const PLACEHOLDER =
  /^(?:x+|\*+|\.+|<[^>]*>|\$\{[^}]*\}|change[_-]?me|your[_-][a-z0-9_-]*(?:here|key|secret|token|password|value)|example|placeholder|dummy|test|testing|fake|sample|redacted|\[redacted\]|matgary|matgary_app|matgary_admin|postgres|password|secret|process\.env\.[A-Z0-9_]+)$/i;

// Paths never scanned (lockfiles, binaries, the scanner itself, fixtures).
const SKIP_PATH = [
  /(^|\/)node_modules\//,
  /(^|\/)package-lock\.json$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)yarn\.lock$/,
  /\.(?:png|jpe?g|gif|webp|ico|pdf|ttf|otf|woff2?|mp3|mp4|wav|zip|gz|keystore|jks|apk|aab|ipa)$/i,
  /^scripts\/secret-scan\.mjs$/,
  /^\.gitleaks\.toml$/,
];

function entropy(s) {
  const f = new Map();
  for (const c of s) f.set(c, (f.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of f.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Returns [{ rule, value }] for each rule that fires on the line. */
function scanLine(line) {
  const hits = [];
  if (line.length > 4000) line = line.slice(0, 4000);
  if (/gitleaks:allow|secret-scan:allow/.test(line)) return hits;
  for (const r of RULES) {
    const m = r.re.exec(line);
    if (!m) continue;
    const v = r.value ? r.value(m) : m[0];
    if (!v) continue;
    if (r.value && PLACEHOLDER.test(v)) continue;
    if (r.entropy && entropy(v) < r.entropy) continue;
    if (r.id === "generic-secret-assignment" && /^[A-Za-z_][\w.]*\(|^process\.env|^import\.meta|^\/|^https?:\/\//.test(v)) continue;
    hits.push({ rule: r.id, value: v });
  }
  return hits;
}

// Test fixtures carry deliberate dummy passwords. They are NOT skipped
// wholesale any more (M-6 / L-D2): every rule runs on them, and for the
// generic rules a hit is dropped only when the VALUE is clearly synthetic —
// it names itself as a test value, or is a published test vector. Seed
// scripts are not fixtures: they run against production databases
// (scripts/seed-demo-template.ts did), so they get the full ruleset.
const FIXTURE_PATH = /(?:^|\/)(?:tests?|__tests__|e2e|fixtures?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const FIXTURE_LENIENT = new Set(["generic-secret-assignment", "url-credentials", "jwt", "dotenv-secret"]);
/** Self-describing synthetic values: the marker must be part of the value. */
const SYNTHETIC_VALUE = /(?:test|fixture|dummy|fake|example|sample|synthetic|placeholder|wrong|dev|pass|secret|not[-_]?real)/i;
/** Published test vectors (exact values only). */
const KNOWN_TEST_VECTORS = new Set([
  "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", // RFC 6238 appendix B seed, base32
]);

const skip = (p) => SKIP_PATH.some((re) => re.test(p));
function report(where, file, hit, line) {
  const { rule, value } = hit;
  if (FIXTURE_LENIENT.has(rule) && FIXTURE_PATH.test(file)) {
    if (KNOWN_TEST_VECTORS.has(value) || SYNTHETIC_VALUE.test(value)) return;
    if (rule === "url-credentials" && PLACEHOLDER.test(value)) return;
  }
  reportRaw(where, file, rule, line);
}
const findings = new Map();
function reportRaw(where, file, rule, line) {
  const key = `${where}|${file}|${rule}`;
  if (!findings.has(key)) findings.set(key, { where, file, rule, lines: [] });
  const f = findings.get(key);
  if (f.lines.length < 5) f.lines.push(line);
}

const mode = process.argv.includes("--history") ? "history" : process.argv.includes("--staged") ? "staged" : "tree";

async function scanDiffStream(args, whereOf) {
  const child = spawn("git", args, { stdio: ["ignore", "pipe", "inherit"] });
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  let commit = "staged";
  let file = null;
  let lineNo = 0;
  for await (const line of rl) {
    if (line.startsWith("commit:")) {
      commit = line.slice(7, 19);
      file = null;
      continue;
    }
    if (line.startsWith("+++ ")) {
      file = line.startsWith("+++ b/") ? line.slice(6) : null;
      continue;
    }
    if (line.startsWith("@@")) {
      const m = /\+(\d+)/.exec(line);
      lineNo = m ? Number(m[1]) - 1 : 0;
      continue;
    }
    if (!file || skip(file)) continue;
    if (line.startsWith("+")) {
      lineNo++;
      for (const hit of scanLine(line.slice(1))) report(whereOf(commit), file, hit, lineNo);
    } else if (!line.startsWith("-")) lineNo++;
  }
  await new Promise((r) => child.on("close", r));
}

if (mode === "tree") {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 << 20 })
    .split("\0")
    .filter(Boolean);
  for (const file of files) {
    if (skip(file)) continue;
    let text;
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > 2_000_000) continue;
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\u0000")) continue;
    text.split("\n").forEach((l, i) => {
      for (const hit of scanLine(l)) report("HEAD", file, hit, i + 1);
    });
  }
} else if (mode === "staged") {
  await scanDiffStream(["diff", "--cached", "--no-color", "-U0"], () => "staged");
} else {
  await scanDiffStream(
    ["log", "-p", "--all", "--no-color", "-U0", "--no-merges", "--format=commit:%H"],
    (c) => c,
  );
}

const rows = [...findings.values()].sort((a, b) => a.file.localeCompare(b.file));
for (const f of rows) console.log(`${f.where}\t${f.file}\t${f.rule}\tline ${f.lines.join(",")}`);
console.error(`[secret-scan] mode=${mode} findings=${rows.length} (values are never printed)`);
process.exit(rows.length ? 1 : 0);

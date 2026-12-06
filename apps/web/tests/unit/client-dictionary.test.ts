/**
 * Audit 2026-12, W1 — the browser now gets a reduced dictionary: public pages
 * only the namespaces their client code reads, logged-in pages everything but
 * the phone app's `mobile` copy. A page that reads a namespace it was not
 * given would crash on a missing translation, so these guards scan the source:
 *
 *  1. No web code reads `mobile.*` except `mobile.bold.signup`.
 *  2. Code in the public tree reads only PUBLIC_CLIENT_NAMESPACES (+ mobile).
 *
 * The public namespace list itself was derived from the production build's
 * client-reference manifests for every [lang] route plus everything those
 * components import; guard 2 keeps it honest as the code changes.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { PUBLIC_CLIENT_NAMESPACES, appClientDictionary, publicClientDictionary } = await import("@/lib/i18n/client-dictionary");
const ar = (await import("@matgary/i18n/ar")).default;
const en = (await import("@matgary/i18n/en")).default;

const ROOT = path.resolve(__dirname, "../..");
function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === ".next" ? [] : walk(p);
    return /\.(tsx?|jsx?)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}
const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("client dictionary guards", () => {
  it("web code reads no mobile.* key except mobile.bold.signup", () => {
    const offenders: string[] = [];
    for (const f of ["app", "components", "hooks", "lib"].flatMap((d) => walk(path.join(ROOT, d)))) {
      const src = strip(fs.readFileSync(f, "utf8"));
      for (const m of src.matchAll(/\bdict\.mobile\b(\.[\w.]+)?/g)) {
        if (!(m[1] ?? "").startsWith(".bold.signup")) offenders.push(`${path.relative(ROOT, f)}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the public tree reads only the namespaces it is given", () => {
    const allowed = new Set<string>([...PUBLIC_CLIENT_NAMESPACES, "mobile"]);
    // components/i18n: only the two files public pages load (the rest, e.g.
    // usePermissionCopy, belong to logged-in pages and get the app slice).
    const files = [
      ...["app/[lang]", "components/landing", "components/auth"].flatMap((d) => walk(path.join(ROOT, d))),
      path.join(ROOT, "components/i18n/DictionaryProvider.tsx"),
      path.join(ROOT, "components/i18n/LangSwitcher.tsx"),
    ];
    expect(files.length).toBeGreaterThan(20);
    const read: string[] = [];
    for (const f of files) {
      const src = strip(fs.readFileSync(f, "utf8"));
      for (const m of src.matchAll(/\bdict\.(\w+)/g)) read.push(`${path.relative(ROOT, f)}: ${m[1]}`);
      for (const m of src.matchAll(/\bconst\s*\{([^}]*)\}\s*=\s*(?:useDictionary\(\)|dict)\b/g)) {
        for (const name of m[1]!.split(",").map((s) => s.trim().split(/[:\s]/)[0]!).filter(Boolean)) {
          read.push(`${path.relative(ROOT, f)}: ${name}`);
        }
      }
    }
    // Server components legitimately read anything from getDictionary(); only
    // flag files that are client components or use the client hook.
    const clientRead = read.filter((r) => {
      const file = path.join(ROOT, r.split(": ")[0]!);
      const src = fs.readFileSync(file, "utf8");
      return /^["']use client["']/m.test(src) || src.includes("useDictionary(");
    });
    const outside = clientRead.filter((r) => !allowed.has(r.split(": ")[1]!));
    expect(outside).toEqual([]);
  });
});

describe("client dictionary slices", () => {
  it.each([["ar", ar], ["en", en]] as const)("%s public slice: exactly the public namespaces + mobile.bold.signup, memoized", (locale, dict) => {
    const pub = publicClientDictionary(locale, dict);
    expect(Object.keys(pub).sort()).toEqual([...PUBLIC_CLIENT_NAMESPACES, "mobile"].sort());
    for (const ns of PUBLIC_CLIENT_NAMESPACES) expect(pub[ns]).toBe(dict[ns]);
    expect(pub.mobile).toEqual({ bold: { signup: dict.mobile.bold.signup } });
    expect(publicClientDictionary(locale, dict)).toBe(pub); // same instance → serialized once
  });

  it.each([["ar", ar], ["en", en]] as const)("%s app slice: every namespace, mobile reduced to the sign-up copy", (locale, dict) => {
    const app = appClientDictionary(locale, dict);
    expect(Object.keys(app).sort()).toEqual(Object.keys(dict).sort());
    for (const k of Object.keys(dict) as (keyof typeof dict)[]) if (k !== "mobile") expect(app[k]).toBe(dict[k]);
    expect(JSON.stringify(app).length).toBeLessThan(JSON.stringify(dict).length);
  });
});

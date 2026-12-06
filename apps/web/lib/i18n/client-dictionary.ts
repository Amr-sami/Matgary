import "server-only";
import type { Locale } from "./config";
import type { Dictionary } from "./get-dictionary";

// What the BROWSER receives of the dictionary (audit 2026-12, W1).
//
// DictionaryProvider is a client component, so whatever dictionary it is
// given is serialized into every page's HTML. Passing the whole thing made
// ~423 KB of the 460 KB login page. Server components still get the full
// dictionary from getDictionary(); only the client copy is reduced.
//
//  - Public pages (/ar/…, /en/…): exactly the namespaces their client code
//    reads — derived from the build's client-reference manifests for every
//    [lang] route plus every module those components import (83 files),
//    and pinned by tests/unit/client-dictionary.test.ts.
//  - Logged-in pages: everything except the phone app's `mobile` copy, which
//    the web never reads outside the public sign-up page.
//
// Results are memoized per locale so the root layout and the [lang] layout
// hand React the SAME object, and the RSC payload carries it once.

export const PUBLIC_CLIENT_NAMESPACES = [
  "auth",
  "common",
  "nav",
  "hero",
  "stats",
  "how",
  "features",
  "showcase",
  "pricing",
  "faq",
  "cta",
  "footer",
  "marketing",
] as const satisfies readonly (keyof Dictionary)[];

/** The only part of `mobile` the web reads (sign-up step 3 shares it). */
function mobileSubset(dict: Dictionary): Dictionary["mobile"] {
  return { bold: { signup: dict.mobile.bold.signup } } as unknown as Dictionary["mobile"];
}

const publicCache = new Map<Locale, Dictionary>();
const appCache = new Map<Locale, Dictionary>();

export function publicClientDictionary(locale: Locale, dict: Dictionary): Dictionary {
  let out = publicCache.get(locale);
  if (!out) {
    const picked: Record<string, unknown> = { mobile: mobileSubset(dict) };
    for (const ns of PUBLIC_CLIENT_NAMESPACES) picked[ns] = dict[ns];
    // Typed as the full Dictionary for the existing useDictionary() callers;
    // the namespaces left out are never read on these pages (see header).
    out = picked as unknown as Dictionary;
    publicCache.set(locale, out);
  }
  return out;
}

export function appClientDictionary(locale: Locale, dict: Dictionary): Dictionary {
  let out = appCache.get(locale);
  if (!out) {
    out = { ...dict, mobile: mobileSubset(dict) };
    appCache.set(locale, out);
  }
  return out;
}

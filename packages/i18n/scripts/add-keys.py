#!/usr/bin/env python3
"""
Safely add/merge keys into packages/i18n/src/{ar,en}.json while other
processes may be doing the same (an exclusive file lock serialises writers).

Usage:
  python3 packages/i18n/scripts/add-keys.py path/to/strings.json

strings.json shape (both languages required, same key tree):
  {
    "ar": { "app": { "reportsPage": { "title": "...", ... } } },
    "en": { "app": { "reportsPage": { "title": "...", ... } } }
  }

Objects are deep-merged; existing leaf values are overwritten by the file's
values. Formatting is kept as the repo writes it (2-space indent, UTF-8).
"""
import collections
import fcntl
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCK = os.path.join(ROOT, "src", ".add-keys.lock")


def merge(dst, src):
    for k, v in src.items():
        if isinstance(v, dict) and isinstance(dst.get(k), dict):
            merge(dst[k], v)
        else:
            dst[k] = v


def leaves(d, prefix=""):
    out = set()
    for k, v in d.items():
        p = f"{prefix}.{k}" if prefix else k
        out |= leaves(v, p) if isinstance(v, dict) else {p}
    return out


def main():
    src = json.load(open(sys.argv[1]), object_pairs_hook=collections.OrderedDict)
    if set(src) != {"ar", "en"}:
        sys.exit("strings file must have exactly 'ar' and 'en' at the top")
    if leaves(src["ar"]) != leaves(src["en"]):
        diff = leaves(src["ar"]) ^ leaves(src["en"])
        sys.exit(f"ar/en key trees differ: {sorted(diff)[:10]}")
    with open(LOCK, "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for lang in ("ar", "en"):
            path = os.path.join(ROOT, "src", f"{lang}.json")
            data = json.load(open(path), object_pairs_hook=collections.OrderedDict)
            merge(data, src[lang])
            tmp = path + ".tmp"
            with open(tmp, "w") as f:
                f.write(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
            os.replace(tmp, path)
        fcntl.flock(lock, fcntl.LOCK_UN)
    print(f"merged {len(leaves(src['ar']))} keys into ar.json and en.json")


if __name__ == "__main__":
    main()

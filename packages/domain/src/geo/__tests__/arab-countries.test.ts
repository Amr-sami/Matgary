import { test } from "node:test";
import assert from "node:assert/strict";

import { ARAB_COUNTRIES, findCountry, matchesQuery } from "../arab-countries.ts";

test("22 Arab League countries, unique ISO codes", () => {
  assert.equal(ARAB_COUNTRIES.length, 22);
  assert.equal(new Set(ARAB_COUNTRIES.map((c) => c.code)).size, 22);
});

test("division ids are unique and non-empty within each country", () => {
  for (const c of ARAB_COUNTRIES) {
    assert.ok(c.divisions.length > 0, c.code);
    const ids = c.divisions.map((d) => d.id);
    assert.ok(ids.every((id) => /^[a-z0-9-]+$/.test(id)), c.code);
    assert.equal(new Set(ids).size, ids.length, c.code);
  }
});

test("known counts", () => {
  assert.equal(findCountry("EG")?.divisions.length, 27);
  assert.equal(findCountry("sa")?.divisions.length, 13);
  assert.equal(findCountry("AE")?.kind, "emirate");
  assert.equal(findCountry("US"), undefined);
});

test("search matches Arabic with folded letters, and English", () => {
  const alex = findCountry("EG")!.divisions.find((d) => d.id === "alexandria")!;
  assert.ok(matchesQuery(alex, "الاسكندرية"));
  assert.ok(matchesQuery(alex, "alex"));
  assert.ok(!matchesQuery(alex, "giza"));
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const privacy = readFileSync(new URL("../src/app/(public)/privacy/page.tsx", import.meta.url), "utf8");
const terms = readFileSync(new URL("../src/app/(public)/terms/page.tsx", import.meta.url), "utf8");

test("privacy and terms stay generic, honest, and free of em dashes", () => {
  for (const source of [privacy, terms]) {
    assert.doesNotMatch(source, /—/);
    assert.doesNotMatch(source, /Stalemate|Rad Dad/);
    assert.match(source, /BandDuder|BRAND_NAME/);
  }
  assert.match(privacy, /14 days/);
  assert.match(privacy, /ZIP of CSV files/);
  assert.match(terms, /does not auto-send or auto-post/);
  assert.match(terms, /does not move money/);
});

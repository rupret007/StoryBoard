import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseCsv } from "../src/app/(app)/venues/parse-csv.ts";

test("parses BOM, CRLF, quoted commas, escaped quotes and multiline fields", () => {
  const csv = '\uFEFFname,city,notes\r\n"Example Hall, Loft",Sample City,"Use ""Side Door""\r\nupstairs"\r\n';
  assert.deepEqual(parseCsv(csv), [
    ["name", "city", "notes"], ["Example Hall, Loft", "Sample City", 'Use "Side Door"\r\nupstairs']
  ]);
});

test("skips blank records and retains trailing empty cells at EOF", () => {
  assert.deepEqual(parseCsv('name,city,notes\n\nExample Hall,Sample City,\n,,\n"Example Loft",Model Town,'), [
    ["name", "city", "notes"], ["Example Hall", "Sample City", ""], ["Example Loft", "Model Town", ""]
  ]);
});

test("rejects malformed quoted fields with the record number", () => {
  assert.throws(() => parseCsv('name,city\n"Example Hall,Sample City'), /Unclosed.*record 2/);
  assert.throws(() => parseCsv('name,city\n"Example Hall"x,Sample City'), /Unexpected.*record 2/);
  assert.throws(() => parseCsv('name,city\nExample "Hall",Sample City'), /Unexpected.*record 2/);
});

test("the downloadable sample has a header and three aligned data records", () => {
  const [header, ...venues] = parseCsv(readFileSync(new URL("../public/sample-venues.csv", import.meta.url), "utf8"));
  assert.equal(venues.length, 3);
  assert.ok(venues.every((venue) => venue.length === header.length));
});

import assert from "node:assert/strict";
import test from "node:test";
import csvMod from "../dist/common/csv.js";
import csvImportMod from "../dist/common/csv-import.js";

const { csvCell, csvObjects, csvTable, parseCsv } = csvMod;
const { mappedCsvRows, songCsvColumns, venueCsvColumns } = csvImportMod;

test("parseCsv reads quoted commas, escaped quotes, and CRLF records", () => {
  assert.deepEqual(parseCsv('name,city\n"Example Hall, Annex",Sample City\n'), [
    ["name", "city"],
    ["Example Hall, Annex", "Sample City"]
  ]);
  assert.deepEqual(parseCsv('title,notes\r\n"Song ""A""",Hello\r\n'), [
    ["title", "notes"],
    ['Song "A"', "Hello"]
  ]);
  assert.throws(() => parseCsv('name,city\n"Example Hall,Sample City'), /Unclosed/);
});

test("csvObjects maps headers and csvTable quotes formula-like cells", () => {
  const parsed = csvObjects("name,city\nExample Hall,Sample City\n");
  assert.deepEqual(parsed.rows, [{ name: "Example Hall", city: "Sample City" }]);
  assert.match(csvTable(["note"], [["=1+1"]]), /"'=1\+1"/);
  assert.equal(csvCell(null), '""');
});

test("CSV column mapping accepts venue and song aliases and requires key columns", () => {
  assert.deepEqual(mappedCsvRows("Venue,Town\nExample Hall,Sample City\n", venueCsvColumns), [
    { name: "Example Hall", city: "Sample City" }
  ]);
  assert.deepEqual(mappedCsvRows("Song,BPM\nExample Song,120\n", songCsvColumns), [
    { title: "Example Song", bpm: 120 }
  ]);
  assert.throws(() => mappedCsvRows("city\nSample City\n", venueCsvColumns), /Missing required CSV columns: name/);
});

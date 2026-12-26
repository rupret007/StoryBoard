import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compareCounts, fenceTarget, newestDump, parseCopyCounts, parseSha256, sourceDatabase } from "../restore-drill.mjs";

test("fenceTarget only accepts a confirmed throwaway name that is not the source database", () => {
  assert.equal(fenceTarget("storyboard_restore_test_pilot", "storyboard_restore_test_pilot", "storyboard_demo"), "storyboard_restore_test_pilot");
  assert.throws(() => fenceTarget("storyboard_demo", "storyboard_demo", "storyboard_demo"), /throwaway/);
  assert.throws(() => fenceTarget("storyboard_restore_test_pilot", "storyboard_restore_test_other", "storyboard_demo"), /throwaway/);
  assert.throws(() => fenceTarget("storyboard_restore_test_pilot", undefined, "storyboard_demo"), /throwaway/);
  assert.throws(() => fenceTarget("storyboard_restore_test_pilot", "storyboard_restore_test_pilot", "storyboard_restore_test_pilot"), /came from/);
});

test("newestDump picks the newest dump that has a checksum sidecar", () => {
  const directory = mkdtempSync(join(tmpdir(), "restore-drill-"));
  const older = join(directory, "a.dump"), newer = join(directory, "b.dump"), orphan = join(directory, "c.dump");
  for (const path of [older, newer, orphan]) writeFileSync(path, "x");
  writeFileSync(`${older}.sha256`, "0".repeat(64) + "  a.dump\n");
  writeFileSync(`${newer}.sha256`, "1".repeat(64) + "  b.dump\n");
  utimesSync(older, new Date(1000), new Date(1000));
  utimesSync(newer, new Date(2000), new Date(2000));
  utimesSync(orphan, new Date(3000), new Date(3000));
  assert.equal(newestDump(directory), newer);
});

test("parseSha256 reads a sha256sum sidecar and refuses anything else", () => {
  assert.deepEqual(parseSha256(`${"a".repeat(64)}  dump.dump\n`), { sha256: "a".repeat(64), filename: "dump.dump" });
  assert.throws(() => parseSha256("not a checksum"), /SHA-256/);
});

test("sourceDatabase reads the archive header and refuses one without a source", () => {
  assert.equal(sourceDatabase("; Archive created at 2026-12-26\n;     dbname: storyboard_demo\n;     TOC Entries: 947\n"), "storyboard_demo");
  assert.throws(() => sourceDatabase("; Archive created at 2026-12-26\n"), /source database/);
});

test("parseCopyCounts counts COPY rows per table and compareCounts reports differences", () => {
  const sql = [
    "COPY public.\"Artist\" (id) FROM stdin;",
    "1",
    "2",
    "\\.",
    "COPY public.\"BandEvent\" (id) FROM stdin;",
    "\\.",
    "COPY public.\"SocialReplyDraft\" (id) FROM stdin;",
    "7",
    "\\."
  ].join("\n");
  const counts = parseCopyCounts(sql);
  assert.deepEqual([...counts], [["Artist", 2], ["BandEvent", 0], ["SocialReplyDraft", 1]]);
  assert.deepEqual(compareCounts(new Map([["Artist", 2], ["BandEvent", 0], ["SocialReplyDraft", 1]]), counts), []);
  assert.deepEqual(compareCounts(new Map([["Artist", 2], ["SocialReplyDraft", 1]]), counts), [{ table: "BandEvent", dumped: 0, restored: null }]);
  assert.deepEqual(compareCounts(new Map([["Artist", 3], ["BandEvent", 0], ["SocialReplyDraft", 1]]), counts), [{ table: "Artist", dumped: 2, restored: 3 }]);
});

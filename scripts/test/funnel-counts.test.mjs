import assert from "node:assert/strict";
import test from "node:test";
import { STEPS, assertCountsOnly, buildSql, formatRows, runCounts } from "../funnel-counts.mjs";

test("the report asks the database for counts and fixed labels only", () => {
  const sql = buildSql().join("\n");
  // Columns that hold a person's or a band's private content.
  const privateColumns = ["email", "name", "title", "subject", "body", "phone", "snippet", "actorLabel", "metadata", "notes", "city", "address", "Minor", "fromEmail", "fromName", "recipientName", "slug"];
  for (const column of privateColumns) {
    assert.equal(new RegExp(`"[^"]*${column}[^"]*"|\\b${column}\\b`, "i").test(sql), false, `SQL must not touch ${column}`);
  }
  assert.equal(buildSql()[0], "SET default_transaction_read_only = on");
  assert.equal(STEPS.length >= 15, true);
});

test("a row with anything but a fixed label and whole numbers is refused", () => {
  assert.deepEqual(assertCountsOnly(["step", "pitch_sent", "2", "16", "1"]), ["step", "pitch_sent", "2", "16", "1"]);
  assert.deepEqual(assertCountsOnly(["audit_day", "2026-12-21", "1", "1", "1"]), ["audit_day", "2026-12-21", "1", "1", "1"]);
  assert.throws(() => assertCountsOnly(["step", "pitch_sent", "Made Up Band", "16", "1"]), /not a whole number/);
  assert.throws(() => assertCountsOnly(["step", "someone@example.com", "1", "1", "1"]), /label/);
  assert.throws(() => assertCountsOnly(["step", "a venue name", "1", "1", "1"]), /label/);
  assert.throws(() => assertCountsOnly(["notes", "pitch_sent", "1", "1", "1"]), /unknown section/);
  assert.throws(() => assertCountsOnly(["step", "pitch_sent", "$1,200", "1", "1"]), /not a whole number/);
});

test("runCounts checks every line psql returns and prints nothing else", () => {
  const good = ["total\toperators\t0\t3\t3", "step\tpitch_sent\t2\t15\t1", "band\t1\t0\t3\t2\t1\t1\t104"].join("\n") + "\n";
  const rows = runCounts({ exec: () => ({ status: 0, stdout: good, stderr: "" }) });
  assert.equal(rows.length, 3);
  assert.equal(formatRows(rows).includes("Made Up Band"), false);

  const leaked = good.replace("band\t1\t0", "band\t1\tMade Up Band");
  assert.throws(() => runCounts({ exec: () => ({ status: 0, stdout: leaked, stderr: "" }) }), /not a whole number/);
  assert.throws(() => runCounts({ exec: () => ({ status: 1, stdout: "", stderr: "connection refused" }) }), /psql failed/);
});

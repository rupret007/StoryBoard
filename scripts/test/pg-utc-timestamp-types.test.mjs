import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { pgUtcTimestampTypes } from "../lib/pg-utc-timestamp-types.mjs";

test("OID 1114 parses as UTC under America/Chicago, and other OIDs use the default parser", () => {
  const previousTz = process.env.TZ;
  process.env.TZ = "America/Chicago";
  try {
    assert.equal(new Date("2026-12-24 12:00:00").toISOString(), "2026-12-24T18:00:00.000Z", "precondition: local parsing shifts the value");
    const types = pgUtcTimestampTypes();
    assert.equal(types.getTypeParser(1114, "text")("2026-12-24 12:00:00").toISOString(), "2026-12-24T12:00:00.000Z");
    assert.equal(types.getTypeParser(1114)("2026-12-24 12:00:00").toISOString(), "2026-12-24T12:00:00.000Z");
    assert.equal(pg.types.getTypeParser(1114, "text")("2026-12-24 12:00:00").toISOString(), "2026-12-24T18:00:00.000Z", "the global parser is unchanged");

    assert.equal(types.getTypeParser(23, "text")("42"), pg.types.getTypeParser(23, "text")("42"));
    assert.equal(types.getTypeParser(25)("hello"), pg.types.getTypeParser(25)("hello"));
    assert.equal(
      types.getTypeParser(1114, "binary").toString(),
      pg.types.getTypeParser(1114, "binary").toString()
    );
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

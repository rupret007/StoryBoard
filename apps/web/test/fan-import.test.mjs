import assert from "node:assert/strict";
import test from "node:test";
import { parseFanLines } from "../src/app/(app)/fans/parse-fan-lines.ts";

test("paste parser trims values, handles mixed newlines and tracks the pasted line numbers", () => {
  assert.deepEqual(parseFanLines(" FAN@example.com, Example Fan, Example City \r\n\r\nsecond@example.com\rthird@example.com,,Example City"), {
    rows: [
      { email: "FAN@example.com", name: "Example Fan", city: "Example City" },
      { email: "second@example.com", name: undefined, city: undefined },
      { email: "third@example.com", name: undefined, city: "Example City" }
    ],
    lineNumbers: [1, 3, 4]
  });
  assert.deepEqual(parseFanLines(" \n ,Name,City,extra"), { rows: [null], lineNumbers: [2] });
  assert.deepEqual(parseFanLines("\n \r\n"), { rows: [], lineNumbers: [] });
});

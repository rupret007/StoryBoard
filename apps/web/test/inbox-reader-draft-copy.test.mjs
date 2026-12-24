import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../packages/shared/src/inbox-reader.ts"), "utf8");

test("booking inbox draft starters stay noncommittal and promise no follow-up", () => {
  assert.match(source, /I need to check it with the band before I answer/);
  assert.match(source, /I need to check that date with the band before I answer/);
  assert.match(source, /I need to check our dates before I answer/);
  assert.match(source, /I need to review our advance info before I send anything/);
  assert.match(source, /I need to check this before I answer/);
  assert.doesNotMatch(source, /I'll get back to you|I'll send a few options|we'd love to play|looking forward to it|send it over soon/);
});

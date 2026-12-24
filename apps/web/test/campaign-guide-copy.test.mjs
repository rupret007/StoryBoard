import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const guide = readFileSync(join(root, "src/app/(app)/social/campaign-guide.tsx"), "utf8");

test("More energy does not claim a packed room or recorded attendance", () => {
  assert.match(guide, /Confirmed show\./);
  assert.doesNotMatch(guide, /Come hear us live|pack the room|everyone who|came out|attended/i);
});

test("campaign preview asks for a public announcement check before sharing", () => {
  assert.match(guide, /Confirm the venue allows a public announcement before sharing\./);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const card = readFileSync(join(root, "src/app/(app)/operations/settlement-sheet-card.tsx"), "utf8");

test("settlement show choices include the recorded date when one is on file", () => {
  assert.match(card, /formatRecordedShowTime\(show\.startsAt, show\.timezone\)/);
  assert.match(card, /show\.startsAt \? `\$\{show\.title\} · \$\{formatRecordedShowTime/);
});

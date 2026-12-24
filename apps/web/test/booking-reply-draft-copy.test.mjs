import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const voice = readFileSync(join(root, "packages/shared/src/reply-voice.ts"), "utf8");
const triage = readFileSync(join(root, "packages/shared/src/reply-triage.ts"), "utf8");

test("booking reply drafts stay noncommittal on offers and dates", () => {
  assert.match(voice, /I need to check it with the band before I answer/);
  assert.match(triage, /I need to check it with the band before I answer/);
  assert.match(triage, /I need to check it with everyone before I answer/);
  assert.doesNotMatch(voice, /I'll get back to you|I'll get right back to you|will circle back soon|I'll follow up soon|I'll let you know quick|\{date\} could work/);
  assert.doesNotMatch(triage, /will come back to you shortly|get right back to you/);
});

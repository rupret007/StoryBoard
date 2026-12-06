import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bookingCopyLintViolations } from "@storyboard/shared";

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../../docs/MORNING.md"),
  "utf8"
);
const morning = source.replace(/\s+/g, " ");

test("MORNING docs tell an owner how to reconnect Gmail before checking replies", () => {
  assert.match(morning, /Reconnect Gmail/);
  assert.match(morning, /owner/i);
  assert.match(morning, /Morning booking inbox/);
  assert.match(morning, /Google signed StoryBoard out/);
  assert.match(morning, /read-only Gmail permission|gmail\.readonly/);
  assert.match(morning, /Nothing was sent/);
  assert.match(morning, /Periodic reply checks/);
  assert.match(morning, /does not search or display (?:your|the) general inbox/i);
  assert.doesNotMatch(morning, /auto-send|autosend|send automatically/i);
  assert.deepEqual(bookingCopyLintViolations(source), []);
});

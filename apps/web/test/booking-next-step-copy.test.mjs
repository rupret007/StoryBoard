import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const inbox = readFileSync(join(root, "packages/shared/src/inbox-reader.ts"), "utf8");
const triage = readFileSync(join(root, "packages/shared/src/reply-triage.ts"), "utf8");
const next = readFileSync(join(root, "packages/shared/src/booking-next-action.ts"), "utf8");

test("an interested booking next step asks for a calendar check before dates", () => {
  assert.match(inbox, /Check the calendar, then reply with dates you can offer/);
  assert.match(triage, /Check the calendar, then answer with dates/);
  assert.match(next, /Check the calendar, then answer with dates/);
  assert.doesNotMatch(inbox, /Reply with a few open dates/);
  assert.doesNotMatch(triage, /Reply with open dates and details/);
  assert.doesNotMatch(next, /Reply with open dates or details/);
});

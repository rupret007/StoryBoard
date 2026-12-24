import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const voice = readFileSync(join(root, "packages/shared/src/reply-voice.ts"), "utf8");
const triage = readFileSync(join(root, "packages/shared/src/reply-triage.ts"), "utf8");
const quiet = readFileSync(join(root, "packages/shared/src/quiet-venue.ts"), "utf8");

test("booking reply drafts stay noncommittal on offers and dates", () => {
  assert.match(voice, /I need to check it with the band before I answer/);
  assert.match(triage, /I need to check it with the band before I answer/);
  assert.match(triage, /I need to check it with everyone before I answer/);
  assert.doesNotMatch(voice, /I'll get back to you|I'll get right back to you|will circle back soon|I'll follow up soon|I'll let you know quick|\{date\} could work/);
  assert.doesNotMatch(triage, /will come back to you shortly|get right back to you/);
});

test("booking reply drafts do not lock a yes or claim open dates", () => {
  assert.match(voice, /Can you send over the date you're thinking, set times, load-in and the deal\?/);
  assert.match(triage, /Could you confirm the date, set times, load-in and the terms you have in mind/);
  assert.match(triage, /Thanks\. \[add dates\]\./);
  assert.doesNotMatch(voice, /lock it in|that works for us|works on our end|We can do \{date\}|we're good to go|pretty flexible|flexible over the next few weeks|Glad it's a fit/);
  assert.doesNotMatch(triage, /Before we lock it in|dates that work for us|Glad it's a fit/);
});

test("quiet venue follow-ups do not claim flexibility or lock a date", () => {
  assert.match(quiet, /Are you still looking at a date/);
  assert.match(quiet, /Is there anything else you need from us/);
  assert.doesNotMatch(quiet, /pretty flexible|We're flexible|lock it in|I'll check back later|I'll follow up later|free up the date|release the date|Are we good to go/);
});

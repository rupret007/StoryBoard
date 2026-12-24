import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const guide = readFileSync(join(root, "src/app/(app)/social/campaign-guide.tsx"), "utf8");
const campaign = readFileSync(join(root, "../api/src/manager/social-weekly-plan.service.ts"), "utf8");
const captions = readFileSync(join(root, "../../packages/shared/src/social/captions.ts"), "utf8");
const facts = readFileSync(join(root, "../../packages/shared/src/social/caption-facts.ts"), "utf8");

test("More energy does not claim a packed room or recorded attendance", () => {
  assert.match(guide, /Confirmed show\./);
  assert.doesNotMatch(guide, /Come hear us live|pack the room|everyone who|came out|attended/i);
});

test("campaign preview asks for a public announcement check before sharing", () => {
  assert.match(guide, /Confirm the venue allows a public announcement before sharing\./);
});

test("a generated campaign caption does not invite the reader", () => {
  assert.match(campaign, /platform === "instagram" \? "On stage" : "Live show"/);
  assert.match(campaign, /Share the show details\./);
  assert.match(campaign, /Save the date\./);
  assert.doesNotMatch(campaign, /Join us live|Catch us live|Save the date and join us|Send this to a friend/);
  assert.match(guide, /Share the show date/);
  assert.doesNotMatch(guide, /Bring people to the show/);
});

test("a generated Rad Dad Instagram caption does not claim a singalong", () => {
  assert.match(captions, /\["raddad", "poppunk"\]/);
  assert.doesNotMatch(captions, /singalong/);
  assert.doesNotMatch(facts, /singalong/);
});

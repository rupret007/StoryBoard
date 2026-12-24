import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const card = readFileSync(join(root, "src/app/(app)/venues/venue-relationship-card.tsx"), "utf8");

test("a rebook yes or maybe offers a private pitch and sends nothing", () => {
  assert.match(card, /Prepare a private pitch if you want to ask for another date\. Nothing is sent\./);
  assert.match(card, /latestRebook === "yes" \|\| facts\.latestRebook === "maybe"/);
  assert.doesNotMatch(card, /auto-send|Approve and send/);
});

test("an unpaid show asks for a settlement check before another date", () => {
  assert.match(card, /Check the settlement before asking for another date\. Nothing is sent\./);
  assert.match(card, /facts\.notPaidAsAgreed > 0/);
});

test("a rebook no does not offer another pitch by default", () => {
  assert.match(card, /Do not prepare another pitch unless you decide to\. Nothing is sent\./);
  assert.match(card, /latestRebook === "no"/);
});

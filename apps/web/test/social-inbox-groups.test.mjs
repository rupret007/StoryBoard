import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const card = readFileSync(join(root, "src/app/(app)/manager/social-inbox-card.tsx"), "utf8");
const review = readFileSync(join(root, "src/app/(app)/social/review/[draftId]/page.tsx"), "utf8");

test("social inbox groups comment replies separately from DMs", () => {
  assert.match(card, /\["Comment replies", list\.items\.filter\(\(item\) => item\.kind === "comment"\)\]/);
  assert.match(card, /\["DMs", list\.items\.filter\(\(item\) => item\.kind === "dm"\)\]/);
});

test("owner review says a local approval is not provider identity or delivery", () => {
  assert.match(review, /provider account and original post have not been verified/);
  assert.match(review, /does not identify the provider account or prove delivery/);
});

test("social inbox marks the provider account unverified", () => {
  assert.match(card, /Account unverified\./);
});

test("bulk approve stays on DMs and comments stay on owner review", () => {
  assert.match(card, /Approve selected is for DMs only\. Comment replies need the owner\./);
  assert.match(card, /item\.kind === "dm" && draft && isEditableSocialReply\(draft\)/);
});

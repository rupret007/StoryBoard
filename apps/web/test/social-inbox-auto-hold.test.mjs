import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../api/src/manager/social-inbox.service.ts"), "utf8");

test("comment replies stay off Auto even when a band opts into social replies", () => {
  assert.match(source, /if \(existing\.kind === "comment"\) return none\("owner_review"\);/);
  assert.match(source, /if \(item\.kind === "comment"\) return \{ decision: "require_approval" as const, reason: "owner_review", executed: false \};/);
  assert.match(source, /kind: "dm", ownerReviewOnly: false/);
  assert.match(source, /classifySocialInbox\(row\.body\)/);
  assert.doesNotMatch(source, /kind: "dm", ownerReviewOnly: false, needsReply: true/);
});

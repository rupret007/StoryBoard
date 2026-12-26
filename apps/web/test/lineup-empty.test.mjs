import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const shows = readFileSync(join(root, "apps/web/src/app/(app)/operations/operations-client.tsx"), "utf8");
const readiness = readFileSync(join(root, "apps/api/src/operations/event-readiness.ts"), "utf8");

test("Shows does not send a band with no members to Manager for a lineup", () => {
  assert.doesNotMatch(shows, /Add the performing lineup in Manager/);
  assert.doesNotMatch(readiness, /Add the performing lineup in Manager/);
  assert.match(shows, /Band profile/);
  assert.match(shows, /Add member/);
  // Both links open Band profile on the Band members card, where Add member is:
  // the Shows next step and the Band profile link in Manage readiness details.
  assert.equal(shows.match(/href=\{BAND_MEMBERS_HREF\}/g)?.length, 2);
  assert.doesNotMatch(shows, /href="\/band"/);
});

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
  // The link opens Band profile on the Band members card, where Add member is.
  assert.match(shows, /BAND_MEMBERS_HREF/);
  assert.doesNotMatch(shows, /href="\/band"/);
});

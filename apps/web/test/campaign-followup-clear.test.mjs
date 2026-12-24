import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = readFileSync(join(root, "src/app/(app)/booking-campaigns/booking-campaigns-client.tsx"), "utf8");

test("campaign recipient follow-up blur can clear a stored date and resyncs from the server", () => {
  assert.match(client, /campaignFollowUpDueAtWrite/);
  assert.match(client, /campaignFollowUpDueAtChanged/);
  assert.match(client, /followUpDueAt: campaignFollowUpDueAtWrite\(date\)/);
  assert.match(client, /setDate\(recipient\.followUpDueAt\?\.slice\(0, 10\) \?\? ""\)/);
  assert.doesNotMatch(client, /if \(date\) void onUpdate/);
});

test("a saved campaign email stays marked for a person to check", () => {
  assert.match(client, /Check this saved email before using it\./);
  assert.match(client, /No booking email saved\./);
});

test("a booked campaign recipient is not treated as a confirmed show", () => {
  assert.match(client, /Recorded as booked\. Confirm the show in Band Operations before promoting it\./);
});

test("campaign recipients are grouped into Needs you, Check Sent, They replied, and Closed", () => {
  assert.match(client, /\["Needs you", \["needs_contact", "ready", "approval_requested", "drafted"\]\]/);
  assert.match(client, /\["Check Sent", \["sent"\]\]/);
  assert.match(client, /\["They replied", \["replied"\]\]/);
  assert.match(client, /\["Closed", \["declined", "booked"\]\]/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const eventReadiness = await import(
  pathToFileURL(join(dir, "..", "dist", "operations", "event-readiness.js")).href
);

const now = new Date("2026-12-25T18:00:00.000Z");
const show = {
  id: "event-new",
  title: "Saturday show",
  startsAt: new Date("2026-12-27T02:30:00.000Z"),
  participants: [],
  tasks: [],
  deals: [],
  invoices: []
};

test("a new band with zero members is not told to add the lineup in Manager", () => {
  const result = eventReadiness.deterministicShowReadiness(show, [], now);
  const gap = result.gaps.find((row) => row.code === "no_active_lineup");
  assert.ok(gap, "readiness still records that nobody is on the lineup");
  assert.doesNotMatch(gap.nextAction, /lineup in Manager/i);
  assert.doesNotMatch(result.nextAction ?? "", /lineup in Manager/i);
  assert.doesNotMatch(gap.nextAction, /performing lineup/i);
  assert.match(gap.nextAction, /Band profile/);
  assert.match(gap.nextAction, /add each person who plays/i);
  assert.equal(result.nextAction, gap.nextAction);
});

test("a band that already has members is asked for availability, not to add people", () => {
  const result = eventReadiness.deterministicShowReadiness(show, [{ id: "member-a", name: "Alex" }], now);
  assert.equal(result.gaps.some((row) => row.code === "no_active_lineup"), false);
  assert.match(result.nextAction ?? "", /availability/i);
  assert.doesNotMatch(result.nextAction ?? "", /add each person who plays/i);
});

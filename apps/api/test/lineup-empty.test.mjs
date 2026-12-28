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

test("every readiness step is written for a bandmate, not for a record keeper", () => {
  const people = [{ id: "a", name: "Alex" }, { id: "b", name: "Sam" }];
  const away = { ...show, participants: [{ id: "p", bandMemberId: "a", response: "unavailable" }] };
  const late = { ...show, tasks: [{ id: "t", title: "Hospitality", ownerLabel: "Show advance", status: "todo", dueAt: new Date("2026-12-20T18:00:00.000Z"), sourceKey: "show_advance:hospitality" }] };
  const untimed = { ...show, depositMinor: 10000, setlist: { id: "s", items: [{ id: "i", song: { id: "x", title: "Opener", durationSeconds: null } }] } };
  const steps = [show, away, late, untimed, { ...show, startsAt: null }].flatMap((event) =>
    eventReadiness.deterministicShowReadiness(event, people, now).gaps);
  for (const code of ["availability_unresolved", "member_unavailable", "advance_missing", "advance_overdue", "set_time_missing", "setlist_missing", "deposit_unpaid", "setlist_duration_incomplete"]) {
    assert.ok(steps.some((row) => row.code === code), `expected a ${code} step`);
  }
  for (const { code, nextAction } of steps) {
    assert.doesNotMatch(nextAction, /active performer|availability response|lineup conflict|signature evidence|compensation|production requirements|deadline|practical setlist|with the buyer|the band should call|verify payment|every song duration/i, code);
  }
});

test("a bandmate who is not sure yet is part of the availability step", () => {
  const unsure = { ...show, participants: [
    { id: "p1", bandMemberId: "a", response: "available" }, { id: "p2", bandMemberId: "b", response: "tentative" }
  ] };
  const step = eventReadiness.deterministicShowReadiness(unsure, [{ id: "a", name: "Alex" }, { id: "b", name: "Sam" }], now)
    .gaps.find((row) => row.code === "availability_unresolved");
  assert.match(step?.nextAction ?? "", /isn’t sure/);
});

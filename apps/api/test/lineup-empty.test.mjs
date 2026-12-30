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

test("every show readiness title and detail tells the band what is still missing", () => {
  const people = [{ id: "a" }, { id: "b" }];
  const assess = (changes, members = people, inactive = 0) =>
    eventReadiness.deterministicShowReadiness({ ...show, ...changes }, members, now, inactive);
  const upcoming = assess({ locationName: "Harbor Hall" });
  const blocked = assess({
    startsAt: null,
    participants: [{ id: "p", bandMemberId: "a", response: "unavailable" }],
    tasks: [{ id: "t", title: "Confirm parking", status: "todo", dueAt: new Date("2026-12-20") }],
    depositMinor: 10000, currency: "CAD",
    invoices: [{ id: "invoice", totalMinor: 10000, paidMinor: 2500, status: "partial" }],
    setlist: { id: "set", items: [{ id: "intro", song: { durationSeconds: 120 } }, { id: "closer", song: {} }] }
  });
  const reports = [assess({}, []), assess({}, [], 2), blocked, upcoming];
  const facts = Object.fromEntries(reports.flatMap(({ gaps }) => gaps.map(({ code, title, detail }) => [code, [title, detail]])));
  assert.deepEqual(facts, {
    lineup_all_inactive: ["Everyone is inactive", "Everyone on the band profile is marked inactive."],
    no_active_lineup: ["No bandmates yet", "The band profile doesn’t list anyone yet."],
    member_unavailable: ["Someone can’t play", "1 bandmate can’t make this show."],
    availability_unresolved: ["Still waiting on the lineup", "2 bandmates haven’t answered or aren’t sure yet."],
    start_missing: ["No show date yet", "The show needs a date and start time."],
    location_missing: ["No venue yet", "The show doesn’t list a venue or meeting place."],
    set_time_missing: ["No set time yet", "The schedule doesn’t say when you go on."],
    arrival_schedule_missing: ["No arrival times yet", "The schedule has no time for load-in or soundcheck."],
    day_of_contact_missing: ["No show-day contact yet", "The show doesn’t list anyone to call on the day."],
    deal_not_accepted: ["No accepted deal yet", "None of the deals for this show are marked accepted."],
    fee_missing: ["No fee yet", "The show doesn’t say what the band will earn."],
    agreement_unsigned: ["No signed agreement yet", "No agreement is marked as signed for this show."],
    deposit_unpaid: ["Deposit still due", "CAD 75.00 is still due on the deposit."],
    advance_missing: ["No advance checklist yet", "There are no advance jobs for this show yet."],
    advance_overdue: ["Late advance jobs", "1 advance job is past due."],
    setlist_missing: ["No setlist yet", "This show doesn’t have a setlist yet."],
    setlist_duration_incomplete: ["Missing song lengths", "1 song needs a length. Timed songs total 2:00, excluding breaks."],
    production_details_missing: ["No stage details yet", "The show has no stage notes, stage plot, input list or tech rider."]
  });
  assert.equal(upcoming.headline, "Saturday show is not show-ready yet. 10 things left to sort out.");
  assert.equal(blocked.headline, "Saturday show needs a date and start time.");
  const partial = assess({ deals: [{ id: "d", buyerName: "Pat", status: "draft" }], setlist: { id: "s", items: [] } });
  const detail = (code) => partial.gaps.find((gap) => gap.code === code)?.detail;
  assert.equal(detail("day_of_contact_missing"), "The buyer is listed, but the show-day contact is blank.");
  assert.equal(detail("setlist_missing"), "The setlist for this show has no songs yet.");
});

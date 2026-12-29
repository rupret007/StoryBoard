import assert from "node:assert/strict";
import test from "node:test";
import { deterministicEventDayOf } from "../dist/operations/event-day-of.js";

const event = {
  id: "matinee", status: "confirmed", currency: "USD",
  startsAt: new Date("2026-07-12T18:00:00Z"), timezone: "America/Chicago",
  participants: [], tasks: [], schedule: [], deals: [], invoices: []
};
const readiness = { gaps: [], evidenceIds: [event.id], nextAction: "Check the stage plot." };

test("day-of shows the start six hours before a show with no checkpoints left", () => {
  const now = new Date("2026-07-12T12:00:00Z");
  const loadInAt = new Date("2026-07-12T11:00:00Z");
  for (const details of [{}, { loadInAt }, { loadInAt, endsAt: new Date("2026-07-12T20:00:00Z") }]) {
    const view = deterministicEventDayOf({ ...event, ...details }, readiness, [], now);
    assert.equal(view.nextCheckpoint, null);
    assert.doesNotMatch(view.headline, /complete|post-show/i);
    assert.match(view.headline, /show starts .*1:00\s*PM CDT/i);
    assert.equal(view.mode, "pre_show");
    assert.equal(view.nextAction, readiness.nextAction);
  }
});

test("day-of says when a running show ends, and that an ended show has ended", () => {
  const endsAt = new Date("2026-07-12T20:00:00Z");
  const live = deterministicEventDayOf({ ...event, endsAt }, readiness, [], event.startsAt);
  assert.match(live.headline, /^This show ends today at 3:00\sPM CDT\.$/);
  const ended = deterministicEventDayOf({ ...event, endsAt }, readiness, [], new Date("2026-07-12T21:00:00Z"));
  assert.equal(ended.headline, "This show has ended.");
});

const machineWords = /checkpoint|readiness|this event is|sequence|\d{3,} minutes|\d+ hours/i;
const evening = {
  ...event, type: "gig", startsAt: new Date("2026-07-13T01:00:00Z"),
  loadInAt: new Date("2026-07-12T21:00:00Z"), endsAt: new Date("2026-07-13T04:00:00Z")
};
const calm = { gaps: [], evidenceIds: [event.id], nextAction: null };
const at = (value, details = {}, ready = calm) => {
  const view = deterministicEventDayOf({ ...evening, ...details }, ready, [], new Date(value));
  assert.doesNotMatch(`${view.headline} ${view.nextAction}`, machineWords);
  return view;
};

test("a show weeks away leads with its day and the next readiness step", () => {
  const view = at("2026-05-28T21:00:00Z", {}, { ...calm, nextAction: "Choose a setlist." });
  assert.match(view.headline, /^This show is on Sun, Jul 12\. Load-in at 4:00\sPM CDT\.$/);
  assert.equal(view.nextAction, "Choose a setlist.");
  assert.equal(at("2026-05-28T21:00:00Z").nextAction, "Make sure everyone has the times for this show.");
  assert.match(at("2025-12-28T21:00:00Z").headline, /on Sun, Jul 12, 2026\./);
});

test("a show today, tomorrow or minutes away says so in the show's own timezone", () => {
  const today = at("2026-07-12T18:00:00Z");
  assert.match(today.headline, /^Next: Load-in today at 4:00\sPM CDT\.$/);
  assert.equal(today.nextAction, "Make sure everyone is ready for load-in.");
  // 11 PM in Chicago on the 11th is already the 12th in UTC.
  assert.match(at("2026-07-12T04:00:00Z").headline, /^Next: Load-in tomorrow at 4:00\sPM CDT\.$/);
  assert.equal(at("2026-07-12T20:35:00Z").headline, "Next: Load-in in 25 minutes.");
  assert.equal(at("2026-07-12T20:59:00Z").headline, "Next: Load-in in 1 minute.");
  assert.equal(at("2026-07-12T21:00:00Z").headline, "Next: Load-in now.");
});

test("the band's own schedule titles keep their capitals, and another day names that day", () => {
  const schedule = [{ id: "van", title: "Van call with DJ Lark", startsAt: new Date("2026-07-11T14:00:00Z"), endsAt: null, location: null, notes: null }];
  assert.match(at("2026-07-01T14:00:00Z", { schedule }).headline, /^Next: Van call with DJ Lark on Sat, Jul 11 at 9:00\sAM CDT\.$/);
  assert.equal(at("2026-07-11T12:00:00Z", { schedule }).nextAction, "Make sure everyone is ready for Van call with DJ Lark.");
  assert.equal(at("2026-07-13T01:10:00Z", { setAt: new Date("2026-07-13T01:30:00Z") }).nextAction, "Make sure everyone is ready for the set.");
});

test("a show without a usable timezone never guesses today or tomorrow", () => {
  for (const [timezone, note] of [[null, /UTC · timezone not recorded/], ["Mars/Base", /UTC · recorded timezone is invalid/]]) {
    const { headline } = at("2026-07-12T18:00:00Z", { timezone });
    assert.match(headline, note);
    assert.doesNotMatch(headline, /today|tomorrow/);
  }
});

test("a finished, cancelled, open-ended or undated show says so plainly", () => {
  const later = "2026-07-14T18:00:00Z";
  const finished = at(later, { status: "completed" });
  assert.equal(finished.headline, "This show is finished.");
  assert.match(finished.nextAction, /what the show paid, how many people came/);
  const cancelled = at(later, { status: "cancelled" });
  assert.equal(cancelled.headline, "This show is cancelled.");
  assert.match(cancelled.nextAction, /why it was cancelled, any money still owed/);
  assert.match(at(later, { endsAt: null }).headline, /^This show has started and has no end time/);
  assert.equal(at(later, { startsAt: null, loadInAt: null, endsAt: null }).headline, "This show has no date yet.");
  const rehearsal = at(later, { type: "rehearsal", status: "completed" });
  assert.equal(rehearsal.headline, "This rehearsal is finished.");
  // The After the show form is for gigs only, so nothing may send a rehearsal there.
  assert.equal(rehearsal.nextAction, "Nothing is left to do here.");
  assert.equal(at(later, { type: "rehearsal", status: "cancelled" }).nextAction, "Nothing is left to do here.");
  assert.equal(at(later, { type: "rehearsal" }).nextAction, "If it is over, mark it completed.");
});

test("before the start the most urgent gap leads; after it only tonight and the after-show work do", () => {
  const urgent = { ...calm, nextAction: "Ask who can play.", gaps: [{ severity: "high", nextAction: "Ask who can play." }] };
  const tasks = [{ id: "rider", title: "Send the rider", status: "todo", dueAt: new Date("2026-07-01T12:00:00Z") }];
  assert.equal(at("2026-07-12T18:00:00Z", { tasks }, urgent).nextAction, "Ask who can play.");
  assert.equal(at("2026-07-12T18:00:00Z", { tasks }).nextAction, "Send the rider");
  const curfewAt = new Date("2026-07-13T03:30:00Z");
  assert.equal(at("2026-07-13T02:00:00Z", { tasks, curfewAt }, urgent).nextAction, "Make sure everyone is ready for curfew.");
  assert.match(at("2026-07-13T02:00:00Z", { tasks }, urgent).nextAction, /^When it is over, save what the show paid/);
  assert.match(at("2026-07-13T12:00:00Z", { tasks }, urgent).nextAction, /^If you have not yet, save what the show paid/);
});

const chore = (at) => ({ schedule: [{ id: "keys", title: "Return van keys", startsAt: new Date(at), endsAt: null, location: null, notes: null }] });
test("a chore on the schedule never moves where the show stands", () => {
  const gig = { loadInAt: null };
  const before = at("2026-07-12T18:00:00Z", { ...gig, ...chore("2026-07-13T20:00:00Z") });
  assert.match(before.headline, /^This show starts today at 8:00\sPM CDT\.$/);
  assert.equal(before.mode, "pre_show");
  const reminders = [...chore("2026-07-11T18:00:00Z").schedule, { ...chore("2026-07-13T20:00:00Z").schedule[0], id: "gear" }];
  assert.equal(at("2026-07-12T18:00:00Z", { ...gig, schedule: reminders }).mode, "pre_show", "one reminder behind and one ahead do not start the show");
  assert.equal(at("2026-07-12T21:30:00Z", { setAt: evening.startsAt }).mode, "in_progress", "load-in does");
  const running = at("2026-07-13T02:00:00Z", { ...gig, ...chore("2026-07-13T20:00:00Z") });
  assert.match(running.headline, /^This show ends today at 11:00\sPM CDT\.$/);
  assert.equal(running.mode, "in_progress");
  for (const end of [{}, { curfewAt: new Date("2026-07-13T03:30:00Z"), endsAt: null }]) {
    const after = at("2026-07-13T15:00:00Z", { ...gig, ...chore("2026-07-13T20:00:00Z"), ...end });
    assert.equal(after.headline, "This show has ended.");
    assert.equal(after.mode, "post_show");
    assert.match(after.nextAction, /^If you have not yet, save what the show paid/);
    assert.equal(after.nextCheckpoint.label, "Return van keys", "the chore stays on the schedule");
  }
  const open = at("2026-07-14T15:00:00Z", { ...gig, ...chore("2026-07-14T20:00:00Z"), endsAt: null });
  assert.match(open.headline, /no end time, so it is still open/);
  assert.match(open.nextAction, /^If it is over, mark it completed and save/);
});

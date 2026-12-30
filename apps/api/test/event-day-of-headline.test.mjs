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

test("day-of keeps the existing headlines at and after the recorded start", () => {
  const endsAt = new Date("2026-07-12T20:00:00Z");
  const live = deterministicEventDayOf({ ...event, endsAt }, readiness, [], event.startsAt);
  assert.equal(live.headline, "The recorded checkpoints have passed; stay on the event until curfew.");
  const ended = deterministicEventDayOf({ ...event, endsAt }, readiness, [], new Date("2026-07-12T21:00:00Z"));
  assert.equal(ended.headline, "The recorded show-day sequence is complete; finish the post-show work.");
});

const matinee = { ...event, loadInAt: new Date("2026-07-12T17:00:00Z") };

for (const [timing, now] of [
  ["45 days", "2026-05-28T18:00:00Z"],
  ["3 hours", "2026-07-12T15:00:00Z"]
]) {
  test(`day-of gives the local load-in date and time ${timing} before the show`, () => {
    const view = deterministicEventDayOf(matinee, readiness, [], new Date(now));
    assert.match(view.headline, /^Load-in: Sun, Jul 12, 2026,? (?:at )?12:00\s*PM CDT\.$/);
    assert.equal(view.nextAction, "Check that everyone is ready for load-in.");
  });
}

for (const [status, headline, nextAction] of [
  ["completed", "The show is finished.", "Record the final payment, attendance and show notes."],
  ["cancelled", "The show was cancelled.", "Record the cancellation outcome. Check with the buyer about payment or a new date."]
]) {
  test(`day-of states that the show is ${status} and gives a follow-up`, () => {
    const now = new Date("2026-07-12T15:00:00Z");
    const view = deterministicEventDayOf({ ...matinee, status }, readiness, [], now);
    assert.equal(view.headline, headline);
    assert.equal(view.nextAction, nextAction);
  });
}

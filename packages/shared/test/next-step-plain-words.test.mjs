import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const shared = createRequire(import.meta.url)("../dist/index.js");

const now = new Date("2026-09-03T18:00:00.000Z");
// A next step says what to do. It never says what BandDuder will not do.
const DISCLAIMER = /BandDuder|will not|won['’]t|does not|a person still books|invent/i;

const gig = (overrides = {}) => ({
  id: "gig-a",
  type: "gig",
  status: "confirmed",
  title: "Friday at Maple Room",
  startsAt: "2026-09-02T01:00:00.000Z",
  endsAt: "2026-09-02T04:00:00.000Z",
  ...overrides
});
const upcoming = (overrides = {}) => gig({ startsAt: "2026-09-10T01:00:00.000Z", endsAt: "2026-09-10T04:00:00.000Z", ...overrides });

function control(overrides = {}) {
  return shared.projectOpsShowControl({
    eventsAvailable: true,
    readinessAvailable: true,
    setlistsAvailable: true,
    bookingsAvailable: true,
    events: [],
    readiness: [],
    setlists: [],
    bookings: [],
    now,
    ...overrides
  });
}

/** Every branch of the three files that writes its own words, by the code it returns. */
function everyStep() {
  const steps = [];
  const add = (from, action) => {
    assert.ok(action?.nextAction?.trim(), `${from} has no words`);
    steps.push({ from: `${from}: ${action.code}`, code: action.code, text: action.nextAction });
  };

  const saved = { attendance: 142 };
  add("after-show", shared.afterShowNextAction({ event: gig(saved), now }));
  for (const status of ["draft", "ready", "finalized", "voided"]) {
    add(`after-show ${status}`, shared.afterShowNextAction({ event: gig({ ...saved, settlement: { id: "s", status } }), now }));
  }

  for (const stage of [...shared.bookingStages, "something new"]) add(`stage ${stage}`, shared.bookingStageNextAction(stage));

  const reply = (overrides = {}) => ({ intent: "offer", recipient: { opportunity: { id: "deal-a" } }, ...overrides });
  add("reply", shared.bookingReplyNextAction(reply({ analyzedAt: "2026-09-01" })));
  add("reply", shared.bookingReplyNextAction(reply({ analyzedAt: "2026-09-01", termsAppliedAt: "2026-09-01" })));
  add("reply", shared.bookingReplyNextAction(reply({ intent: null })));
  add("reply", shared.bookingReplyNextAction(reply({ intent: null, recommendedNextAction: "Answer the question about load-in." })));

  add("invoice", shared.invoicePaymentNextAction({ id: "i", status: "voided", totalMinor: 100, paidMinor: 0 }));
  add("invoice", shared.invoicePaymentNextAction({ id: "i", status: "issued", totalMinor: 100, paidMinor: 0 }));
  add("invoice", shared.invoicePaymentNextAction({ id: "i", status: "paid", totalMinor: 100, paidMinor: 100 }));

  add("settlement", shared.settlementWorkspaceNextAction({
    events: [],
    settlements: [{ id: "s", status: "draft", event: { id: "gig-a", title: "Friday" } }]
  }));
  add("settlement", shared.settlementWorkspaceNextAction({ events: [gig({ status: "completed" })], settlements: [] }));

  add("show control no shows loaded", control({ eventsAvailable: false }).nextAction);
  add("show control live", control({ events: [gig({ startsAt: "2026-09-03T17:00:00.000Z", endsAt: "2026-09-03T20:00:00.000Z" })] }).nextAction);
  add("show control ended", control({ events: [gig()] }).nextAction);
  add("show control started, no end", control({ events: [gig({ endsAt: null })] }).nextAction);
  add("show control empty", control().nextAction);
  add("show control no bookings loaded", control({ bookingsAvailable: false }).nextAction);
  add("booking card empty", control().booking);
  add("booking card not loaded", control({ bookingsAvailable: false }).booking);
  add("booking card open", control({ events: [upcoming()], bookings: [{ id: "b", title: "Maple Room", stage: "hold" }] }).booking);
  return steps;
}

test("no shared next step says what BandDuder will not do", () => {
  for (const { from, text } of everyStep()) assert.doesNotMatch(text, DISCLAIMER, `${from}: ${text}`);
});

test("the list above covers every step the three files can write", () => {
  const codes = new Set(everyStep().map((step) => step.code));
  for (const file of ["ops-after-show", "ops-next-action", "ops-show-control"]) {
    const source = readFileSync(new URL(`../src/${file}.ts`, import.meta.url), "utf8");
    const written = [
      ...source.matchAll(/^\s*code: "([a-z_]+)"/gm),
      ...source.matchAll(/navigateAction\(\s*"([a-z_]+)"/g)
    ].map((match) => match[1]);
    assert.ok(written.length > 2, `found no codes in ${file}`);
    for (const code of written) assert.ok(codes.has(code), `${file} writes "${code}", which this test does not read`);
    // Branches that share a code, and the reasons shown beside a step, are caught here.
    const words = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(words, /BandDuder will not|NO_AUTO_PITCH_COPY/, file);
  }
  // The day-of page prints this reason right above the after-show form.
  const run = shared.projectOpsLiveRun({ event: gig(), setlist: null, now });
  assert.equal(run.wrapUp.reason, "Record attendance, money, and lessons from this show.");
});

test("after-show and empty steps keep the show and the action", () => {
  assert.equal(
    shared.afterShowNextAction({ event: gig({ attendance: 142 }), now }).nextAction,
    "Show notes are saved for Friday at Maple Room. Draft the settlement when you are ready."
  );
  const settled = (status) => shared.afterShowNextAction({ event: gig({ attendance: 142, settlement: { id: "s", status } }), now }).nextAction;
  assert.match(settled("finalized"), /^Show notes and settlement are saved/);
  assert.match(settled("voided"), /settlement was voided/);
  assert.doesNotMatch(settled("voided"), /settlement are saved/);
  // A room kept under Maybe later is not open work, so the card must not say there are no bookings.
  const later = control({ bookings: [{ id: "n", title: "Maple Room", stage: "nurture" }] }).booking;
  assert.equal(later.nextAction, "Add a booking when you have a room in mind.");
  // A show with no end time may still be playing, so the step does not say it is over.
  const open = control({ events: [gig({ endsAt: null })] }).nextAction.nextAction;
  assert.match(open, /^Friday at Maple Room is still open\. Add attendance, money, lessons and how it went with the venue\.$/);
  assert.match(control().nextAction.nextAction, /^Add a show when you have a date/);
  assert.match(control({ bookingsAvailable: false }).nextAction.nextAction, /^Couldn’t load bookings\./);
});

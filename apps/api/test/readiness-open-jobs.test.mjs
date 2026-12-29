import test from "node:test";
import assert from "node:assert/strict";
import readinessModule from "../dist/operations/event-readiness.js";

const { deterministicShowReadiness } = readinessModule;
const now = new Date("2027-02-01T18:00:00.000Z");
const later = new Date("2027-02-10T18:00:00.000Z");
const job = (id, changes = {}) => ({ id, title: `Confirm ${id}`, ownerLabel: "Show advance", status: "todo", dueAt: later, ...changes });
// Every step is recorded except doors, curfew and soundcheck, which cost points but are not steps of their own.
const show = {
  id: "e", title: "Harbor Night", startsAt: new Date("2027-02-20T02:00:00.000Z"), venueId: "v", contactId: "c", loadInAt: later, setAt: later, productionNotes: "Two amps",
  participants: [{ id: "p", bandMemberId: "a", response: "available" }], tasks: [], invoices: [],
  setlist: { id: "s", items: [{ id: "x", itemType: "song", song: { id: "x", title: "X", durationSeconds: 240 } }] },
  deals: [{ id: "d", status: "accepted", offerAmountMinor: 100, agreements: [{ id: "g", status: "signed" }] }]
};
const read = (changes) => deterministicShowReadiness({ ...show, ...changes }, [{ id: "a", name: "Alex" }], now);

test("a show with only open advance jobs says so, not that 0 things are left", () => {
  const one = read({ tasks: [job("parking")] });
  assert.equal(one.status, "attention");
  assert.equal(one.gaps.length, 0);
  assert.equal(one.headline, "Harbor Night is coming together. 1 advance job is still open, and it is not late.");
  const many = read({ tasks: [job("parking"), job("rider", { dueAt: null }), job("merch"), job("guest list"), job("load-in", { status: "done" })] });
  assert.equal(many.status, "attention");
  assert.equal(many.headline, "Harbor Night is coming together. 4 advance jobs are still open, and none are late.");
});

test("no mix of finished, open and late jobs makes the headline count 0", () => {
  for (const done of [0, 1, 2, 3, 4]) for (const open of [0, 1, 2, 5]) for (const late of [0, 1]) for (const extra of [{}, { soundcheckAt: later }, { doorsAt: later }, { contactId: null }]) {
    const tasks = [
      ...Array.from({ length: done }, (_, i) => job(`done-${i}`, { status: "done" })),
      ...Array.from({ length: open }, (_, i) => job(`open-${i}`)),
      ...Array.from({ length: late }, (_, i) => job(`late-${i}`, { dueAt: new Date("2027-01-20T18:00:00.000Z") }))
    ];
    const result = read({ ...extra, tasks });
    assert.doesNotMatch(result.headline, /\b0\b/, JSON.stringify({ done, open, late, extra }));
    if (late) assert.doesNotMatch(result.headline, /not late|none are late/);
  }
});

const noon = (day) => new Date(`2027-02-${day}T12:00:00.000Z`);

test("with only advance jobs left, the earliest open one is the next step, by title and date", () => {
  const tasks = [
    job("rider", { title: "Send the stage rider", dueAt: noon("14") }),
    job("parking", { title: "Confirm van parking", dueAt: noon("10") }),
    job("done", { title: "Confirm load-in", dueAt: noon("05"), status: "done" }),
    job("merch", { title: "Pack merch", dueAt: null })
  ];
  for (const order of [tasks, [...tasks].reverse()]) {
    const result = read({ tasks: order });
    assert.equal(result.gaps.length, 0);
    assert.equal(result.nextAction, "Finish “Confirm van parking”. It is due Wed, Feb 10.");
    assert.equal(result.nextTaskId, "parking");
    assert.ok(result.evidenceIds.includes("parking"));
    assert.ok(!result.evidenceIds.includes("rider"));
  }
  assert.equal(read({ tasks: [tasks[3]] }).nextAction, "Finish “Pack merch”. It has no due date yet.");
});

test("a job that is stuck is not offered while another one can be done", () => {
  const stuck = job("parking", { title: "Confirm van parking", dueAt: noon("10"), status: "blocked" });
  const free = job("rider", { title: "Send the stage rider", dueAt: noon("14") });
  assert.equal(read({ tasks: [stuck, free] }).nextAction, "Finish “Send the stage rider”. It is due Sun, Feb 14.");
  assert.equal(read({ tasks: [stuck] }).nextAction, "Sort out what is holding up “Confirm van parking”. It is due Wed, Feb 10.");
});

test("a missing step still comes before an open advance job, and a finished list names no job", () => {
  const missing = read({ contactId: null, tasks: [job("parking")] });
  assert.equal(missing.nextAction, missing.gaps[0].nextAction);
  assert.equal(missing.nextTaskId, null);
  assert.ok(!missing.evidenceIds.includes("parking"));
  const finished = read({ doorsAt: later, soundcheckAt: later, tasks: [job("parking", { status: "done" })] });
  assert.equal(finished.nextAction, null);
});

test("a show that is ready says what is still open, not what the answer is based on", () => {
  const ready = (tasks) => read({ doorsAt: later, soundcheckAt: later, tasks });
  assert.equal(ready([job("a", { status: "done" })]).headline, "Harbor Night is show-ready. Nothing needs sorting out right now.");
  const open = ready([job("a", { status: "done" }), job("b", { status: "done" }), job("c"), job("d")]);
  assert.equal(open.status, "ready");
  assert.equal(open.headline, "Harbor Night is show-ready. 2 advance jobs are still open, and none are late.");
});

test("a show with anything missing is never called ready, however few points it costs", () => {
  const missing = [{ contactId: null }, { productionNotes: null }, { venueId: null }, { setAt: null }, { setlist: null }, { deals: [] }];
  for (const startsAt of [show.startsAt, new Date("2027-05-20T02:00:00.000Z")]) for (const change of missing) for (const tasks of [[job("a", { status: "done" })], [job("a", { status: "done" }), job("b")]]) {
    const result = read({ doorsAt: later, soundcheckAt: later, startsAt, ...change, tasks });
    assert.ok(result.gaps.length, JSON.stringify(change));
    assert.notEqual(result.status, "ready", JSON.stringify(change));
    assert.doesNotMatch(result.headline, /show-ready\.|Nothing needs sorting out/, JSON.stringify(change));
  }
});

test("a job that waits on another unfinished job is not offered first, because Tasks will not finish it", () => {
  const on = (title, status) => ({ prerequisites: [{ prerequisiteTask: { title, status } }] });
  const agreement = (status) => job("agreement", { title: "Confirm agreement", dueAt: noon("10"), ...on("Confirm venue", status) });
  const venue = job("venue", { title: "Confirm venue", dueAt: noon("10") });
  for (const tasks of [[agreement("todo"), venue], [venue, agreement("todo")]]) {
    const result = read({ tasks });
    assert.equal(result.nextAction, "Finish “Confirm venue”. It is due Wed, Feb 10.");
    assert.equal(result.nextTaskId, "venue");
  }
  assert.equal(read({ tasks: [agreement("done"), job("later", { dueAt: noon("12") })] }).nextTaskId, "agreement");
  // The job it waits on may be outside this checklist: name that one, and open the job that lists it.
  const only = read({ tasks: [agreement("todo")] });
  assert.equal(only.nextAction, "Finish “Confirm venue” first. “Confirm agreement” is waiting on it and is due Wed, Feb 10.");
  assert.equal(only.nextTaskId, "agreement");
});

test("when every open job is stuck, the one that is really held up is named, not one that waits on it", () => {
  const waits = (status) => ({ prerequisites: [{ prerequisiteTask: { title: "Confirm venue", status } }] });
  const agreement = job("agreement", { title: "Confirm agreement", dueAt: noon("09"), ...waits("blocked") });
  const venue = job("venue", { title: "Confirm venue", status: "blocked", dueAt: noon("10") });
  for (const tasks of [[agreement, venue], [venue, agreement]]) {
    const result = read({ tasks });
    assert.equal(result.nextAction, "Sort out what is holding up “Confirm venue”. It is due Wed, Feb 10.");
    assert.equal(result.nextTaskId, "venue");
  }
  // The stuck job may be outside this checklist, so its own status decides the words.
  assert.equal(read({ tasks: [agreement] }).nextAction, "Sort out what is holding up “Confirm venue” first. “Confirm agreement” is waiting on it and is due Tue, Feb 9.");
});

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

test("a show without gaps names the earliest open advance job and its recorded due day", () => {
  const result = read({
    soundcheckAt: later, doorsAt: later,
    tasks: [
      job("parking"),
      job("load-in", { status: "done", dueAt: now }),
      job("guest list", { dueAt: new Date("2027-02-05T01:00:00Z") })
    ]
  });
  assert.equal(result.gaps.length, 0);
  assert.equal(result.nextAction, "Confirm guest list (due Fri, Feb 5).");
});

test("undated advance jobs follow dated ones and show only their title when left alone", () => {
  const rider = job("rider", { dueAt: null });
  const dated = read({ tasks: [rider, job("parking")] });
  assert.equal(dated.nextAction, "Confirm parking (due Wed, Feb 10).");
  assert.equal(read({ tasks: [rider] }).nextAction, "Confirm rider");
});

import assert from "node:assert/strict";
import test from "node:test";
import readinessModule from "../dist/operations/event-readiness.js";

test("show readiness names the accepted deal missing its fee and signature in either order", () => {
  const complete = { id: "main", title: "Main set", status: "accepted", offerAmountMinor: 50000, agreements: [{ id: "signed", status: "signed" }] };
  const incomplete = { id: "extra", title: "Late set", status: "accepted", offerAmountMinor: null, agreements: [{ id: "draft", status: "draft" }] };
  const start = new Date("2027-02-20T02:00:00Z");
  const read = (deals) => readinessModule.deterministicShowReadiness({
    id: "show", title: "Harbor Night", startsAt: start, venueId: "venue", contactId: "contact",
    loadInAt: start, soundcheckAt: start, doorsAt: start, setAt: start, productionNotes: "Two amps",
    participants: [{ id: "p", bandMemberId: "a", response: "available" }],
    tasks: [{ id: "t", title: "Confirm parking", ownerLabel: "Show advance", status: "done", dueAt: null }],
    setlist: { id: "set", items: [{ id: "song", itemType: "song", song: { durationSeconds: 240 } }] },
    deals, invoices: []
  }, [{ id: "a" }], new Date("2027-02-01T18:00:00Z"));

  const first = read([complete, incomplete]);
  const reversed = read([incomplete, complete]);
  assert.equal(first.score, reversed.score);
  assert.equal(first.score, 92);
  assert.deepEqual(first.gaps, reversed.gaps);
  assert.deepEqual(first.gaps.map((gap) => [gap.code, gap.evidenceIds]), [
    ["fee_missing", ["show", "extra"]],
    ["agreement_unsigned", ["show", "extra", "draft"]]
  ]);
  for (const gap of first.gaps) {
    assert.match(gap.nextAction, /Late set/);
    assert.doesNotMatch(gap.nextAction, /Main set/);
  }
});

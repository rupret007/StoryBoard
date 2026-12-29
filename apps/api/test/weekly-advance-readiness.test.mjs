import assert from "node:assert/strict";
import test from "node:test";
import { weeklyAdvanceGaps } from "@storyboard/shared";
import readinessModule from "../dist/operations/event-readiness.js";

const { deterministicShowReadiness } = readinessModule;
const now = new Date("2030-06-01T12:00:00Z");
const later = new Date("2030-06-12T18:00:00Z");
const job = { id: "parking", title: "Confirm parking", status: "done", dueAt: later };
const show = {
  id: "show", title: "Barn party", startsAt: new Date("2030-06-13T01:00:00Z"),
  locationName: "Example Barn", loadInAt: later, setAt: later, contactId: "contact",
  participants: [{ id: "p", bandMemberId: "a", response: "available" }],
  tasks: [job], invoices: [], productionNotes: "Two amps",
  setlist: { id: "set", items: [{ id: "song", itemType: "song", song: { title: "Intro", durationSeconds: 120 } }] },
  deals: [{ id: "deal", status: "accepted", offerAmountMinor: 100, agreements: [{ id: "terms", status: "signed" }] }]
};

function compare(changes) {
  const event = { ...show, ...changes };
  const readiness = deterministicShowReadiness(event, [{ id: "a" }], now);
  const report = weeklyAdvanceGaps({
    ...event, advanceTaskCount: event.tasks.length,
    openAdvanceTaskCount: event.tasks.filter((task) => task.status !== "done").length
  });
  return { report, readiness };
}

for (const [description, changes, expected] of [
  ["named place and load-in", {}, []],
  ["saved venue", { locationName: null, venueId: "venue" }, []],
  ["address alone", { locationName: null, address: "1 Example St" }, ["No venue yet"]],
  ["blank place", { locationName: "  " }, ["No venue yet"]],
  ["soundcheck alone", { loadInAt: null, soundcheckAt: later }, []],
  ["neither arrival time", { loadInAt: null }, ["No arrival times yet"]],
  ["no set time", { setAt: null }, ["No set time yet"]],
  ["no contact", { contactId: null }, ["No show-day contact yet"]],
  ["no checklist", { tasks: [] }, ["No advance checklist yet"]],
  ["packet without checklist", { tasks: [], advancePacketStatus: "draft" }, ["No advance checklist yet"]]
]) {
  test(`weekly report and show readiness agree on ${description}`, () => {
    const { report, readiness } = compare(changes);
    assert.deepEqual(report, expected);
    assert.deepEqual(readiness.gaps.map((gap) => gap.title), report);
  });
}

test("the weekly count uses the readiness headline's singular and plural for unfinished jobs", () => {
  for (const count of [1, 2]) {
    const tasks = Array.from({ length: count }, (_, i) => ({ ...job, id: String(i), status: "todo" }));
    const { report, readiness } = compare({ tasks });
    assert.deepEqual(report, [count === 1 ? "1 advance job is still open" : "2 advance jobs are still open"]);
    assert.ok(readiness.headline.includes(report[0]), readiness.headline);
  }
});

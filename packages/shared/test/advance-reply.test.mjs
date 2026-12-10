import test from "node:test";
import assert from "node:assert/strict";
import shared from "../dist/index.js";

const event = { startsAt: "2031-06-15T00:00:00.000Z", timezone: "America/Chicago", fields: {} };

test("advance reply fills supported logistics and leaves money and ambiguous lines for review", () => {
  const reply = [
    "Load-in: 5:30 p.m.", "Soundcheck: 18:00", "Doors: 6:30 PM", "Set time: 7:30",
    "Curfew: 2031-06-15 01:00", "Parking: Use the west entrance", "Set length: 45 minutes",
    "Guest list: 4 spots", "Merch split: 80/20", "Hospitality: $25 buyout", "Looking forward to it!"
  ].join("\n");
  const { updates, manual } = shared.readAdvanceReply(reply, event);
  assert.deepEqual(updates, {
    loadInAt: "2031-06-14T22:30:00.000Z", soundcheckAt: "2031-06-14T23:00:00.000Z",
    doorsAt: "2031-06-14T23:30:00.000Z", curfewAt: "2031-06-15T06:00:00.000Z",
    parkingNotes: "Use the west entrance", setLength: "45", guestListNotes: "4 spots"
  });
  assert.deepEqual(manual, ["Set time: 7:30", "Merch split: 80/20", "Hospitality: $25 buyout", "Looking forward to it!"]);
});

test("advance reply preserves existing facts and refuses contradictory or out-of-order times", () => {
  const result = shared.readAdvanceReply([
    "Load-in: 7:30 PM", "Doors: 7:00 PM", "Set time: 8:00 PM", "Set time: 8:15 PM",
    "Curfew: 1:00 AM", "Parking: North lot", "Guest list: maybe 4", "Backline: Drums and bass cab"
  ].join("\n"), { ...event, fields: { parkingNotes: "West lot" } });
  assert.deepEqual(result.updates, { backline: "Drums and bass cab" });
  assert.deepEqual(new Set(result.manual), new Set([
    "Load-in: 7:30 PM", "Doors: 7:00 PM", "Set time: 8:00 PM", "Set time: 8:15 PM",
    "Curfew: 1:00 AM", "Parking: North lot", "Guest list: maybe 4"
  ]));
});

test("advance reply keeps legal clauses under logistics labels for manual review", () => {
  const clauses = [
    "Hospitality: Dinner included if the band signs the indemnity clause",
    "Parking: North lot access is subject to cancellation terms",
    "Backline: Band must hold the venue harmless",
    "Guest list: Four spots provided under the venue's insurance policy"
  ];
  const result = shared.readAdvanceReply([...clauses, "Soundcheck: 6 PM"].join("\n"), event);
  assert.deepEqual(result.updates, { soundcheckAt: "2031-06-14T23:00:00.000Z" });
  assert.deepEqual(result.manual, clauses);
});

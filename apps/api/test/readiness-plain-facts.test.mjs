import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deterministicShowReadiness } from "../dist/operations/event-readiness.js";

const now = new Date("2026-12-25T18:00:00.000Z");
const bare = { id: "show", title: "Saturday show", startsAt: new Date("2026-12-27T02:30:00.000Z"), participants: [], tasks: [], deals: [], invoices: [] };
const alex = { id: "a", name: "Alex" };
const sam = { id: "b", name: "Sam" };
const song = (id, durationSeconds) => ({ id, song: { id, title: id, durationSeconds } });
const job = (id) => ({ id, title: "Hospitality", ownerLabel: "Show advance", status: "todo", dueAt: new Date("2026-12-20T18:00:00.000Z") });
const answers = (...rows) => rows.map(([bandMemberId, response]) => ({ id: `p-${bandMemberId}`, bandMemberId, response }));

// [code, changes to the bare show, people, inactive people, title, detail]
const cases = [
  ["lineup_all_inactive", {}, [], 2, "Everyone is inactive", "Everyone in this band is marked inactive, so you can’t see who can play."],
  ["no_active_lineup", {}, [], 0, "Nobody in the band yet", "Nobody who plays in this band has been added, so you can’t see who can play."],
  ["member_unavailable", { participants: answers(["a", "unavailable"]) }, [alex, sam], 0, "Someone can’t play", "1 person in the band can’t play this show."],
  ["member_unavailable", { participants: answers(["a", "unavailable"], ["b", "unavailable"]) }, [alex, sam], 0, "Someone can’t play", "2 people in the band can’t play this show."],
  ["availability_unresolved", {}, [alex], 0, "Not sure who can play", "1 person still needs to say yes or no."],
  ["availability_unresolved", { participants: answers(["a", "tentative"]) }, [alex, sam], 0, "Not sure who can play", "2 people still need to say yes or no."],
  ["start_missing", { startsAt: null }, [alex], 0, "No show date yet", "This show has no date or start time."],
  ["location_missing", {}, [alex], 0, "No venue yet", "This show has no venue or place name."],
  ["location_missing", { address: "73 Mockingbird Court" }, [alex], 0, "No venue yet", "This show has no venue or place name."],
  ["set_time_missing", {}, [alex], 0, "No set time yet", "The time you go on hasn’t been added."],
  ["arrival_schedule_missing", {}, [alex], 0, "No arrival times yet", "The venue’s load-in and soundcheck times haven’t been added."],
  ["day_of_contact_missing", {}, [alex], 0, "No show-day contact yet", "This show doesn’t say who to call if something comes up."],
  ["day_of_contact_missing", { deals: [{ id: "d", status: "draft", buyerName: "Pat" }] }, [alex], 0, "No show-day contact yet", "The deal names a buyer, but this show doesn’t say who to call."],
  ["deal_not_accepted", {}, [alex], 0, "No agreed deal yet", "This show has no deal marked accepted."],
  ["fee_missing", {}, [alex], 0, "Fee not settled yet", "This show has no guarantee and no accepted deal with a fee."],
  ["fee_missing", { deals: [{ id: "d", status: "negotiating", offerAmountMinor: 50000 }] }, [alex], 0, "Fee not settled yet", "This show has no guarantee and no accepted deal with a fee."],
  ["agreement_unsigned", {}, [alex], 0, "Agreement not settled yet", "This show has no accepted deal with a signed agreement."],
  ["agreement_unsigned", { deals: [{ id: "d", status: "negotiating", agreements: [{ id: "g", status: "signed" }] }] }, [alex], 0, "Agreement not settled yet", "This show has no accepted deal with a signed agreement."],
  // Two accepted deals, one of them complete: the words must hold for both.
  ["fee_missing", { deals: [{ id: "d", status: "accepted" }, { id: "e", status: "accepted", offerAmountMinor: 62500, agreements: [{ id: "g", status: "signed" }] }] }, [alex], 0, "Fee not settled yet", "An accepted deal for this show has no fee on it."],
  ["agreement_unsigned", { deals: [{ id: "d", status: "accepted" }, { id: "e", status: "accepted", offerAmountMinor: 62500, agreements: [{ id: "g", status: "signed" }] }] }, [alex], 0, "Agreement not settled yet", "An accepted deal for this show has no signed agreement."],
  ["deposit_unpaid", { depositMinor: 10000, invoices: [{ id: "i", totalMinor: 10000, paidMinor: 2500, status: "sent" }] }, [alex], 0, "Deposit not fully paid", "USD 75.00 of the deposit isn’t marked paid."],
  ["advance_missing", {}, [alex], 0, "No advance checklist yet", "The list of jobs to do before this show hasn’t been made."],
  ["advance_overdue", { tasks: [job("t")] }, [alex], 0, "Advance jobs are late", "1 job on the advance checklist is overdue."],
  ["advance_overdue", { tasks: [job("t"), job("u")] }, [alex], 0, "Advance jobs are late", "2 jobs on the advance checklist are overdue."],
  ["setlist_duration_incomplete", { setlist: { id: "s", items: [song("x", 240), song("y", null)] } }, [alex], 0, "Some songs have no length", "1 song has no length yet. The rest add up to 4:00, not counting breaks."],
  ["setlist_duration_incomplete", { setlist: { id: "s", items: [song("x", null), song("y", null)] } }, [alex], 0, "Some songs have no length", "2 songs have no length yet."],
  ["setlist_missing", {}, [alex], 0, "No setlist yet", "This show has no setlist."],
  ["setlist_missing", { setlist: { id: "s", items: [] } }, [alex], 0, "Setlist is empty", "The setlist for this show has no songs in it."],
  ["production_details_missing", {}, [alex], 0, "Stage needs not added yet", "There are no production notes, stage plot, input list or tech rider."]
];

for (const [code, changes, people, inactive, title, detail] of cases) {
  test(`readiness says ${code} in plain words: ${detail}`, () => {
    const gap = deterministicShowReadiness({ ...bare, ...changes }, people, now, inactive).gaps.find((row) => row.code === code);
    assert.ok(gap, `expected a ${code} step`);
    assert.deepEqual({ title: gap.title, detail: gap.detail }, { title, detail });
  });
}

test("a new readiness step needs its plain words in this file", () => {
  const source = readFileSync(new URL("../src/operations/event-readiness.ts", import.meta.url), "utf8");
  const codes = [...source.matchAll(/addGap\(\{ code: "([a-z_]+)"/g)].map((match) => match[1]);
  assert.equal(codes.length, source.match(/addGap\(\{/g).length);
  assert.deepEqual([...new Set(cases.map(([code]) => code))].sort(), [...codes].sort());
});

test("the line above the steps is plain too", () => {
  const full = {
    ...bare, title: "Harbor Night", startsAt: new Date("2027-02-20T02:00:00.000Z"), venueId: "v", contactId: "c", loadInAt: now, soundcheckAt: now, doorsAt: now, setAt: now,
    productionNotes: "Two amps", participants: answers(["a", "available"]), tasks: [{ ...job("t"), status: "done" }], setlist: { id: "s", items: [song("x", 240)] },
    deals: [{ id: "d", status: "accepted", offerAmountMinor: 100, agreements: [{ id: "g", status: "signed" }] }]
  };
  const headline = (event) => deterministicShowReadiness(event, [alex], now).headline;
  assert.equal(headline(full), "Harbor Night is show-ready. Nothing needs sorting out right now.");
  const upcoming = { ...job("u"), dueAt: new Date("2027-02-01T18:00:00.000Z") };
  assert.equal(headline({ ...full, tasks: [upcoming] }), "Harbor Night is show-ready. Nothing needs sorting out right now.", "a job that is not due yet is not called done");
  assert.equal(headline({ ...full, productionNotes: null }), "Harbor Night is coming together. 1 thing left to sort out.");
  assert.equal(headline({ ...full, productionNotes: null, contactId: null }), "Harbor Night is coming together. 2 things left to sort out.");
  assert.equal(headline({ ...full, participants: answers(["a", "unavailable"]) }), "Harbor Night isn’t ready: someone can’t play.");
  assert.equal(headline({ ...full, startsAt: null }), "Harbor Night isn’t ready: no show date yet.");
  assert.equal(headline(bare), "Saturday show is not show-ready yet. 11 things left to sort out.");
});

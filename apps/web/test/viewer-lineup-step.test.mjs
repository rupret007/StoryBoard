import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const operations = "../src/app/(app)/operations";
const imports = {
  "@storyboard/ui": { Badge: "span", SurfaceCard: "section", EmptyState: "div" },
  "next/navigation": { useRouter: () => ({}) },
  "@/lib/api": {}
};
const { OperationsClient } = loadWebModule(`${operations}/operations-client.tsx`, {
  imports: {
    ...imports,
    "./operations-show-control": loadWebModule(`${operations}/operations-show-control.tsx`, { imports }),
    "./time-off": { TimeOff: () => null },
    "./ledger-card": {}, "./settlement-sheet-card": {}, "./payouts-card": {}, "./advance-packet-card": {},
    "./settlement-row": {}, "./my-availability": {}, "./catalog-import-form": {}, "./setlist-builder": {}
  }
});
const { DayOfClient } = loadWebModule(`${operations}/events/[id]/day-of-client.tsx`, {
  imports: { ...imports, "../../merch-cards": {} }
});

const event = {
  id: "night", title: "Harbor Night", type: "gig", status: "confirmed", currency: "USD",
  startsAt: "2099-04-12T01:00:00.000Z", timezone: "America/Chicago", participants: [], tasks: []
};
const { deterministicShowReadiness } = loadWebModule("../../api/src/operations/event-readiness.ts");
const { deterministicEventDayOf } = loadWebModule("../../api/src/operations/event-day-of.ts");
const input = { ...event, startsAt: new Date(event.startsAt), schedule: [], deals: [], invoices: [] };
const now = new Date("2099-04-11T18:00:00.000Z");

function shows(accessState, members, readiness) {
  return renderToStaticMarkup(createElement(OperationsClient, {
    artistId: "band", accessState, eventsAvailable: true, readinessAvailable: true, bookingsAvailable: true,
    eventTimeZones: { defaultZone: event.timezone, choices: [] },
    setlistsAvailable: true, initialEvents: [event], initialReadiness: [readiness], initialSetlists: [],
    initialBookings: [], initialInvoices: [], initialSettlements: [], contacts: [], venues: [],
    members, focusEventId: event.id, focusField: "details"
  }));
}

function dayOfView(accessState, readiness, dayOf) {
  return renderToStaticMarkup(createElement(DayOfClient, {
    artistId: "band", accessState, showMerch: false,
    initialData: {
      event, activeMembers: [], readiness, dayOf,
      liveRun: { phase: "upcoming", set: { availability: "unassigned" }, wrapUp: { available: false } }
    }
  }));
}

const managerInstructions = /tap Reactivate|Open Band profile|Reactivate for|Add member|(?:Reactivate|Add people) on Band profile/i;

for (const { code, members, help } of [
  { code: "lineup_all_inactive", members: [{ id: "alex", name: "Alex", active: false }], help: /ask an owner or member to reactivate/i },
  { code: "no_active_lineup", members: [], help: /ask an owner or member to add/i }
]) {
  const readiness = deterministicShowReadiness(input, [], now, members.length);
  const dayOf = deterministicEventDayOf(input, readiness, [], now);
  const gap = readiness.gaps[0];

  test(`Shows asks a viewer to get lineup help for ${code}`, () => {
    assert.equal(gap.code, code);
    const html = shows("read_only", members, readiness);
    const next = html.match(/data-testid="ops-show-control-next">([^<]*)/u)?.[1];
    assert.doesNotMatch(next, /tap Reactivate/i);
    assert.match(next, help);
    assert.match(html, /data-testid="event-next-action-night">Next: Ask an owner or member/i);
    assert.match(html, /Recorded lineup availability.*Ask an owner or member/i);
    assert.doesNotMatch(html, managerInstructions);
    assert.doesNotMatch(html, /href="\/band(?:#band-members)?"/);
  });

  test(`the day-of lineup step asks a viewer to get help for ${code}`, () => {
    assert.equal(gap.code, code);
    const html = dayOfView("read_only", readiness, dayOf);
    assert.match(html, help);
    assert.ok(html.includes(`Highest gap: ${gap.title} - ${gap.detail}`));
    assert.doesNotMatch(html.replace(/<[^>]*>/g, " "), managerInstructions);
  });

  test(`owners and members still get the Band profile action for ${code}`, () => {
    const html = shows("manage", members, readiness);
    assert.ok(html.includes(gap.nextAction));
    assert.match(html, members.length ? /href="\/band#band-members">Reactivate on Band profile/ : /href="\/band#band-members">Add people on Band profile/);
    assert.ok(dayOfView("manage", readiness, dayOf).includes(gap.nextAction));
  });

  test(`Shows asks to refresh when lineup access is unavailable for ${code}`, () => {
    const html = shows("unavailable", members, readiness);
    assert.doesNotMatch(html, /ask an owner or member/i);
    assert.doesNotMatch(html, managerInstructions);
    assert.doesNotMatch(html, /href="\/band(?:#band-members)?"/);
    assert.match(html, /data-testid="ops-show-control-next">Refresh/i);
    assert.match(html, /data-testid="event-next-action-night">Next: Refresh/i);
  });

  test(`day-of asks to refresh when lineup access is unavailable for ${code}`, () => {
    const html = dayOfView("unavailable", readiness, dayOf);
    assert.doesNotMatch(html, /ask an owner or member/i);
    assert.doesNotMatch(html, managerInstructions);
    assert.match(html, /Refresh to check your access/i);
  });
}

test("a show with only advance jobs left names the next job on its card, and one with nothing open does not", () => {
  const at = new Date("2099-04-11T23:00:00.000Z");
  const full = {
    ...input, venueId: "v", contactId: "c", loadInAt: at, setAt: at, productionNotes: "Two amps",
    participants: [{ id: "p", bandMemberId: "a", response: "available" }],
    setlist: { id: "s", items: [{ id: "x", itemType: "song", song: { id: "x", title: "X", durationSeconds: 240 } }] },
    deals: [{ id: "d", status: "accepted", offerAmountMinor: 100, agreements: [{ id: "g", status: "signed" }] }]
  };
  const job = { id: "j", title: "Confirm van parking", ownerLabel: "Show advance", status: "todo", dueAt: new Date("2099-04-11T12:00:00.000Z") };
  const members = [{ id: "a", name: "Alex", active: true }];
  const card = (task) => shows("manage", members, deterministicShowReadiness({ ...full, tasks: [task] }, members, now));
  const open = card(job);
  assert.match(open, /data-testid="event-next-action-night">Next: Finish “Confirm van parking”\. It is due Sat, Apr 11\.</u);
  assert.match(open, /href="\/tasks\?view=all#band-task-list">Open tasks</);
  const done = card({ ...job, status: "done" });
  assert.doesNotMatch(done, /event-next-action-night/);
  assert.doesNotMatch(done, />Open tasks</);
});

import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { projectOpsLiveRun } from "@storyboard/shared";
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

function dayOfView(accessState, readiness, dayOf, shown = event, liveRun = { phase: "upcoming", set: { availability: "unassigned" }, wrapUp: { available: false } }) {
  return renderToStaticMarkup(createElement(DayOfClient, {
    artistId: "band", accessState, showMerch: false,
    initialData: {
      event: shown, activeMembers: [], readiness, dayOf, liveRun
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

const songs = [{ id: "one", song: { title: "Opener", durationSeconds: 180 } }, { id: "two", song: { title: "Closer", durationSeconds: 200 } }];
const fullShow = {
  ...input, venueId: "room", venue: { id: "room", name: "Harbor Room" }, loadInAt: new Date("2099-04-11T21:00:00.000Z"),
  soundcheckAt: new Date("2099-04-11T22:00:00.000Z"), doorsAt: new Date("2099-04-12T00:00:00.000Z"),
  setAt: new Date("2099-04-12T01:00:00.000Z"), curfewAt: new Date("2099-04-12T04:00:00.000Z"),
  contactId: "robin", productionNotes: "Two amps, one DI", guaranteeMinor: 40000,
  participants: [{ id: "p1", bandMemberId: "m1", response: "available" }],
  tasks: [{ id: "t1", title: "Confirm agreement", status: "done", dueAt: null, ownerLabel: "Show advance" }],
  deals: [{ id: "deal", status: "accepted", currency: "USD", offerAmountMinor: 40000, agreements: [{ id: "a1", status: "signed" }] }]
};

/** The real day-of page for one show, from the same rules the API uses. */
function dayOfFor(changes) {
  const setlist = "setlist" in changes ? changes.setlist : { id: "set", name: "Friday set", items: songs };
  const shown = { ...fullShow, ...changes, setlist, setlistId: setlist?.id ?? null };
  const readiness = deterministicShowReadiness(shown, [{ id: "m1" }], now);
  const html = dayOfView("manage", readiness, deterministicEventDayOf(shown, readiness, [{ id: "m1" }], now), {
    ...shown, participants: [], tasks: []
  }, { ...projectOpsLiveRun({ event: shown, setlist, now }), wrapUp: { available: false } });
  const start = html.indexOf('data-testid="ops-live-set"');
  return { readiness, html, runningOrder: html.slice(start, html.indexOf("</section></section>", start)) };
}

test("a finished show lists its songs without a current song or live buttons", () => {
  for (const status of ["completed", "cancelled"]) {
    for (const liveSetlistItemId of ["one", "two", null]) {
      const { runningOrder } = dayOfFor({ status, liveSetlistItemId });
      assert.match(runningOrder, /Opener.*Closer/);
      assert.doesNotMatch(runningOrder, /<button|>now<|>played<|Now: |line-through|Current and next song/, `${status} ${liveSetlistItemId}`);
    }
  }
  const live = dayOfFor({ status: "confirmed", liveSetlistItemId: "one" }).runningOrder;
  assert.match(live, />now</);
  assert.match(live, /<button[^>]*>Advance to (?:<!-- -->)?Closer/);
});

test("the day-of page names a missing setlist under Running order only", () => {
  for (const setlist of [null, { id: "set", name: "Friday set", items: [] }]) {
    const { readiness, html, runningOrder } = dayOfFor({ setlist });
    assert.equal(readiness.gaps.map((gap) => gap.code).join(), "setlist_missing");
    assert.match(runningOrder, /No setlist is assigned|has no recorded items/);
    assert.ok(!html.includes(readiness.gaps[0].detail));
    assert.doesNotMatch(html, /Highest gap: /);
  }
  const other = dayOfFor({ contactId: null });
  assert.ok(other.html.includes(`Highest gap: ${other.readiness.gaps[0].title} - ${other.readiness.gaps[0].detail}`));
});

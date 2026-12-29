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
    assert.ok(html.includes(`Sort out first: ${gap.title}. ${gap.detail}`));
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

test("Shows still names the unfinished deal when lineup and schedule steps fill the readiness box", () => {
  const finished = { id: "main", title: "Main stage", status: "accepted", offerAmountMinor: 62500, agreements: [{ id: "signed", status: "signed" }] };
  const unfinished = { id: "late", title: "Late set", status: "accepted", agreements: [] };
  for (const deals of [[finished, unfinished], [unfinished, finished]]) {
    const readiness = deterministicShowReadiness({ ...input, deals }, [], now);
    const html = shows("manage", [], readiness);
    const card = html.match(/<article id="event-night".*?<\/article>/s)?.[0];
    assert.ok(card);
    const steps = card.match(/<ul[^>]*>.*?<\/ul>/s)?.[0];
    assert.ok(steps);
    assert.ok(steps.includes(readiness.gaps[0].nextAction), "keep the highest priority step");
    assert.match(steps, /Add the fee for “Late set”/);
    assert.match(steps, /Check whether the agreement for “Late set” is signed/);
    assert.doesNotMatch(steps, /Main stage/);
  }
});

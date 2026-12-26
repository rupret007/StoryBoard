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
const inactive = {
  code: "lineup_all_inactive", title: "Everyone is inactive", severity: "high",
  nextAction: "Open Band profile and tap Reactivate for each person who plays."
};
const empty = {
  code: "no_active_lineup", title: "No people recorded", severity: "high",
  nextAction: "Open Band profile and add each person who plays."
};
const readiness = (gap) => ({
  eventId: event.id, status: "blocked", score: 30, confidenceLabel: "low", categories: [], gaps: [gap], nextAction: gap.nextAction
});

function shows(accessState, gap) {
  return renderToStaticMarkup(createElement(OperationsClient, {
    artistId: "band", accessState, eventsAvailable: true, readinessAvailable: true, bookingsAvailable: true,
    eventTimeZones: { defaultZone: event.timezone, choices: [] },
    setlistsAvailable: true, initialEvents: [event], initialReadiness: [readiness(gap)], initialSetlists: [],
    initialBookings: [], initialInvoices: [], initialSettlements: [], contacts: [], venues: [],
    members: gap === inactive ? [{ id: "alex", name: "Alex", active: false }] : [],
    focusEventId: event.id, focusField: "details"
  }));
}

for (const gap of [inactive, empty]) {
  test(`Shows asks a viewer to get lineup help for "${gap.title}"`, () => {
    const html = shows("read_only", gap);
    const next = html.match(/data-testid="ops-show-control-next">([^<]*)/u)?.[1];
    assert.doesNotMatch(next, /tap Reactivate/i);
    assert.match(next, /ask an owner or member/i);
    assert.match(next, gap === inactive ? /reactivate/i : /add/i);
    assert.match(html, /data-testid="event-next-action-night">Next: Ask an owner or member/i);
    assert.match(html, /Recorded lineup availability.*Ask an owner or member/i);
    assert.doesNotMatch(html, /tap Reactivate|Add member|Open Band profile and add|(?:Reactivate|Add people) on Band profile/i);
  });
}

test("owners and members still get the Band profile action for their lineup", () => {
  for (const gap of [inactive, empty]) {
    const html = shows("manage", gap);
    assert.ok(html.includes(gap.nextAction));
    assert.match(html, gap === inactive ? /href="\/band">Reactivate on Band profile/ : /href="\/band">Add people on Band profile/);
  }
});

test("the day-of lineup step also asks a viewer to get help", () => {
  const html = renderToStaticMarkup(createElement(DayOfClient, {
    artistId: "band", accessState: "read_only", showMerch: false,
    initialData: {
      event, activeMembers: [], readiness: readiness(inactive),
      dayOf: { timeline: [], nextAction: inactive.nextAction, observedAt: event.startsAt },
      liveRun: { phase: "upcoming", set: { availability: "unassigned" }, wrapUp: { available: false } }
    }
  }));
  assert.doesNotMatch(html.replace(/<[^>]*>/g, " "), /tap Reactivate/i);
  assert.match(html, /ask an owner or member/i);
});

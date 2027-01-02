import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const operations = "../src/app/(app)/operations";
const imports = {
  "@storyboard/ui": { Badge: "span", SurfaceCard: "section", EmptyState: "div" },
  "next/navigation": { useRouter: () => ({}) }
};
const clientImports = {
  ...imports,
  "./operations-show-control": loadWebModule(`${operations}/operations-show-control.tsx`, { imports }),
  "./time-off": { TimeOff: () => null },
  "./ledger-card": {}, "./settlement-sheet-card": {}, "./payouts-card": {}, "./advance-packet-card": {},
  "./settlement-row": {}, "./my-availability": {}, "./catalog-import-form": {}, "./setlist-builder": {}
};
const { OperationsClient } = loadWebModule(`${operations}/operations-client.tsx`, { imports: clientImports });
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

test("Shows leads with the show and keeps the pitch notice in stage review", () => {
  const html = shows("read_only", [], deterministicShowReadiness(input, [], now, 0));
  const copy = html.replace(/<[^>]*>/g, " ");
  assert.doesNotMatch(copy, /why this action is first|evidence, not extra action choices/i);
  assert.match(copy, /Harbor Night/);
  assert.doesNotMatch(copy, /BandDuder will not send a pitch|a person still books|One clear next move|Current records|empty queue/i);
});

const managerInstructions = /tap Reactivate|Open Band profile|Reactivate for|Add member|(?:Reactivate|Add people) on Band profile/i;

for (const { code, members, help } of [
  { code: "lineup_all_inactive", members: [{ id: "alex", name: "Alex", active: false }], help: /ask an Admin or Manager to reactivate/i },
  { code: "no_active_lineup", members: [], help: /ask an Admin or Manager to add/i }
]) {
  const readiness = deterministicShowReadiness(input, [], now, members.length);
  const dayOf = deterministicEventDayOf(input, readiness, [], now);
  const gap = readiness.gaps[0];

  test(`Shows asks a viewer to get lineup help for ${code}`, () => {
    assert.equal(gap.code, code);
    const html = shows("read_only", members, readiness);
    assert.doesNotMatch(html.replace(/<[^>]*>/g, " "), /\b(member|owner)\b/i);
    assert.match(html, /an Admin or Manager must make changes/i);
    const next = html.match(/data-testid="ops-show-control-next">([^<]*)/u)?.[1];
    assert.doesNotMatch(next, /tap Reactivate/i);
    assert.match(next, help);
    assert.match(html, /data-testid="event-next-action-night">Next: Ask an Admin or Manager/i);
    assert.match(html, /Recorded lineup availability.*Ask an Admin or Manager/i);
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
    assert.doesNotMatch(html, /ask an (?:owner or member|Admin or Manager)/i);
    assert.doesNotMatch(html, managerInstructions);
    assert.doesNotMatch(html, /href="\/band(?:#band-members)?"/);
    assert.match(html, /data-testid="ops-show-control-next">Refresh/i);
    assert.match(html, /data-testid="event-next-action-night">Next: Refresh/i);
  });

  test(`day-of asks to refresh when lineup access is unavailable for ${code}`, () => {
    const html = dayOfView("unavailable", readiness, dayOf);
    assert.doesNotMatch(html, /ask an (?:owner or member|Admin or Manager)/i);
    assert.doesNotMatch(html, managerInstructions);
    assert.match(html, /Refresh to check your access/i);
  });
}

test("a save blocked before the request explains access beside Add event", async () => {
  const screen = mountComponent(() => {
    const workspace = Client({
      artistId: "band", accessState: "unavailable", members: [], initialEvents: [],
      initialReadiness: [], eventsAvailable: true, eventTimeZones: { defaultZone: "UTC", choices: [] }
    });
    assert.equal(elements(workspace).find(node => node.type === "fieldset").props.disabled, true);
    const events = elements(workspace).find(node => node.type.name === "Events");
    return events.type(events.props);
  });
  const { OperationsClient: Client } = loadWebModule(`${operations}/operations-client.tsx`, {
    imports: {
      ...clientImports,
      react: { useState: screen.useState, useEffect() {}, useTransition: () => [false, () => {}] }
    }
  });
  // Exercise the local guard even though the fieldset also blocks normal clicks.
  const form = elements(screen.render()).find(node => node.type === "form");
  await form.props.onSubmit({ preventDefault() {} });
  const alert = elements(screen.render()).find(node => node.props.role === "alert");
  assert.match(alert?.props.children, /verify Admin or Manager access/);
  assert.doesNotMatch(alert.props.children, /connection|confirm the save/i);
});

test("Shows displays the advance job from readiness when there is no lineup or other gap", () => {
  const readiness = {
    eventId: event.id, status: "attention", score: 81, confidenceLabel: "high",
    headline: "Harbor Night is coming together. 2 advance jobs are still open, and none are late.",
    gaps: [], categories: [], nextAction: "Confirm guest list (due Fri, Feb 5)."
  };
  const html = shows("manage", [{ id: "alex", name: "Alex", active: true }], readiness);
  assert.ok(html.includes(`data-testid="event-next-action-night">Next: ${readiness.nextAction}`));
});

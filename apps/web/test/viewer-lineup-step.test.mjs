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

function dayOfView(accessState, readiness, dayOf, availability = "unassigned", shown = event, live = {}) {
  return renderToStaticMarkup(createElement(DayOfClient, {
    artistId: "band", accessState, showMerch: false,
    initialData: {
      event: shown, activeMembers: [], readiness, dayOf,
      liveRun: { phase: "upcoming", set: { availability }, wrapUp: { available: false }, ...live }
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

test("the day-of page offers one Attach a setlist button and says nothing BandDuder will not do", () => {
  const readiness = deterministicShowReadiness(input, [], now, 0);
  const dayOf = deterministicEventDayOf(input, readiness, [], now);
  assert.ok(readiness.gaps.some((gap) => gap.code === "setlist_missing"));
  for (const accessState of ["manage", "read_only", "unavailable"]) {
    for (const availability of ["unassigned", "missing_record", "empty"]) {
      const setlist = availability === "empty" ? { id: "set", name: "Friday set", items: [] } : null;
      const html = dayOfView(accessState, readiness, dayOf, availability, { ...event, setlist });
      assert.equal(html.match(/>Attach a setlist</g)?.length, 1, `${accessState} ${availability}`);
      assert.match(html, /focus=setlist"[^>]*>Attach a setlist</);
      assert.doesNotMatch(html, /BandDuder will not|substitut|invent/i);
      // The running order already says the setlist is missing; the Setlist card is only for a real one.
      assert.equal(/<h2[^>]*>Setlist<\/h2>/.test(html), Boolean(setlist), `${accessState} ${availability}`);
      assert.doesNotMatch(html, /No setlist yet/);
    }
  }
  assert.match(dayOfView("manage", readiness, dayOf), /This show has no setlist yet\./);
});

test("the day-of running order leads with the current and next song in every state of the night", () => {
  const readiness = deterministicShowReadiness(input, [], now, 0);
  const items = [{ id: "one", itemType: "song", song: { title: "Opener" } }, { id: "two", itemType: "song", song: { title: "Closer" } }];
  const setlist = { id: "set", name: "Friday set", items };
  const during = new Date("2099-04-12T02:00:00.000Z");
  const view = (shown, at = during) => {
    const full = { ...event, setlistId: "set", ...shown };
    return dayOfView("manage", readiness, deterministicEventDayOf(input, readiness, [], at), "ok", { ...full, setlist }, projectOpsLiveRun({ event: full, setlist, now: at }));
  };
  const panel = (html) => html.split('data-testid="ops-live-set"')[1].split("</section>")[0];
  const notStarted = view({ liveSetlistItemId: null });
  const first = view({ liveSetlistItemId: "one" });
  const last = view({ liveSetlistItemId: "two" });
  const saved = view({ liveSetlistItemId: "two", attendance: 90 });
  const closed = view({ status: "completed", attendance: 90 });
  const rehearsal = view({ type: "rehearsal" });

  assert.match(panel(notStarted), /Start (?:<!-- -->)?Opener/);
  assert.doesNotMatch(panel(notStarted), />Now: /);
  assert.match(panel(first), /Now: (?:<!-- -->)?Opener<.*Next: (?:<!-- -->)?Closer<.*Advance to (?:<!-- -->)?Closer/);
  assert.match(panel(last), /Now: (?:<!-- -->)?Closer<.*That’s the last song on the setlist\./);
  assert.doesNotMatch(panel(last), />Next: /);
  assert.match(saved, /data-testid="ops-live-wrap-recorded">Show notes saved\./);
  for (const html of [notStarted, first, last, saved, closed, rehearsal, view({ timezone: null })]) {
    assert.doesNotMatch(html, /BandDuder will not|recorded cursor|invent|assumed live/i);
  }
});

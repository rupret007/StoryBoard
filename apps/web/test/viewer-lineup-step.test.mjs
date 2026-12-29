import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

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

test("the run of show gives the date, not hundreds of hours, for a show days away", () => {
  const readiness = deterministicShowReadiness(input, [], now, 0);
  const inHours = (hours) => {
    const startsAt = new Date(now.getTime() + hours * 3_600_000);
    const far = { ...input, startsAt, schedule: [{ id: "van", title: "Van call", startsAt, endsAt: null, location: null, notes: null }] };
    return dayOfView("manage", readiness, deterministicEventDayOf(far, readiness, [], now));
  };
  assert.match(inHours(45 * 24 + 2), />Tue, May 26</);
  assert.match(inHours(71), />Tue, Apr 14</);
  assert.match(inHours(3), />in 3h 0m</);
  const soon = inHours(3);
  assert.ok(soon.indexOf("Next: Van call today") < soon.indexOf("Show readiness"), "the status comes before the score");
  assert.match(inHours(-72), />Wed, Apr 8</);
});

test("a show that has started or ended no longer asks for what was missing beforehand", () => {
  const startsAt = new Date(now.getTime() - 24 * 3_600_000);
  const page = (changes, phase) => {
    const shown = { ...input, startsAt, endsAt: null, ...changes };
    const readiness = deterministicShowReadiness(shown, [], now, 0);
    assert.ok(readiness.gaps.some((gap) => gap.severity === "high"));
    return renderToStaticMarkup(createElement(DayOfClient, {
      artistId: "band", accessState: "manage", showMerch: false,
      initialData: {
        event: { ...event, startsAt: startsAt.toISOString() }, activeMembers: [], readiness, dayOf: deterministicEventDayOf(shown, readiness, [], now),
        liveRun: {
          phase, endsAt: shown.endsAt?.toISOString() ?? null, set: { availability: "unassigned" },
          wrapUp: { available: true, recorded: true, reason: "Record attendance, money, and lessons from this show.", nextAction: null }
        }
      }
    }));
  };
  const ended = page({ endsAt: new Date(startsAt.getTime() + 3 * 3_600_000) }, "overdue");
  assert.match(ended, /This show has ended\./);
  assert.match(ended, /If you have not yet, save what the show paid/);
  assert.match(ended, /end time has passed, but it isn’t marked completed yet/);
  assert.doesNotMatch(ended, /no end time|without a recorded end|Sort out first|Show readiness/);
  const closed = page({ status: "completed" }, "completed");
  assert.match(closed, /This show is finished\./);
  assert.doesNotMatch(closed, /Sort out first|Show readiness/);
  const open = page({}, "overdue");
  assert.match(open, /has no end time, so it is still open/);
  assert.match(open, /If it is over, mark it completed and save what the show paid/);
  assert.doesNotMatch(ended + closed + open, /Also missing/);
  for (const html of [ended, closed]) {
    assert.match(html, /After the show/);
    assert.doesNotMatch(html, /Promote this show/);
    assert.doesNotMatch(html, /Attach a setlist|Running order|no setlist|BandDuder will not/i);
  }
  assert.ok(open.indexOf("Running order") < open.indexOf("After the show"), "a show that may still be on keeps its set first");
  assert.doesNotMatch(open, /BandDuder will not/);
});

test("an upcoming show without songs asks for them once", () => {
  const readiness = deterministicShowReadiness(input, [], now, 0);
  const dayOf = deterministicEventDayOf(input, readiness, [], now);
  const page = (availability, setlist) => renderToStaticMarkup(createElement(DayOfClient, {
    artistId: "band", accessState: "manage", showMerch: false,
    initialData: {
      event: { ...event, setlist }, activeMembers: [], readiness, dayOf,
      liveRun: { phase: "upcoming", set: { availability }, wrapUp: { available: false } }
    }
  }));
  const none = page("unassigned", null);
  assert.equal(none.match(/Attach a setlist/g)?.length, 1);
  assert.doesNotMatch(none, />Setlist</);
  const empty = page("empty", { id: "set", name: "Friday set", items: [] });
  assert.equal(empty.match(/has no songs/g)?.length, 1);
  assert.match(empty, />Add songs</);
  assert.doesNotMatch(empty, />Setlist<|Attach a setlist/);
});

test("when the end time passes, unsaved after-show notes stay and a set still being played stays on top", () => {
  let mounted;
  const { DayOfClient: Page } = loadWebModule(`${operations}/events/[id]/day-of-client.tsx`, {
    imports: { ...imports, "../../merch-cards": {}, react: { useState: (value) => mounted.useState(value), useEffect: () => {} } }
  });
  const startsAt = new Date(now.getTime() - 3 * 3_600_000), endsAt = new Date(now.getTime());
  const render = (minutesPastEnd, set) => {
    const at = new Date(now.getTime() + minutesPastEnd * 60_000);
    const shown = { ...input, startsAt, endsAt };
    const readiness = deterministicShowReadiness(shown, [], at, 0);
    mounted = mountComponent(Page);
    const tree = mounted.render({ artistId: "band", accessState: "manage", showMerch: false, merch: null, initialData: {
      event: { ...event, startsAt: startsAt.toISOString() }, activeMembers: [], readiness, dayOf: deterministicEventDayOf(shown, readiness, [], at),
      liveRun: { phase: "live", endsAt: endsAt.toISOString(), set: { availability: "ok", items: [], ...set }, wrapUp: { available: true } }
    } });
    const siblings = elements(tree).find((node) => node.type === "fieldset").props.children;
    const names = siblings.map((node) => node?.type?.name);
    return { wrap: siblings[names.indexOf("LiveWrapPanel")], notesFirst: names.indexOf("LiveWrapPanel") < names.indexOf("LiveSetPanel") };
  };
  const before = render(-5), after = render(5);
  assert.equal(before.notesFirst, false);
  assert.equal(after.notesFirst, true);
  // React keeps a moved element, and what was typed in it, only when it has the same key.
  assert.ok(before.wrap.key);
  assert.equal(before.wrap.key, after.wrap.key);
  assert.equal(render(5, { currentItemId: "song" }).notesFirst, false);
});

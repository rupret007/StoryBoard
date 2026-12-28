import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const source = readFileSync(new URL("../src/app/(app)/operations/operations-show-control.tsx", import.meta.url), "utf8");

test("Shows omits the preamble above the Show, Set and Booking cards", () => {
  const copy = source.replaceAll("&apos;", "'").replace(/\s+/g, " ");
  assert.ok(!/>\s*what's recorded\s*</i.test(copy), "Unexpected What's recorded heading");
  assert.ok(!/why this action is first/i.test(copy), "Unexpected action heading");
  assert.ok(!/show, set, and booking records support the priority above/i.test(copy), "Unexpected priority explanation");
  assert.ok(!/these cards are evidence, not extra action choices/i.test(copy), "Unexpected card explanation");
});

test("Booking has no standalone pitch disclaimer before the record", () => {
  const card = source.match(/>Booking<\/p>(.*?)<\/SurfaceCard>/s)?.[1];
  assert.ok(card, "Expected the Booking card");
  const title = card.indexOf("{control.booking.title}");
  assert.ok(title >= 0, "Expected the booking title");
  assert.doesNotMatch(card.slice(0, title), /NO_AUTO_PITCH_COPY|BandDuder will not send a pitch/i);
});

const { OperationsShowControl } = loadWebModule("../src/app/(app)/operations/operations-show-control.tsx", {
  globals: { URL },
  imports: { "@storyboard/ui": { Badge: "span", SurfaceCard: "article" } }
});

function shows(overrides = {}) {
  const html = renderToStaticMarkup(OperationsShowControl({
    accessState: "manage", eventsAvailable: true, readinessAvailable: true, setlistsAvailable: true,
    bookingsAvailable: true, events: [], readiness: [], setlists: [], bookings: [], invoices: [], settlements: [],
    ...overrides
  }));
  const copy = html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;|’/g, "'").replace(/\s+/g, " ");
  assert.doesNotMatch(copy, /what's recorded|why this action is first|evidence, not extra action choices/i);
  assert.equal(html.match(/data-testid="ops-show-control-primary"/g)?.length, 1);
  return html;
}

test("Shows has one compact prompt and one step without a gig, including a booking on hold", () => {
  const hold = {
    id: "hold", stage: "hold", title: "Friday night residency",
    venue: { name: "The Lantern Room" }, targetDate: "2099-01-16T12:00:00Z"
  };
  for (const bookings of [[], [{ id: "other", stage: "target", title: "Another venue" }, hold]]) {
    const html = shows({ bookings });
    assert.equal(html.match(/<article\b/g)?.length, 1, "Do not stack empty Show and Set cards");
    assert.doesNotMatch(html, /Waiting for a show|Record the next gig first|>Set</i);
    assert.match(html, /<h2[^>]*>No upcoming shows<\/h2>/);
    assert.equal(html.match(/<(?:button|a)\b/g)?.length, 1);
    if (bookings.length) {
      assert.match(html, /On hold.*Friday night residency.*The Lantern Room.*Jan 16, 2099.*href="\/booking\?opportunity=hold#opportunity-hold".*Open booking hold/s);
      assert.equal(html.match(/Friday night residency/g)?.length, 1);
    } else {
      assert.match(html, /<button[^>]*>Add an event<\/button>/);
    }
  }
});

test("Shows leads with the selected gig, venue and local date before the action", () => {
  const gig = {
    id: "gig", type: "gig", status: "confirmed", title: "Winter kickoff", venue: { name: "The Lantern Room" },
    startsAt: "2099-01-17T02:00:00Z", timezone: "America/Chicago"
  };
  const html = shows({ events: [gig] });
  assert.match(html, /confirmed.*<h2[^>]*>Winter kickoff<\/h2>.*The Lantern Room.*Jan 16, 2099, 8:00 PM CST.*ops-show-control-primary/s);
  assert.match(html, /href="\/operations\/events\/gig"[^>]*>Open day-of view<\/a>/);
});

test("Shows gives the after-show step in plain words, without a disclaimer", () => {
  const past = {
    id: "gig", type: "gig", status: "confirmed", title: "Winter kickoff", venue: { name: "The Lantern Room" },
    startsAt: "2020-01-17T02:00:00Z", endsAt: "2020-01-17T05:00:00Z", timezone: "America/Chicago"
  };
  const saved = { ...past, attendance: 90 };
  const cases = [
    [past, "manage", /Add attendance, money, lessons and how it went with the venue\./, /Open after-show wrap-up/],
    [past, "read_only", /An owner or member can add attendance, money, lessons and how it went with the venue\./, /Open after-show wrap-up/],
    [saved, "manage", /Next, draft the settlement\. You check the numbers before it is final\./, /Open draft settlement/],
    [{ ...saved, settlement: { id: "s", status: "draft" } }, "manage", /Check the draft settlement, then finalize it\. That locks this show’s expenses\./, /Open draft settlement/],
    [{ ...saved, settlement: { id: "s", status: "finalized" } }, "manage", /The settlement is final\. Mark the show completed when you are ready\./, /Review recorded wrap-up/],
    [saved, "read_only", /An owner or member can draft the settlement next\./, /Open draft settlement/],
    [{ ...saved, settlement: { id: "s", status: "draft" } }, "read_only", /An owner or member can check the draft settlement and finalize it\./, /Open draft settlement/],
    [{ ...saved, settlement: { id: "s", status: "finalized" } }, "read_only", /The settlement is final\. An owner or member can mark the show completed\./, /Review recorded wrap-up/]
  ];
  for (const [event, accessState, step, button] of cases) {
    const html = shows({ events: [event], accessState });
    assert.match(html.match(/data-testid="ops-show-control-next">([^<]*)/)?.[1] ?? "", step);
    assert.match(html, button);
    assert.doesNotMatch(html, /BandDuder will not|recorded show window|relationship outcome/i);
    assert.equal(html.match(/Winter kickoff/g)?.length, 1, "The step does not repeat the show name in the heading");
  }
});

test("a draft settlement for another show keeps that show's name", () => {
  const next = { id: "gig", type: "gig", status: "confirmed", title: "Winter kickoff", startsAt: "2099-01-17T02:00:00Z" };
  const html = shows({ events: [next], settlements: [{ id: "s", status: "draft", event: { id: "old", title: "Autumn closer" } }] });
  assert.match(html, /ops-show-control-next">[^<]*Autumn closer/);
});

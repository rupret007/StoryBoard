import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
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
  const title = "The Lantern Room — Glass Harbor";
  const bookings = [{ id: "pitch", stage: "offer", title, venue: { name: "The Lantern Room" }, targetDate: "2027-03-12" }];
  const gig = { id: "live", type: "gig", status: "confirmed", title: "Live session",
    startsAt: "2020-01-01T00:00:00Z", endsAt: "2099-01-01T00:00:00Z" };
  for (const events of [[], [gig]]) {
    const html = shows({ bookings, events });
    const card = html.match(/<section aria-label="Booking"[^>]*>(.*?)<\/section>/)?.[1];
    assert.ok(card, "Expected a named Booking region");
    assert.ok(card.replace(/<[^>]+>/g, "").trim().startsWith(title), "The pitch must be the first text on the Booking card");
    const beforeTitle = html.indexOf(title);
    assert.ok(beforeTitle >= 0, "Expected the booking title");
    assert.equal(html.match(/The Lantern Room/g)?.length, 1, "The title already names the venue");
    assert.doesNotMatch(html.slice(0, beforeTitle), /NO_AUTO_PITCH_COPY|will not send a pitch|a person still books/i);
    if (events.length) {
      assert.match(html.slice(beforeTitle), /Offer.*Mar 12, 2027.*Review terms with the venue/);
    } else {
      assert.match(html.slice(beforeTitle), /Offer.*Mar 12, 2027.*href="\/booking\?opportunity=pitch#opportunity-pitch".*Review offer/);
    }
  }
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
    assert.equal(html.match(/No upcoming shows/g)?.length, 1);
    assert.doesNotMatch(html, /will not send a pitch|a person still books|will not invent|One clear next move|Do this next/i);
    assert.equal(html.match(/<(?:button|a)\b/g)?.length, 1);
    if (bookings.length) {
      assert.match(html, /<h2[^>]*>Friday night residency<.*The Lantern Room.*On hold.*Jan 16, 2099.*href="\/booking\?opportunity=hold#opportunity-hold".*Review and confirm show.*No upcoming shows/s);
      assert.equal(html.match(/Friday night residency/g)?.length, 1);
    } else {
      assert.match(html, /<h2[^>]*>No upcoming shows<\/h2>/);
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

test("only a finalized settlement is called final after a show", () => {
  const past = {
    id: "gig", type: "gig", status: "confirmed", title: "Winter kickoff", attendance: 90,
    startsAt: "2020-01-17T02:00:00Z", endsAt: "2020-01-17T05:00:00Z", timezone: "America/Chicago"
  };
  const pitch = { id: "pitch", stage: "offer", title: "The Lantern Room", targetDate: "2099-03-12" };
  const lead = (status, extra = {}, separate = false) => {
    const settlement = { id: "s", status };
    const html = shows(separate
      ? { events: [past], settlements: [{ ...settlement, event: { id: "gig", title: past.title } }], ...extra }
      : { events: [{ ...past, settlement }], ...extra });
    return { html, step: html.match(/data-testid="ops-show-control-next">([^<]*)/)?.[1] ?? "" };
  };
  for (const separate of [false, true]) {
    for (const accessState of ["manage", "read_only"]) {
      for (const bookings of [[], [pitch]]) {
        const ready = lead("ready", { accessState, bookings }, separate);
        assert.match(ready.step, /finaliz/i);
        assert.doesNotMatch(ready.step, /settlement is final|final settlement|show completed/i);
        assert.match(ready.html, /Open draft settlement/);

        const voided = lead("voided", { accessState, bookings }, separate);
        assert.match(voided.step, /^The settlement was voided\./);
        assert.doesNotMatch(voided.step, /settlement is final|final settlement/i);
        assert.match(voided.html, /Review recorded wrap-up/);

        assert.match(lead("finalized", { accessState, bookings }, separate).step, /settlement is final|final settlement/i);
      }
    }
  }
});

test("a draft settlement for another show keeps that show's name", () => {
  const next = { id: "gig", type: "gig", status: "confirmed", title: "Winter kickoff", startsAt: "2099-01-17T02:00:00Z" };
  const html = shows({ events: [next], settlements: [{ id: "s", status: "draft", event: { id: "old", title: "Autumn closer" } }] });
  assert.match(html, /ops-show-control-next">[^<]*Autumn closer/);
});

test("a booked date without a start time opens its linked show instead of adding another", () => {
  const booking = { id: "pitch", title: "Maple Room", stage: "confirmed", targetDate: "2099-09-11", event: { id: "gig" } };
  const event = { id: "gig", title: "Maple Room", type: "gig", status: "confirmed", startsAt: null };
  const html = shows({ bookings: [booking], events: [event] });
  assert.match(html, /<h2[^>]*>Maple Room<.*Booked.*Sep 11, 2099.*Add start time/);
  assert.doesNotMatch(html, /No upcoming shows|Add an event|Nothing needs attention/);
  const viewer = shows({ bookings: [booking], events: [event], accessState: "read_only" });
  assert.match(viewer, /Maple Room.*Booked.*href="\/operations\/events\/gig".*View show/);
  assert.doesNotMatch(viewer, /Add start time|Add an event/);
  for (const row of [{ ...event, id: "unrelated" }, { ...event, status: "cancelled" }]) {
    assert.doesNotMatch(shows({ bookings: [booking], events: [row] }), /Add start time/);
  }
});

test("an open pitch keeps its action without hiding a booked date that still needs a time", () => {
  const booking = { id: "booked", title: "Maple Room", stage: "confirmed", targetDate: "2099-09-11",
    event: { id: "gig", status: "confirmed" } };
  const events = [{ ...booking.event, title: booking.title, type: "gig", startsAt: null }];
  const open = { id: "other", title: "Open pitch", stage: "target" };
  const html = shows({ bookings: [open, booking], events });
  assert.match(html, /Open pitch.*View booking.*Maple Room.*Booked.*Sep 11, 2099.*Start time not set.*<button[^>]*sb-btn-secondary[^>]*>Add start time<\/button>/);
  const viewer = shows({ bookings: [open, booking], events, accessState: "read_only" });
  assert.match(viewer, /Maple Room.*Start time not set/);
  assert.doesNotMatch(viewer, /Add start time/);
  assert.doesNotMatch(html, /No upcoming shows|Add an event/);
  assert.match(shows({ bookings: [booking], events, hideWhenEmpty: true }), /Maple Room.*Add start time/);
});

test("a room parked under Maybe later is named below the empty show prompt", () => {
  const parked = { id: "later", title: "Maple Room", stage: "nurture", targetDate: "2099-09-11" };
  const html = shows({ bookings: [parked] });
  const [prompt, below] = html.split('data-testid="ops-show-control-posture"');
  assert.match(prompt, /<h2[^>]*>No upcoming shows<\/h2>.*Add an event/);
  assert.match(below, /Maple Room.*Maybe later.*Sep 11, 2099.*href="\/booking\?opportunity=later#opportunity-later"[^>]*>View booking</);
  assert.match(shows({ bookings: [{ ...parked, venue: { name: "Maple Room" } }] }),
    /href="\/venues"[^>]*>Check when the venue wants to hear from you again</);
  const open = { id: "open", title: "Open pitch", stage: "target" };
  assert.doesNotMatch(shows({ bookings: [parked, open] }), /Maple Room/, "Open work leads");
  assert.doesNotMatch(shows({ bookings: [{ ...parked, stage: "closed" }] }), /Maple Room/);
});

test("Shows links manual pitches to their card and campaign pitches to their recipient", () => {
  for (const stage of ["outreach", "conversation"]) {
    const pitch = { id: "manual", stage, title: "Maple Room", campaignRecipients: [] };
    const html = shows({ bookings: [pitch] });
    assert.match(html, /Maple Room.*href="\/booking\?opportunity=manual#opportunity-manual".*View booking/);
    assert.doesNotMatch(html, /Campaigns|booking-inbox|tab=replies/);
  }
  const linked = { id: "linked", stage: "outreach", title: "Maple Room", campaignRecipients: [{ id: "contact" }] };
  assert.match(shows({ bookings: [linked] }), /tab=campaigns#campaign-recipient-contact.*Check the pitch in Campaigns/);
});

test("when the next step is reviewing an offer, its date and button precede the scheduled gig", () => {
  const events = [{ id: "gig", type: "gig", status: "confirmed", title: "Spring kickoff",
    venue: { name: "Maple Room" }, startsAt: "2099-02-20T02:00:00Z", timezone: "America/Chicago" }];
  const bookings = [{ id: "pitch", stage: "offer", title: "The Lantern Room", targetDate: "2099-03-12" }];
  for (const readiness of [[], [{ eventId: "gig", status: "ready", score: 100, gaps: [] }]]) {
    const html = shows({ events, bookings, readiness });
    const [action, details] = html.split('data-testid="ops-show-control-posture"');
    assert.match(action, /<h2 id="ops-show-control-heading"[^>]*>The Lantern Room<.*Offer.*Mar 12, 2099.*href="\/booking\?opportunity=pitch#opportunity-pitch".*Review offer/);
    assert.doesNotMatch(action, /Spring kickoff|Maple Room|Feb 19|will not send a pitch|a person still books/i);
    assert.match(details, /Next show.*confirmed.*Spring kickoff.*Maple Room.*Feb 19, 2099, 8:00 PM CST/);
    assert.match(details, readiness.length ? /Show readiness 100\/100/ : /No readiness check on file/);
    assert.doesNotMatch(html, /No upcoming shows|Nothing needs attention/);
    assert.equal(html.match(/The Lantern Room/g)?.length, 1);
  }
});

test("after-show work keeps its action without putting a disclaimer above the open offer", () => {
  const gig = { id: "past", type: "gig", status: "confirmed", title: "Summer kickoff",
    startsAt: "2020-06-01T20:00:00Z", timezone: "America/Chicago" };
  const bookings = [{ id: "pitch", stage: "offer", title: "The Lantern Room", targetDate: "2099-03-12" }];
  for (const [wrapUp, action] of [
    [{}, "Open after-show wrap-up"],
    [{ attendance: 80 }, "Open draft settlement"],
    [{ attendance: 80, settlement: { id: "bill", status: "draft" } }, "Open draft settlement"],
    [{ attendance: 80, settlement: { id: "bill", status: "finalized" } }, "Review recorded wrap-up"]
  ]) {
    const html = shows({ events: [{ ...gig, ...wrapUp }], bookings });
    const [lead, offer] = html.split('aria-label="Booking"');
    if (wrapUp.attendance) assert.match(lead, /Show notes saved/);
    assert.doesNotMatch(lead, /facts are recorded/i);
    assert.match(lead, /Summer kickoff.*Jun 1, 2020/);
    assert.ok(lead.includes(action));
    assert.doesNotMatch(lead, /will not|recorded show window|when you are ready/i);
    assert.match(offer, /The Lantern Room.*Offer.*Mar 12, 2099.*Review terms with the venue/);
  }
});

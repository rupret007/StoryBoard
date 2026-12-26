import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const hold = { id: "hold", title: "Example Hall — Friday", stage: "hold", targetDate: "2099-06-01T00:00:00Z" };
const target = { id: "lead", title: "Club pitch", stage: "target", targetDate: null };
const ui = { Badge: "span", SurfaceCard: ({ children }) => createElement("section", null, children), PageHeader: ({ description }) => description };
const { OperationsShowControl } = loadWebModule("../src/app/(app)/operations/operations-show-control.tsx", {
  imports: { "@storyboard/ui": ui }, globals: { URL }
});

function shows(invoices = [], events = []) {
  return renderToStaticMarkup(createElement(OperationsShowControl, {
    accessState: "manage", eventsAvailable: true, setlistsAvailable: true, readinessAvailable: true,
    bookingsAvailable: true, bookings: [target, hold], events, readiness: [], setlists: [], settlements: [], invoices
  }));
}

function checkBooking(html) {
  const name = html.indexOf(hold.title);
  assert.ok(name >= 0, "the active booking is named");
  assert.doesNotMatch(html.slice(0, name), /will not send a pitch|a person still books/i);
  assert.doesNotMatch(html, /what(?:'|&#x27;)s recorded|evidence, not extra action choices/i);
  assert.match(html.slice(name), /On hold.*Jun 1, 2099.*venue/s);
}

test("the Booking card on Shows puts the pitch before any no-send note, even when a payment comes first", () => {
  const html = shows([{ id: "unpaid", status: "sent", totalMinor: 500, paidMinor: 0 }]);
  checkBooking(html.slice(html.indexOf('data-testid="ops-show-control-posture"')));
  checkBooking(html);
});

test("when booking comes first, Shows names the hold once and opens that exact record", () => {
  const html = shows();
  checkBooking(html);
  assert.equal(html.split(hold.title).length, 2);
  assert.match(html, /href="\/booking\?opportunity=hold#opportunity-hold"/);
});

test("a hold without a gig has one empty show message and no Set card until a gig exists", () => {
  const html = shows();
  assert.equal(html.match(/No upcoming or live gig is recorded/g)?.length, 1);
  assert.doesNotMatch(html, />Set<|Waiting for a show/);

  const gig = { id: "gig", type: "gig", status: "confirmed", title: "Friday show", startsAt: hold.targetDate };
  assert.match(shows([], [gig]), />Set<.*No setlist assigned/s);
});

test("Booking leads with the same hold before follow-ups and respects an explicit pitch link", async () => {
  let phoneStage;
  const { default: BookingPage } = loadWebModule("../src/app/(app)/booking/page.tsx", {
    imports: {
      "@storyboard/ui": ui, "next/link": { default: "a" },
      "@/components/controlled-automation-card": { ControlledAutomationLink: () => null },
      "@/components/booking-source": { bookingSource: async () => null },
      "./booking-tabs": { BookingTabs: () => null },
      "./follow-up-today": { FollowUpToday: () => "Follow up today" },
      "./booking-client": { BookingClient: ({ initialStage }) => { phoneStage = initialStage; return null; } },
      "./holds-panel": { HoldsPanel: () => null },
      "@/lib/api-server": { serverApiFetch: async (path) => {
        if (path === "/auth/me") return { currentArtistId: "band", memberships: [{ artistId: "band", role: "member" }] };
        if (path === "/booking-opportunities") return [target, hold];
        if (path === "/booking-loop") return { steps: [] };
        if (path === "/dashboard/insights") return { opportunityRisks: [] };
        return [];
      } }
    }
  });
  const render = async (params) => renderToStaticMarkup(await BookingPage({ searchParams: Promise.resolve(params) }));
  const first = await render({});
  checkBooking(first.split("Follow up today")[0]);
  assert.equal(phoneStage, "hold", "the phone stage matches the featured booking");
  const linked = await render({ opportunity: target.id });
  assert.equal(phoneStage, "target");
  assert.match(linked, /Club pitch.*Want to play.*Date not set/s);
  assert.doesNotMatch(linked, /Jun 1|Example Hall/);
});

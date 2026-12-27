import assert from "node:assert/strict";
import test from "node:test";
import { NO_AUTO_PITCH_COPY } from "@storyboard/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const { OperationsShowControl } = loadWebModule("../src/app/(app)/operations/operations-show-control.tsx", {
  imports: { "@storyboard/ui": { Badge: "span", SurfaceCard: "article" } }
});

test("Shows names the booking before the no-send note and skips the card preamble", () => {
  const html = renderToStaticMarkup(OperationsShowControl({
    accessState: "manage", eventsAvailable: true, readinessAvailable: true, setlistsAvailable: true,
    bookingsAvailable: true, events: [], readiness: [], setlists: [], invoices: [], settlements: [],
    bookings: [{ id: "pitch", title: "The Lantern Room", stage: "outreach" }]
  }));
  const booking = html.match(/<article\b.*?<\/article>/gs)?.find(card => card.includes(">Booking<"));
  assert.ok(booking, "Expected a Booking card");
  const title = booking.indexOf("The Lantern Room");
  assert.ok(title >= 0 && title < booking.indexOf(NO_AUTO_PITCH_COPY), "Booking title must precede the first no-send note");
  assert.doesNotMatch(html, /What(?:&#x27;|')s recorded|Why this action is first|Show, set, and booking records support the priority above/i);
});

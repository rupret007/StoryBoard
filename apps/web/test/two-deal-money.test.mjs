import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const imports = { "@storyboard/ui": { Badge: "span", SurfaceCard: "section" }, "next/navigation": { useRouter: () => ({}) }, "@/lib/api": {}, "../../merch-cards": {} };
const { DayOfClient } = loadWebModule("../src/app/(app)/operations/events/[id]/day-of-client.tsx", { imports });
const { deterministicShowReadiness } = loadWebModule("../../api/src/operations/event-readiness.ts");
const { deterministicEventDayOf } = loadWebModule("../../api/src/operations/event-day-of.ts");

const now = new Date("2099-04-11T18:00:00.000Z");
const event = { id: "night", title: "Harbor Night", type: "gig", status: "confirmed", currency: "USD", startsAt: "2099-04-12T01:00:00.000Z", timezone: "America/Chicago", participants: [], tasks: [] };
const deals = [
  { id: "a", title: "Main stage", status: "accepted", currency: "USD", offerAmountMinor: 62500, depositMinor: 10000 },
  { id: "b", title: "Late set", status: "accepted", currency: "USD", offerAmountMinor: 30000, depositMinor: 5000 },
  { id: "c", title: "Old offer", status: "declined", currency: "USD", offerAmountMinor: 90000, depositMinor: 50000 }
];

function page(rows) {
  const input = { ...event, startsAt: new Date(event.startsAt), schedule: [], deals: rows, invoices: [] };
  const readiness = deterministicShowReadiness(input, [], now);
  return renderToStaticMarkup(createElement(DayOfClient, { artistId: "band", accessState: "manage", showMerch: false, initialData: {
    event, activeMembers: [], readiness, dayOf: deterministicEventDayOf(input, readiness, [], now),
    liveRun: { phase: "upcoming", set: { availability: "unassigned" }, wrapUp: { available: false } }
  } }));
}

test("the day-of page shows the fee and deposit of both accepted deals and says so", () => {
  const html = page(deals);
  assert.match(html, /Expected fee<\/dt><dd[^>]*>USD 925\.00</);
  assert.match(html, /Expected deposit<\/dt><dd[^>]*>USD 150\.00</);
  assert.match(html, /data-testid="day-of-deal-money"[^>]*>This show has 2 accepted deals\. The fee and deposit shown add them up\.</);
  assert.equal(page([...deals].reverse()), html);
  assert.doesNotMatch(page(deals.slice(0, 1)), /day-of-deal-money/);
});

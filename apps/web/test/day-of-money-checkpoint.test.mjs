import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { projectOpsLiveRun } from "@storyboard/shared";
import { loadWebModule } from "./component-harness.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dayOf = readFileSync(join(root, "src/app/(app)/operations/events/[id]/day-of-client.tsx"), "utf8");
const types = readFileSync(join(root, "src/lib/types.ts"), "utf8");

test("day-of money checkpoint surfaces foreign-currency invoices for review without converting them", () => {
  assert.match(types, /currencyReviewInvoiceCount: number/);
  assert.match(types, /currencyReviewCurrencies: string\[\]/);
  assert.match(types, /currencyReviewMessage: string \| null/);
  assert.match(dayOf, /role="status" data-testid="day-of-currency-review"/);
  assert.match(dayOf, /dayOf\.currencyReviewMessage/);
  assert.match(dayOf, /Review invoices/);
  assert.match(dayOf, /dayOf\.currencyReviewInvoiceCount > 0/);
  assert.doesNotMatch(dayOf, /exchange rate/i);
  assert.doesNotMatch(dayOf, /convert.*EUR/i);
});

test("after the show leads with saved figures and the next action, even when a figure is zero", () => {
  const { DayOfClient } = loadWebModule("../src/app/(app)/operations/events/[id]/day-of-client.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span", SurfaceCard: "div" },
      "next/navigation": { useRouter: () => ({}) },
      "@/lib/api": {}, "../../merch-cards": {}
    }
  });
  function wrap(facts) {
    const event = {
      id: "gig", type: "gig", status: "confirmed", title: "Winter kickoff",
      startsAt: "2020-01-17T02:00:00Z", endsAt: "2020-01-17T05:00:00Z", timezone: "America/Chicago",
      updatedAt: "2020-01-17T06:00:00Z", currency: "USD", participants: [], tasks: [], ...facts
    };
    const html = renderToStaticMarkup(createElement(DayOfClient, {
      artistId: "band", accessState: "manage", showMerch: false,
      initialData: {
        event, activeMembers: [], liveRun: projectOpsLiveRun({ event }),
        readiness: { status: "ready", gaps: [] }, dayOf: { timeline: [], observedAt: event.updatedAt }
      }
    }));
    const panel = html.match(/<section data-testid="ops-live-wrap"[^>]*>(.*?)<\/section>/s)?.[1];
    assert.ok(panel);
    assert.doesNotMatch(panel, /will not|invent a result|close the gig/i);
    return panel.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }
  assert.match(wrap({ attendance: 142, grossRevenueMinor: 35000 }), /^After the show 142 attended · USD 350\.00 gross Open draft settlement Attendance/);
  assert.match(wrap({ attendance: 0 }), /^After the show 0 attended Open draft settlement Attendance/);
  assert.match(wrap({ grossRevenueMinor: 0 }), /^After the show USD 0\.00 gross Open draft settlement Attendance/);
  assert.match(wrap({ postShowNotes: "Asked back" }), /^After the show Show notes saved\. Open draft settlement Attendance/);
  assert.match(wrap({}), /^After the show Attendance Gross revenue/);
});

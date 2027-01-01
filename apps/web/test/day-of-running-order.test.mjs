import assert from "node:assert/strict";
import test from "node:test";
import { projectOpsLiveRun } from "@storyboard/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const { DayOfClient } = loadWebModule("../src/app/(app)/operations/events/[id]/day-of-client.tsx", {
  imports: {
    "@storyboard/ui": loadWebModule("../../../packages/ui/src/index.ts"),
    "next/navigation": { useRouter: () => ({}) },
    "@/lib/api": {},
    "../../merch-cards": {}
  }
});
const { deterministicShowReadiness } = loadWebModule("../../api/src/operations/event-readiness.ts");
const { deterministicEventDayOf } = loadWebModule("../../api/src/operations/event-day-of.ts", { globals: { Date } });

const member = { id: "alex", name: "Alex" };
const setlist = {
  id: "friday", name: "Friday set",
  items: ["River Road", "Last Train"].map((title, index) => ({
    id: String(index), itemType: "song", song: { title, durationSeconds: 180 }
  }))
};

function renderShow(overrides, now = new Date("2026-07-12T02:00:00Z")) {
  const event = {
    id: "night", title: "Harbor Night", type: "gig", status: "confirmed", currency: "USD",
    timezone: "America/Chicago", startsAt: new Date("2026-07-12T01:00:00Z"), endsAt: new Date("2026-07-12T03:00:00Z"),
    locationName: "Harbor Hall", contactId: "buyer", productionNotes: "House PA",
    loadInAt: new Date("2026-07-11T23:00:00Z"), setAt: new Date("2026-07-12T01:30:00Z"),
    participants: [{ bandMemberId: member.id, bandMember: member, response: "available" }],
    tasks: [{ id: "pa", title: "Check PA", ownerLabel: "Show advance", status: "done" }],
    deals: [{ id: "deal", status: "accepted", offerAmountMinor: 50000, agreements: [{ status: "signed" }] }],
    schedule: [], invoices: [], ...overrides
  };
  const readiness = deterministicShowReadiness(event, [member], now);
  const dayOf = deterministicEventDayOf(event, readiness, [member], now);
  const liveRun = projectOpsLiveRun({ event, setlist: event.setlist, now });
  const html = renderToStaticMarkup(createElement(DayOfClient, {
    artistId: "band", accessState: "manage", showMerch: false,
    initialData: { event, activeMembers: [member], readiness, dayOf, liveRun }
  }));
  return { html, readiness, liveRun };
}

for (const status of ["completed", "cancelled"]) {
  test(`a ${status} show keeps its running order without treating a saved song as live`, () => {
    const { html, liveRun } = renderShow({ status, setlist, setlistId: setlist.id, liveSetlistItemId: "0" });
    assert.equal(liveRun.set.currentTitle, "River Road");
    const panel = html.split('data-testid="ops-live-set"')[1].split("</section>")[0];
    assert.match(panel, /Running order.*River Road.*Last Train/);
    assert.doesNotMatch(panel, /Now: |Next: |data-state="current"|>now<|Advance to |Clear live position/);
  });
}

test("running order gives the only missing-setlist prompt when everything else is ready", () => {
  const { html, readiness } = renderShow({}, new Date("2026-07-11T22:00:00Z"));
  assert.deepEqual(Array.from(readiness.gaps, gap => gap.code), ["setlist_missing"]);
  assert.doesNotMatch(html, /(?:Highest gap|Sort out first): No setlist yet/);
  assert.match(html, /Running order.*This show has no setlist yet\..*focus=setlist">Attach a setlist/);
  assert.ok(!html.includes(readiness.gaps[0].detail));
  assert.ok(!html.includes(readiness.gaps[0].nextAction));
  assert.equal(html.match(/>Attach a setlist</g)?.length, 1);
});

test("a live show still names the current song and offers the next one", () => {
  const { html } = renderShow({ setlist, setlistId: setlist.id, liveSetlistItemId: "0" });
  assert.match(html, /data-state="current"[^>]*>.*River Road/);
  assert.match(html, />Advance to Last Train</);
  assert.match(html, />Now: River Road<.*>Next: Last Train<.*>Advance to Last Train</);
});

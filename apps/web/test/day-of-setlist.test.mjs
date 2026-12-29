import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { projectOpsLiveRun } from "@storyboard/shared";
import { loadWebModule } from "./component-harness.mjs";

const { DayOfClient } = loadWebModule("../src/app/(app)/operations/events/[id]/day-of-client.tsx", {
  imports: {
    "@storyboard/ui": { Badge: "span", SurfaceCard: "div" },
    "next/navigation": { useRouter: () => ({}) },
    "@/lib/api": {}, "../../merch-cards": {}
  }
});

function dayOf({ setlist = null, setlistId = setlist?.id, dealFirst = false } = {}) {
  const event = {
    id: "night", title: "Harbor Night", type: "gig", status: "confirmed", currency: "USD",
    startsAt: "2099-04-12T01:00:00Z", timezone: "America/Chicago", participants: [], tasks: [],
    setlistId, setlist
  };
  const gaps = [];
  if (dealFirst) gaps.push({ code: "fee_missing", title: "Fee not settled yet", detail: "“Late set” is accepted but has no fee on it.", nextAction: "Add the fee for “Late set”." });
  if (!setlist?.items.length) gaps.push({ code: "setlist_missing", title: "No setlist yet", detail: "This show has no setlist.", nextAction: "Choose a setlist and check how long it runs." });
  return renderToStaticMarkup(createElement(DayOfClient, {
    artistId: "band", accessState: "manage", showMerch: false,
    initialData: {
      event, activeMembers: [], liveRun: projectOpsLiveRun({ event, setlist }),
      readiness: { status: "attention", gaps },
      dayOf: { timeline: [], observedAt: event.startsAt, nextAction: gaps[0]?.nextAction }
    }
  }));
}

test("day-of offers one setlist prompt and one show-specific action, even when a deal comes first", () => {
  for (const dealFirst of [true, false]) {
    const html = dayOf({ dealFirst });
    assert.equal(html.match(/focus=setlist/g)?.length, 1);
    assert.equal(html.match(/This show has no setlist\./g)?.length, 1);
    assert.match(html, /Running order<.*This show has no setlist\..*href="\/operations\?tab=events&amp;event=night&amp;focus=setlist">Attach a setlist<\/a>/);
    assert.doesNotMatch(html, />Setlist<\/h2>|will not substitute|invent a song|Choose a setlist|No setlist yet|No setlist is attached/i);
    if (dealFirst) assert.match(html, /“Late set” is accepted but has no fee/);
  }
});

test("an empty or unavailable assignment gets one recovery action without a second empty card", () => {
  const empty = dayOf({ setlist: { id: "set", name: "Winter songs", items: [] } });
  const missing = dayOf({ setlistId: "missing" });
  for (const html of [empty, missing]) {
    assert.equal(html.match(/focus=setlist/g)?.length, 1);
    assert.doesNotMatch(html, />Setlist<\/h2>|Attach a setlist|will not invent|Choose a setlist/);
  }
  assert.match(empty, /Winter songs.*has no songs/);
  assert.match(missing, /assigned setlist.*couldn’t be loaded/);
});

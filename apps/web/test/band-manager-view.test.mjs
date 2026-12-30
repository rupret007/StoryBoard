import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  advanceSheetHref,
  advanceSheetLabel,
  countTodayHolds,
  pickShowDayEvent,
  settlementPanel,
  showClock,
  showDayKicker,
  showDayLineup,
  showDayNotes,
  showDayTimeline,
  soonestNextShow,
  todayKpis,
  venuePipelineRows
} from "../src/lib/band-manager-view.ts";
import * as bandManagerView from "../src/lib/band-manager-view.ts";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";
import { loadTodayMarks, todayReact } from "./today-marks-harness.mjs";

const now = new Date("2030-06-16T18:00:00.000Z");

test("show-day timing uses the recorded zone and leaves missing times blank", () => {
  assert.equal(showClock("2026-12-12T00:00:00.000Z", "America/Chicago"), "6:00 PM");
  assert.equal(showClock(null, "America/Chicago"), "-");
  assert.equal(showDayKicker("2026-12-12T18:00:00.000Z", "America/Chicago", new Date("2026-12-11T18:00:00.000Z")), "Show tomorrow");
  const slots = showDayTimeline({
    loadInAt: "2026-12-12T00:00:00.000Z",
    soundcheckAt: "2026-12-12T01:00:00.000Z",
    timezone: "America/Chicago"
  });
  assert.deepEqual(slots.map((slot) => slot.label), ["Load-in", "Soundcheck", "Doors", "Set", "Curfew"]);
  assert.equal(slots[0].time, "6:00 PM");
  assert.equal(slots[1].time, "7:00 PM");
  assert.equal(slots[2].time, "-");
});

test("show day lineup is a read-only name, role, and availability list", () => {
  assert.deepEqual(showDayLineup([
    { id: "a", response: "available", assignment: "Lead vocals", bandMember: { name: "Ada", instruments: ["guitar"], roles: ["vocals"] } },
    { id: "b", response: "tentative", bandMember: { name: "Bea", instruments: ["bass"], roles: [] } },
    { id: "c", response: "unavailable", bandMember: { name: "Cal", instruments: [], roles: ["drums"] } },
    { id: "d", response: "unknown", bandMember: { name: "  ", instruments: ["keys"] } },
    { id: "", response: "available", bandMember: { name: "Missing id" } }
  ]), [
    { id: "a", name: "Ada", role: "Lead vocals", availability: "Coming" },
    { id: "b", name: "Bea", role: "bass", availability: "Maybe" },
    { id: "c", name: "Cal", role: "drums", availability: "Can't make it" }
  ]);
  assert.deepEqual(showDayLineup(null), []);
  assert.equal(showDayLineup([{ id: "e", response: "custom_status", bandMember: { name: "Dee" } }])[0].availability, "custom status");
  assert.equal(showDayLineup([{ id: "e", bandMember: { name: "Dee" } }])[0].availability, "No answer yet");
  assert.equal(showDayLineup([{ id: "e", bandMember: { name: "Dee" } }])[0].role, "Role not set");
});

test("show day picks the requested gig, otherwise the next one, and skips cancelled records", () => {
  const events = [
    { id: "rehearsal", type: "rehearsal", status: "confirmed", startsAt: "2030-06-16T12:00:00.000Z" },
    { id: "cancelled", type: "gig", status: "cancelled", startsAt: "2030-06-16T13:00:00.000Z" },
    { id: "later", type: "gig", status: "confirmed", startsAt: "2030-06-20T20:00:00.000Z" },
    { id: "next", type: "gig", status: "hold", startsAt: "2030-06-17T20:00:00.000Z", endsAt: "2030-06-18T02:00:00.000Z" },
    { id: "past", type: "gig", status: "completed", startsAt: "2030-06-01T20:00:00.000Z", endsAt: "2030-06-02T02:00:00.000Z" }
  ];
  assert.equal(pickShowDayEvent(events, "rehearsal", now).id, "rehearsal");
  assert.equal(pickShowDayEvent(events, undefined, now).id, "next");
  assert.equal(pickShowDayEvent(events, "missing-show", now), null);
  assert.equal(pickShowDayEvent(events.filter((event) => event.id !== "next" && event.id !== "later"), undefined, now).id, "past");
});

test("settlement math uses only recorded figures and calls an even split only when the shares match", () => {
  const empty = settlementPanel({
    currency: "USD", terms: null, expenseMinor: 0, grossMinor: null, netMinor: null, splits: [], settlement: null
  }, "show-1", false);
  assert.equal(empty.empty, "No settlement terms are recorded yet.");
  assert.equal(empty.lines.length, 0);
  assert.doesNotMatch(JSON.stringify(empty), /\$/);

  const panel = settlementPanel({
    currency: "USD",
    terms: { guaranteeMinor: 120000, bonusMinor: 15000 },
    expenseMinor: 11000,
    grossMinor: 135000,
    netMinor: 124000,
    splits: [
      { bandMemberId: "a", name: "A", basisPoints: 2500, amountMinor: 31000 },
      { bandMemberId: "b", name: "B", basisPoints: 2500, amountMinor: 31000 },
      { bandMemberId: "c", name: "C", basisPoints: 2500, amountMinor: 31000 },
      { bandMemberId: "d", name: "D", basisPoints: 2500, amountMinor: 31000 }
    ],
    settlement: { status: "draft" }
  }, "show-1", false);
  assert.equal(panel.status, "Draft");
  assert.deepEqual(panel.lines.map((line) => line.value), ["$1,200.00", "+$150.00", "-$110.00", "$1,240.00"]);
  assert.equal(panel.even, "$310.00 × 4 members");
  assert.equal(panel.href, "/operations?tab=deals&event=show-1&focus=money");

  const uneven = settlementPanel({
    currency: "USD", terms: { guaranteeMinor: 10000 }, expenseMinor: 0, grossMinor: 10000, netMinor: 10000,
    splits: [
      { bandMemberId: "a", name: "A", basisPoints: 6000, amountMinor: 6000 },
      { bandMemberId: "b", name: "B", basisPoints: 4000, amountMinor: 4000 }
    ],
    settlement: { status: "ready" }
  }, "show-1", false);
  assert.equal(uneven.even, null);
  assert.equal(uneven.status, "Ready");
  assert.match(settlementPanel(null, "show-1", true).empty, /could not be loaded/);
});

test("advance notes keep recorded contacts and drop unsafe links", () => {
  const notes = showDayNotes({
    contact: { fullName: "House engineer", role: "FOH", phone: "214-555-0100" },
    parkingNotes: "Alley dock",
    stagePlotUrl: "javascript:alert(1)",
    inputListUrl: "https://example.com/plot.pdf"
  });
  assert.equal(notes[0].href, "tel:2145550100");
  assert.equal(notes[1].detail, "Alley dock");
  assert.equal(notes.some((note) => note.href?.startsWith("javascript:")), false);
  assert.equal(notes.at(-1).href, "https://example.com/plot.pdf");
  assert.equal(advanceSheetLabel(null, false), "No advance draft yet. Nothing was sent.");
  assert.match(advanceSheetLabel({ status: "draft", stale: false }, false), /Nothing was sent/);
  assert.match(advanceSheetLabel({ status: "approved", stale: true }, false), /out of date/);
  assert.equal(advanceSheetHref("show 1"), "/operations?tab=deals&event=show%201#advance-packet");
});

test("venue pipeline stages come from bookings and never invent a last touch", () => {
  const venues = [
    { id: "trees", name: "Trees", city: "Dallas", region: "DFW", nextContactAt: "2030-06-20T00:00:00.000Z" },
    { id: "studio", name: "Studio", city: "Dallas", region: "Dallas", nextContactAt: null },
    { id: "tulips", name: "Tulips", city: "Fort Worth", region: "DFW", nextContactAt: "2030-06-01T00:00:00.000Z" },
    { id: "quiet", name: "Quiet Room", city: "Dallas", nextContactAt: "2030-07-01T00:00:00.000Z", doNotContact: true }
  ];
  const opportunities = [
    { venueId: "trees", stage: "outreach", updatedAt: "2030-06-09T12:00:00.000Z" },
    { venueId: "studio", stage: "confirmed", updatedAt: "2030-06-03T12:00:00.000Z" },
    { venueId: "studio", stage: "outreach", updatedAt: "2030-06-02T12:00:00.000Z" },
    { venueId: "tulips", stage: "closed", updatedAt: "2030-05-01T12:00:00.000Z" },
    { venueId: "tulips", stage: "hold", updatedAt: "2030-06-10T12:00:00.000Z" }
  ];
  const rows = venuePipelineRows(venues, opportunities, now);
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(byId.trees.stage, "pitched");
  assert.equal(byId.trees.cityLine, "Dallas · DFW");
  assert.match(byId.trees.lastTouch, /Jun 9/);
  assert.doesNotMatch(byId.trees.lastTouch, /overdue/);
  assert.match(byId.trees.nextRepitch, /Jun 20/);
  assert.equal(byId.studio.stage, "booked");
  assert.equal(byId.studio.cityLine, "Dallas");
  assert.equal(byId.tulips.stage, "hold");
  assert.match(byId.tulips.nextRepitch, /overdue/);
  assert.equal(byId.quiet.stage, "open");
  assert.equal(byId.quiet.doNotContact, true);
  assert.equal(rows[0].id, "tulips");
  const unknown = venuePipelineRows(venues, null, now);
  assert.equal(unknown.every((row) => row.stage === null && row.lastTouch === "Not loaded"), true);
  assert.deepEqual(todayKpis(3, 2, 1).map((kpi) => kpi.label), ["Needs tap", "Holds", "Upcoming show"]);
  assert.equal(countTodayHolds([
    { artistId: "a", items: [{ kind: "hold_expiring" }, { kind: "offer_waiting" }] },
    { artistId: "b", items: [{ kind: "hold_expiring" }] }
  ], "a"), 1);
  assert.equal(soonestNextShow([
    { artistId: "a", startsAt: "2030-06-20T00:00:00.000Z" },
    { artistId: "b", startsAt: "2030-06-17T00:00:00.000Z" }
  ], "").artistId, "b");
});

test("an in-progress show without an end stays on show day until curfew or two hours", () => {
  const nextWeek = { id: "next-week", type: "gig", status: "hold", startsAt: "2030-06-23T20:00:00.000Z" };
  const tonight = { id: "tonight", type: "gig", status: "confirmed", startsAt: "2030-06-16T20:00:00.000Z" };
  const during = new Date("2030-06-16T20:30:00.000Z");
  assert.equal(pickShowDayEvent([nextWeek, tonight], undefined, during).id, "tonight");
  assert.equal(showDayKicker(tonight.startsAt, "UTC", during), "Show today");

  const withCurfew = { ...tonight, id: "curfew-show", status: "hold", curfewAt: "2030-06-16T22:00:00.000Z" };
  assert.equal(pickShowDayEvent([withCurfew, nextWeek], undefined, new Date("2030-06-16T21:59:00.000Z")).id, "curfew-show");
  assert.equal(pickShowDayEvent([withCurfew, nextWeek], undefined, new Date("2030-06-16T22:00:00.000Z")).id, "curfew-show");
  assert.equal(pickShowDayEvent([withCurfew, nextWeek], undefined, new Date("2030-06-16T22:00:00.001Z")).id, "next-week");

  const openEnded = { ...tonight, id: "open", endsAt: null, curfewAt: null };
  assert.equal(pickShowDayEvent([openEnded, nextWeek], undefined, new Date("2030-06-16T21:59:00.000Z")).id, "open");
  assert.equal(pickShowDayEvent([openEnded, nextWeek], undefined, new Date("2030-06-16T22:00:00.000Z")).id, "open");
  assert.equal(pickShowDayEvent([openEnded, nextWeek], undefined, new Date("2030-06-16T22:00:00.001Z")).id, "next-week");

  const earlyCurfew = { ...tonight, id: "early-curfew", curfewAt: "2030-06-16T19:00:00.000Z" };
  assert.equal(pickShowDayEvent([earlyCurfew, nextWeek], undefined, new Date("2030-06-16T21:30:00.000Z")).id, "early-curfew");

  const finished = { ...tonight, id: "finished", status: "completed", endsAt: "2030-06-16T20:30:00.000Z" };
  assert.equal(pickShowDayEvent([finished, nextWeek], undefined, new Date("2030-06-16T21:00:00.000Z")).id, "next-week");
});

test("a completed gig without an end does not hold Show Day ahead of the next show", () => {
  const completed = {
    id: "done",
    type: "gig",
    status: "completed",
    startsAt: "2030-06-16T20:00:00.000Z",
    endsAt: null,
    curfewAt: null
  };
  const next = { id: "next", type: "gig", status: "confirmed", startsAt: "2030-06-17T02:00:00.000Z" };
  const during = new Date("2030-06-16T21:00:00.000Z");
  assert.equal(pickShowDayEvent([completed, next], undefined, during).id, "next");
  assert.equal(pickShowDayEvent([completed, next], "done", during).id, "done");
  assert.equal(pickShowDayEvent([completed], undefined, during).id, "done");

  const untilCurfew = { ...completed, id: "curfew-done", curfewAt: "2030-06-16T23:30:00.000Z" };
  assert.equal(pickShowDayEvent([untilCurfew, next], undefined, during).id, "next");
  assert.equal(pickShowDayEvent([untilCurfew], undefined, during).id, "curfew-done");
});

test("show day and the venue pipeline ignore another band's records", () => {
  const foreign = { id: "other-show", artistId: "band-b", type: "gig", status: "confirmed", startsAt: "2030-06-16T18:00:00.000Z" };
  const own = { id: "own-show", artistId: "band-a", type: "gig", status: "confirmed", startsAt: "2030-06-20T18:00:00.000Z" };
  assert.equal(pickShowDayEvent([foreign, own], undefined, now, "band-a").id, "own-show");
  assert.equal(pickShowDayEvent([foreign], "other-show", now, "band-a"), null);
  assert.equal(pickShowDayEvent([own], undefined, now).id, "own-show");

  const rows = venuePipelineRows([
    { id: "hall-a", artistId: "band-a", name: "Own Hall", city: "Austin" },
    { id: "hall-b", artistId: "band-b", name: "Other Hall", city: "Austin" }
  ], [
    { venueId: "hall-a", artistId: "band-b", stage: "hold", updatedAt: "2030-06-10T12:00:00.000Z" },
    { venueId: "hall-a", artistId: "band-a", stage: "outreach", updatedAt: "2030-06-09T12:00:00.000Z" }
  ], now, "band-a");
  assert.deepEqual(rows.map((row) => row.id), ["hall-a"]);
  assert.equal(rows[0].stage, "pitched");
  assert.equal(rows[0].name, "Own Hall");
});

test("last touch at 7 PM Central stays on that Central day and re-pitch dates stay UTC", () => {
  const sevenPmCentral = new Date("2026-12-13T01:00:00.000Z");
  const rows = venuePipelineRows([
    { id: "hall", name: "Hall", city: "Dallas", nextContactAt: "2026-12-20T00:00:00.000Z" }
  ], [
    { venueId: "hall", stage: "outreach", updatedAt: "2026-12-13T01:00:00.000Z" },
    { venueId: "hall", stage: "conversation", updatedAt: "2026-12-12T23:30:00.000Z" }
  ], sevenPmCentral, null, "America/Chicago");
  assert.match(rows[0].lastTouch, /Dec 12/);
  assert.match(rows[0].lastTouch, /\(today\)/);
  assert.doesNotMatch(rows[0].lastTouch, /Dec 13/);
  assert.match(rows[0].nextRepitch, /Dec 20/);
  assert.doesNotMatch(rows[0].nextRepitch, /\(today\)/);

  const fallback = venuePipelineRows([
    { id: "hall", name: "Hall", city: "Dallas" }
  ], [
    { venueId: "hall", stage: "outreach", updatedAt: "2026-12-13T01:00:00.000Z" }
  ], sevenPmCentral);
  assert.match(fallback[0].lastTouch, /Dec 12/);
  assert.match(fallback[0].lastTouch, /\(today\)/);
});

function mountToday(nextShows) {
  let mounted;
  const doubles = {
    "@/lib/api": { apiFetch: async () => ({}), scopedApiFetch: () => async () => ({}) },
    "@/components/mobile/UndoToastProvider": { showUndoToast() { return null; } }
  };
  const { TodayCard } = loadWebModule("../src/app/(app)/dashboard/today-card.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span", SurfaceCard: "section" },
      "lucide-react": { ArrowRight: "svg", ListChecks: "svg" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/band-manager-view": bandManagerView,
      "@/components/mobile/BottomSheet": { BottomSheet: "div" },
      ...doubles,
      "./today-marks": loadTodayMarks(doubles),
      react: todayReact(() => mounted)
    }
  });
  mounted = mountComponent(TodayCard);
  const band = (artistId, artistName, items) => ({
    artistId, artistName, list: { artistId, canPrepare: true, items, hiddenCount: 0, limit: 7, generatedAt: "2030-06-16T02:00:00.000Z", hidden: [] }
  });
  const item = (kind, key, title, score) => ({ kind, key, title, detail: "Recorded work.", href: `/booking?item=${key}`, rank: 1, score });
  const offers = Array.from({ length: 7 }, (_, index) => item("offer_waiting", `offer-${index}`, `Offer ${index}`, 90));
  const today = {
    artistId: "band-a", canPrepare: true, items: offers, hiddenCount: 0, limit: 7, generatedAt: "2030-06-16T02:00:00.000Z",
    scope: {
      activeArtistId: "band-a",
      contextUnavailable: false,
      bands: [
        band("band-a", "Rad Dad", offers),
        band("band-b", "Stalemate", [item("hold_expiring", "hold-1", "Show on hold: Example Hall", 10)])
      ]
    }
  };
  return { render: () => mounted.render({ today, loadError: false, nextShows }), mounted };
}

const textOf = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((value) => typeof value === "string" || typeof value === "number")).join(" ");

test("Today shows seven urgent cards, counts holds outside that cap, and opens the soonest show", () => {
  const ui = mountToday([
    { artistId: "band-a", artistName: "Rad Dad", id: "show-a", title: "Late Show", startsAt: "2030-06-20T02:00:00.000Z", timezone: "UTC", locationName: "Hall A", status: "confirmed" },
    { artistId: "band-b", artistName: "Stalemate", id: "show-b", title: "Early Show", startsAt: "2030-06-18T02:00:00.000Z", timezone: "UTC", locationName: "Hall B", status: "confirmed" }
  ]);
  const view = ui.render();
  const cards = elements(view).filter(({ type }) => type === "li").filter((row) => /Offer \d/.test(textOf(row)));
  assert.equal(cards.length, 7);
  assert.match(textOf(view), /7\s+of\s+8/);
  const holds = elements(view).find(({ props }) => props?.["data-kpi"] === "holds");
  assert.match(textOf(holds), /1/);
  const strip = elements(view).find(({ props }) => props?.["data-testid"] === "today-next-show");
  assert.match(textOf(strip), /Early Show/);
  assert.doesNotMatch(textOf(strip), /Late Show/);
  const pill = elements(view).find((node) => node.type === "button" && textOf(node) === "Stalemate");
  pill.props.onClick();
  const filtered = ui.render();
  assert.match(textOf(elements(filtered).find(({ type }) => type === "li")), /Show on hold: Example Hall/);
  assert.match(textOf(elements(filtered).find(({ props }) => props?.["data-testid"] === "today-next-show")), /Early Show/);
});

test("show day toggles settlement without a send or finalize control", () => {
  let mounted;
  const { ShowDayClient } = loadWebModule("../src/app/(app)/show-day/show-day-client.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span" },
      "@/components/show-day-live-tools": { ShowDayLiveTools: "div" },
      react: { useState: (value) => mounted.useState(value) }
    }
  });
  mounted = mountComponent(ShowDayClient);
  const model = {
    eventId: "show-1", title: "Example Hall", statusLabel: "Confirmed", statusTone: "success",
    kicker: "Show tomorrow", subtitle: "Example Band · Sat, Dec 12 · Dallas", zoneNote: null,
    timeline: [
      { key: "load-in", label: "Load-in", time: "6:00 PM" },
      { key: "doors", label: "Doors", time: "7:00 PM" },
      { key: "set", label: "Set", time: "9:00 PM" },
      { key: "curfew", label: "Curfew", time: "-" }
    ],
    notes: [{ label: "Day-of", title: "House engineer", detail: "FOH" }],
    advanceLabel: "Advance draft saved. Nothing was sent.",
    advanceHref: "/operations?tab=deals&event=show-1#advance-packet",
    settlement: {
      status: "Draft",
      lines: [{ label: "Guarantee", value: "$1,200.00" }, { label: "Net", value: "$1,240.00" }],
      splits: [{ id: "a", label: "A · 25%", amount: "$310.00" }],
      even: "$310.00 × 4 members",
      empty: null,
      href: "/operations?tab=deals&event=show-1&focus=money"
    },
    fullRecordHref: "/operations/events/show-1"
  };
  const first = mounted.render({ model });
  assert.match(elements(first).find(({ props }) => props?.id === "show-day-panel-settlement").props.className, /hidden/);
  elements(first).find(({ props }) => props?.id === "show-day-tab-settlement").props.onClick();
  const next = mounted.render({ model });
  assert.doesNotMatch(elements(next).find(({ props }) => props?.id === "show-day-panel-settlement").props.className, /\bhidden\b/);
  const markup = textOf(next);
  assert.match(markup, /\$1,200\.00/);
  assert.match(markup, /Even split/);
  assert.equal(elements(next).some((node) => node.type === "button" && /send|finalize/i.test(textOf(node))), false);
  assert.equal(elements(next).find(({ type, props }) => type === "a" && props?.href?.includes("focus=money")).props.href, model.settlement.href);
    assert.equal(elements(next).find((node) => node.type === "a" && textOf(node) === "Open advance sheet").props.href, model.advanceHref);
  const timeline = elements(first).find(({ props }) => props?.["data-testid"] === "show-day-timeline");
  assert.match(timeline.props.className, /grid-cols-3/);
  assert.match(timeline.props.className, /sm:grid-cols-5/);
  assert.match(textOf(first), /Who's coming/);
  assert.match(textOf(first), /No lineup is recorded/);
  assert.equal(elements(first).find((node) => node.type === "a" && textOf(node) === "Add who's coming").props.href, model.fullRecordHref);
});

test("venue stage pills filter real rows and switching bands does not contact a venue", async () => {
  const calls = [];
  let mounted;
  const { VenuePipelineBoard } = loadWebModule("../src/app/(app)/venues/venue-pipeline-board.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/api": { apiFetch: async (path, init) => { calls.push({ path, json: init.json }); } },
      "@/lib/band-manager-view": bandManagerView,
      react: { useState: (value) => mounted.useState(value) }
    }
  });
  mounted = mountComponent(VenuePipelineBoard);
  const props = {
    venues: [
      { id: "trees", name: "Trees", city: "Dallas", region: "DFW" },
      { id: "studio", name: "Studio", city: "Dallas", region: "DFW" }
    ],
    opportunities: [
      { venueId: "trees", stage: "hold", updatedAt: "2030-06-09T00:00:00.000Z" },
      { venueId: "studio", stage: "confirmed", updatedAt: "2030-06-03T00:00:00.000Z" }
    ],
    opportunitiesLoadError: false,
    memberships: [{ artistId: "a", artistName: "Rad Dad" }, { artistId: "b", artistName: "Stalemate" }],
    currentArtistId: "a"
  };
  const view = mounted.render(props);
  assert.equal(elements(view).filter(({ type }) => type === "li").length, 2);
  elements(view).find((node) => node.type === "button" && textOf(node) === "Booked").props.onClick();
  const booked = mounted.render(props);
  const cards = elements(booked).filter(({ type }) => type === "li");
  assert.equal(cards.length, 1);
  assert.match(textOf(cards[0]), /Studio/);
  elements(booked).find((node) => node.type === "button" && textOf(node) === "Stalemate").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ path: "/auth/session/artist", json: { artistId: "b" } }]);
});

test("another band's name on Venues stays in the switcher, and booking inbox does not print memberships", () => {
  let mounted;
  const { VenuePipelineBoard } = loadWebModule("../src/app/(app)/venues/venue-pipeline-board.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/api": { apiFetch: async () => ({}) },
      "@/lib/band-manager-view": bandManagerView,
      react: { useState: (value) => mounted.useState(value) }
    }
  });
  mounted = mountComponent(VenuePipelineBoard);
  const view = mounted.render({
    venues: [
      { id: "own", artistId: "stale", name: "Stalemate Hall", city: "Dallas" },
      { id: "other", artistId: "rad", name: "Rad Dad Hall", city: "Austin" }
    ],
    opportunities: [
      { venueId: "own", artistId: "stale", stage: "outreach", updatedAt: "2030-06-09T12:00:00.000Z" },
      { venueId: "other", artistId: "rad", stage: "hold", updatedAt: "2030-06-10T12:00:00.000Z" }
    ],
    opportunitiesLoadError: false,
    memberships: [{ artistId: "rad", artistName: "Rad Dad" }, { artistId: "stale", artistName: "Stalemate" }],
    currentArtistId: "stale"
  });
  const cards = elements(view).filter(({ type }) => type === "li");
  assert.equal(cards.length, 1);
  assert.match(textOf(cards[0]), /Stalemate Hall/);
  assert.doesNotMatch(textOf(cards[0]), /Rad Dad/);
  const switcher = elements(view).find((node) => node.props?.["aria-label"] === "Band");
  assert.match(textOf(switcher), /Rad Dad/);
  assert.match(textOf(switcher), /Stalemate/);

  const inbox = readFileSync(new URL("../src/app/(app)/booking-inbox/tab.tsx", import.meta.url), "utf8");
  assert.match(inbox, /artistId/);
  assert.doesNotMatch(inbox, /artistName/);
  assert.doesNotMatch(inbox, /memberships/);
});

test("the phone tab bar matches the server on first paint and is stage chrome when shown", () => {
  const source = readFileSync(new URL("../src/components/band-tab-bar.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  assert.match(source, /useState\(false\)/);
  assert.match(source, /data-app-chrome/);
  assert.match(css, /body:has\(\[data-stage-view\]\) \[data-app-chrome\]/);
  const phone = loadWebModule("../src/components/band-tab-bar.tsx", {
    imports: {
      "next/link": { default: "a" },
      "next/navigation": { usePathname: () => "/show-day" },
      "@/components/mobile/command-palette-items": { OPEN_ASK_MANAGER_EVENT: "storyboard:open-ask-manager" },
      "lucide-react": { House: "svg", Megaphone: "svg", Music: "svg", Sparkles: "svg", SquareKanban: "svg" },
      react: { useState: () => [true, () => {}], useEffect: () => {} }
    }
  });
  const markup = renderToStaticMarkup(createElement(phone.BandTabBar));
  assert.match(markup, /data-app-chrome/);
  assert.match(markup, /href="\/dashboard"/);
  assert.match(markup, /href="\/operations" aria-current="page"/);
  assert.match(markup, />Shows</);
  assert.match(markup, />Booking</);
  assert.match(markup, />Social</);
  assert.match(markup, />Duder</);
  assert.doesNotMatch(markup, />More<|>Approvals</);
  const server = loadWebModule("../src/components/band-tab-bar.tsx", {
    imports: {
      "next/link": { default: "a" },
      "next/navigation": { usePathname: () => "/manager" },
      "lucide-react": { House: "svg", Megaphone: "svg", Music: "svg", Sparkles: "svg", SquareKanban: "svg" },
      react: { useState: (value) => [value, () => {}], useEffect: () => {} }
    }
  });
  assert.equal(renderToStaticMarkup(createElement(server.BandTabBar)), "");
});

test("show day and venues pages read the existing records and do not post", async () => {
  const { readFileSync } = await import("node:fs");
  const showDay = readFileSync(new URL("../src/app/(app)/show-day/page.tsx", import.meta.url), "utf8");
  const venues = readFileSync(new URL("../src/app/(app)/venues/page.tsx", import.meta.url), "utf8");
  const client = readFileSync(new URL("../src/app/(app)/show-day/show-day-client.tsx", import.meta.url), "utf8");
  assert.match(showDay, /\/events"/);
  assert.match(showDay, /\/settlement-sheets\//);
  assert.match(showDay, /\/advance-packets\//);
  assert.match(showDay, /stageHref: setlistId \?/);
  assert.match(client, /ShowDayLiveTools/);
  assert.doesNotMatch(showDay, /method:\s*"POST"|method:\s*"PUT"/);
  assert.doesNotMatch(showDay, /x-forwarded-host|headers\(\)|appOrigin/i);
  assert.doesNotMatch(client, /apiFetch\(|method:\s*"POST"|method:\s*"PUT"/);
  assert.match(venues, /serverApiFetch<BookingOpportunity\[\]>\("\/booking-opportunities", options\)/);
  assert.match(venues, /<VenuePipelineBoard /);
});

test("show day remounts on event switch so a stale copied show sheet cannot leak into another show", () => {
  const showDay = readFileSync(new URL("../src/app/(app)/show-day/page.tsx", import.meta.url), "utf8");
  assert.match(showDay, /<ShowDayClient key=\{model\.eventId\} model=\{model\} \/>/);
});

test("Show day carries the settlement sheet's excluded currency note", () => {
  const currencyReviewMessage = "These USD totals exclude deals in EUR.";
  const panel = settlementPanel({
    currency: "USD", currencyReviewMessage, terms: { guaranteeMinor: 41000 }, expenseMinor: 0,
    grossMinor: 41000, netMinor: 41000, splits: [], settlement: null
  }, "mixed", false);
  assert.equal(panel.currencyReviewMessage, currencyReviewMessage);
});

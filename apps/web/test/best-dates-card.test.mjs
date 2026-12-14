import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function load(requests, respond) {
  let component;
  const { BestDatesCard } = loadWebModule("../src/app/(app)/booking-campaigns/best-dates-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/link": { default: "a" },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(BestDatesCard);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const buttons = (tree) => elements(tree).filter(({ type }) => type === "button");
const rows = (tree) => elements(tree).filter(({ props }) => props?.["data-testid"] === "best-date");
const flush = () => new Promise(setImmediate);
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.method ?? "GET", init?.json ?? null])));

const entry = (venueId, venueName, date, label, reason, score) => ({
  venueId, venueName, city: "Example City", date, label, score, reason, factors: { fit: score, drive: 0, season: 0, routing: 0 }
});
const slate = (patch = {}) => ({
  generatedFor: "2026-12-01", timezone: "America/Chicago", weeks: 4, truncated: false,
  rules: { maxDriveMinutes: 90, regions: [] },
  entries: [
    entry("v-hall", "Example Hall", "2026-12-05", "Sat, Dec 5", "Your rating 80/100, 30 min drive, booking now", 68),
    entry("v-room", "Example Room", "2026-12-12", "Sat, Dec 12", "Fit 64/100, 70 min drive", 36)
  ],
  excluded: [
    { kind: "member_conflict", date: "2026-12-04", label: "Fri, Dec 4", venueId: null, venueName: null, reason: "Sam away" },
    { kind: "over_drive", date: null, label: null, venueId: "v-far", venueName: "Example Far Club", reason: "200 min drive; your limit is 90" }
  ],
  counts: { nights: 8, openNights: 6, venues: 3, ranked: 2, shown: 2, hiddenDoNotContact: 1 },
  ...patch
});

test("rows show venue, night and one plain reason; one tap stages a hold request and says nothing was held or sent", async () => {
  const requests = [];
  const component = load(requests, async () => ({ approvalId: "a1", status: "pending", reused: false }));
  const props = { slate: slate(), loadError: false, artistId: "test-band", canManage: true };
  let tree = component.render(props);
  assert.equal(rows(tree).length, 2);
  const words = text(tree);
  assert.match(words, /Sat, Dec 5/);
  assert.match(words, /Example Hall/);
  assert.match(words, /Your rating 80\/100, 30 min drive, booking now/);
  assert.match(words, /Sam away/);
  assert.match(words, /200 min drive; your limit is 90/);
  assert.match(words, /1 do-not-contact or opted-out venue is never listed/);
  const tap = buttons(tree);
  assert.equal(tap.length, 2);
  assert.ok(tap.every((button) => /\bmin-h-11\b/.test(button.props.className)));
  assert.equal(tap[0].props["aria-label"], "Ask for a hold: Sat, Dec 5 at Example Hall");
  tap[0].props.onClick();
  await flush();
  assert.deepEqual(sent(requests), [["test-band", "/weekend-board/best-dates/hold-request", "POST", { venueId: "v-hall", date: "2026-12-05" }]]);
  tree = component.render(props);
  assert.match(text(tree), /Hold request waiting in Approvals\.\s+Nothing was held or sent\./);
  assert.equal(buttons(tree).length, 1, "the staged row no longer offers the button");
  assert.equal(elements(tree).find(({ type }) => type === "a")?.props.href, "/approvals");
});

test("a refused stage shows the server reason; an unclear failure says to check Approvals first", async () => {
  const requests = [];
  let failure = Object.assign(new Error("Sam away. Nothing was staged."), { status: 409 });
  const component = load(requests, async () => { throw failure; });
  const props = { slate: slate(), loadError: false, artistId: "test-band", canManage: true };
  buttons(component.render(props))[0].props.onClick();
  await flush();
  let tree = component.render(props);
  assert.equal(elements(tree).find(({ props }) => props?.role === "alert")?.props.children, "Sam away. Nothing was staged. Reload to see the latest Best dates.");
  assert.equal(buttons(tree).length, 2, "nothing was marked staged");
  failure = new Error("socket hang up");
  buttons(tree)[1].props.onClick();
  await flush();
  tree = component.render(props);
  assert.match(text(tree), /Could not check whether the hold request was staged\. Open Approvals before you tap again\./);
  for (const [server, shown] of [
    ["A hold request for this venue and night was already approved in Approvals.", "A hold request for this venue and night was already approved. Check Approvals."],
    ["Another hold request for this venue and night was just decided. Reload Best dates before you ask again.", "Another hold request for this venue and night was just decided. Reload Best dates before you ask again."]
  ]) {
    failure = Object.assign(new Error(server), { status: 409 });
    buttons(tree)[1].props.onClick();
    await flush();
    tree = component.render(props);
    assert.equal(elements(tree).find(({ props }) => props?.role === "alert")?.props.children, shown);
  }
});

test("viewers see the slate without a stage button", () => {
  const tree = load([], async () => ({})).render({ slate: slate(), loadError: false, artistId: "test-band", canManage: false });
  assert.equal(rows(tree).length, 2);
  assert.equal(buttons(tree).length, 0);
  assert.doesNotMatch(text(tree), /Ask for a hold/);
});

test("empty and failed loads are said plainly; copy is clean", () => {
  const component = load([], async () => ({}));
  const empty = component.render({ slate: slate({ entries: [], excluded: [], counts: { nights: 8, openNights: 0, venues: 3, ranked: 0, shown: 0, hiddenDoNotContact: 0 } }), loadError: false, artistId: "test-band", canManage: true });
  assert.match(text(empty), /No good dates found/);
  assert.match(text(empty), /Every night in this window is taken or has someone away\./);
  assert.equal(buttons(empty).length, 0);
  const allLeftOut = component.render({ slate: slate({ entries: [], counts: { nights: 8, openNights: 6, venues: 3, ranked: 0, shown: 0, hiddenDoNotContact: 0 } }), loadError: false, artistId: "test-band", canManage: true });
  assert.match(text(allLeftOut), /Every venue is in progress, past your drive limit, outside your regions, or missing a drive time or region\. Check Left out below\./);
  const failed = component.render({ slate: null, loadError: true, artistId: "test-band", canManage: true });
  assert.match(text(failed), /Best dates could not be loaded\. Reload to try again\./);
  const source = readFileSync(new URL("../src/app/(app)/booking-campaigns/best-dates-card.tsx", import.meta.url), "utf8");
  assert.deepEqual(bookingCopyLintViolations(source), []);
  assert.doesNotMatch(source, /—/);
  assert.doesNotMatch(source, /mailto:|\/send\b|outbound|\/approve\b/, "the card only stages; it never calls a send or approve route");
});

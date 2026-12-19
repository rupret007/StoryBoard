import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations, weekendBoard } from "@storyboard/shared";
import { elements, loadWebModule } from "./component-harness.mjs";

const { WeekendBoardCard } = loadWebModule("../src/app/(app)/booking-campaigns/weekend-board-card.tsx", {
  imports: { "@storyboard/ui": { SurfaceCard: "section" }, "next/link": { default: "a" } }
});

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const render = (node) => {
  // Expand function components so nested nights render.
  const expand = (value) => {
    if (Array.isArray(value)) return value.map(expand);
    if (!value || typeof value !== "object") return value;
    if (typeof value.type === "function") return expand(value.type(value.props));
    return { ...value, props: value.props ? { ...value.props, children: expand(value.props.children) } : value.props };
  };
  return expand(node);
};

const board = () => ({
  ...weekendBoard({
    today: "2026-12-04", weeks: 2,
    gigs: [{ date: "2026-12-04", eventId: "e 1", title: "Friday show", venueName: "Example Hall", status: "confirmed" }],
    bookings: [{ date: "2026-12-05", opportunityId: "o2", title: "Example Room show", stage: "hold" }, { date: "2026-12-11", opportunityId: "o3", title: "Example Bar show", stage: "conversation" }],
    away: [{ date: "2026-12-05", name: "Sam" }, { date: "2026-12-12", name: "Alex" }]
  }),
  timezone: "America/Chicago", weeks: 2
});

test("each night shows its state, what holds it, and who is away", () => {
  const tree = render(WeekendBoardCard({ board: board(), loadError: false }));
  const nights = elements(tree).filter(({ props }) => props?.["data-testid"] === "weekend-night");
  assert.deepEqual(nights.map(({ props }) => props["data-state"]), ["booked", "held", "open", "away"]);
  const all = text(tree);
  assert.match(all, /1\s*open,\s*1\s*held,\s*1\s*booked,\s*1\s*with someone away/);
  assert.match(all, /draft a pitch for an open night/);
  assert.match(all, /Example Room show\s*\(\s*On hold\s*\)/);
  assert.match(all, /In talks:\s*Example Bar show/);
  assert.match(all, /Away:\s*Sam/);
  assert.match(all, /One booked, held or offered night has\s+someone away/);
  assert.doesNotMatch(all, /offer pending/, "no offer line when there are no offers");
  assert.equal(elements(tree).filter(({ props }) => props?.role === "note").length, 1);
  const link = elements(tree).find(({ type, props }) => type === "a" && props?.href);
  assert.equal(link.props.href, "/operations/events/e%201");
  assert.equal(elements(tree).filter(({ type }) => type === "button" || type === "form").length, 0, "read-only");
  assert.match(all, /America\/Chicago/);
});

test("a load failure is plain and nothing open means no pitch nudge", () => {
  assert.match(text(render(WeekendBoardCard({ board: null, loadError: true }))), /could not be loaded/);
  const full = board();
  full.counts = { ...full.counts, open: 0, conflicts: 0 };
  const all = text(render(WeekendBoardCard({ board: full, loadError: false })));
  assert.doesNotMatch(all, /draft a pitch for an open night|booked, held or offered night/);
});

test("a night with a live offer reads Offer pending and links to the offer with a 44px target", () => {
  const offered = {
    ...weekendBoard({
      today: "2026-12-04", weeks: 2, gigs: [], bookings: [], away: [],
      offers: [{ date: "2026-12-11", dealId: "deal-1", title: "Example Amp offer", feeMinor: 60000, currency: "USD", move: { action: "accept", label: "Accept" } }]
    }),
    timezone: "America/Chicago", weeks: 2
  };
  const tree = render(WeekendBoardCard({ board: offered, loadError: false }));
  const nights = elements(tree).filter(({ props }) => props?.["data-testid"] === "weekend-night");
  assert.deepEqual(nights.map(({ props }) => props["data-state"]), ["open", "open", "offer_pending", "open"]);
  const all = text(tree);
  assert.match(all, /1\s*offer pending,/);
  assert.match(all, /Offer pending/);
  assert.match(all, /Next:\s*Accept/);
  const link = elements(tree).find(({ type, props }) => type === "a" && /deal-1/.test(props?.href ?? ""));
  assert.ok(link, "the offer links to its deal");
  assert.match(link.props.className, /\bmin-h-11\b/);
  assert.deepEqual(bookingCopyLintViolations(all), []);
});

test("the page loads the board separately and the copy stays neutral", () => {
  const page = readFileSync(new URL("../src/app/(app)/booking-campaigns/page.tsx", import.meta.url), "utf8");
  assert.match(page, /serverApiFetch<WeekendBoardView>\("\/weekend-board", readOptions\)/);
  assert.match(page, /catch \{\n\s*weekendLoadError = true;/);
  assert.match(page, /<WeekendBoardCard board=\{weekendBoard\} loadError=\{weekendLoadError\} \/>/);
  const source = readFileSync(new URL("../src/app/(app)/booking-campaigns/weekend-board-card.tsx", import.meta.url), "utf8");
  assert.deepEqual(bookingCopyLintViolations(source), []);
  assert.deepEqual(bookingCopyLintViolations(text(render(WeekendBoardCard({ board: board(), loadError: false })))), []);
});

import assert from "node:assert/strict";
import test from "node:test";
import { bookingCopyLintViolations, tripRoutes } from "@storyboard/shared";
import { elements, loadWebModule } from "./component-harness.mjs";

const { TripRoutesCard } = loadWebModule("../src/app/(app)/booking-campaigns/trip-routes-card.tsx", {
  imports: { "@storyboard/ui": { SurfaceCard: "section" }, "next/link": { default: "a" } }
});

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const render = (node) => {
  const expand = (value) => {
    if (Array.isArray(value)) return value.map(expand);
    if (!value || typeof value !== "object") return value;
    if (typeof value.type === "function") return expand(value.type(value.props));
    return { ...value, props: value.props ? { ...value.props, children: expand(value.props.children) } : value.props };
  };
  return expand(node);
};

const hall = { id: "v-hall", name: "Example Hall", city: "Austin", region: "TX", lat: 30.2672, lng: -97.7431 };
const view = () => ({
  ...tripRoutes({
    today: "2027-03-01",
    anchors: [{ id: "event:e1", kind: "confirmed", date: "2027-03-13", title: "Spring show", venue: hall }],
    busyDates: ["2027-03-13", "2027-03-14"],
    away: { "2027-03-15": ["Sam"] },
    venues: [{ id: "near", name: "Example Room", city: "Austin", region: "TX", lat: 30.3, lng: -97.75, doNotContact: false, activeStage: null, fitScore: 70 }]
  }),
  timezone: "America/Chicago", truncated: false
});

test("shows each anchor, its open nights with nearby venues and reasons, and what is not open", () => {
  const tree = render(TripRoutesCard({ trips: view(), loadError: false }));
  const words = text(tree);
  assert.match(words, /Route a trip/);
  assert.match(words, /Nothing is held, drafted or sent\./);
  assert.match(words, /Sat, Mar 13\s*:\s*Spring show\s+at\s+Example Hall\s*,\s*Austin\s*\(\s*confirmed\s*\)/);
  assert.match(words, /Fri, Mar 12\s+is open\.\s*The night before your confirmed show at Example Hall/);
  assert.match(words, /Example Room/);
  assert.match(words, /miles from Example Hall; your rating 70\/100/);
  assert.match(words, /Not open:\s*Sun, Mar 14 \(Already booked or held\); Mon, Mar 15 \(Sam away\)/);
  assert.match(words, /Thu, Mar 11\s+is open\.\s*2 nights before your confirmed show/);
  const links = elements(tree).filter(({ type }) => type === "a").map(({ props }) => props.href);
  assert.ok(links.includes("/venues?venue=near"));
  assert.equal(elements(tree).filter(({ type }) => type === "button" || type === "form").length, 0, "no actions: ideas only");
  assert.deepEqual(bookingCopyLintViolations(words), []);
});

test("empty and failed loads say so plainly", () => {
  const empty = text(render(TripRoutesCard({ trips: { routes: [], generatedFor: "2027-03-01", timezone: "UTC", truncated: false }, loadError: false })));
  assert.match(empty, /No confirmed or held dates with a venue in the next 120 days\./);
  const failed = text(render(TripRoutesCard({ trips: null, loadError: true })));
  assert.match(failed, /could not be loaded/);
});

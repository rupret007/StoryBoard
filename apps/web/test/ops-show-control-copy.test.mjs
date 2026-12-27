import assert from "node:assert/strict";
import test from "node:test";
import * as shared from "@storyboard/shared";
import { elements, loadWebModule } from "./component-harness.mjs";

const icon = () => null;
const { OperationsShowControl } = loadWebModule("../src/app/(app)/operations/operations-show-control.tsx", {
  globals: { URL },
  imports: {
    "@storyboard/shared": shared,
    "@storyboard/ui": { Badge: "span", SurfaceCard: "surface-card" },
    "lucide-react": { ArrowRight: icon, CalendarDays: icon, ListMusic: icon, Ticket: icon }
  }
});

function texts(node) {
  if (node == null || typeof node === "boolean") return [];
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) return node.flatMap(texts);
  return texts(node.props?.children);
}

function render(overrides = {}) {
  return OperationsShowControl({
    eventsAvailable: true,
    readinessAvailable: true,
    setlistsAvailable: true,
    bookingsAvailable: true,
    events: [
      {
        id: "event-1",
        type: "gig",
        status: "confirmed",
        title: "Example Visual Show",
        startsAt: "2030-06-16T01:00:00Z",
        timezone: "UTC",
        locationName: "Riverside Park"
      }
    ],
    readiness: [],
    setlists: [],
    bookings: [{ id: "booking-1", title: "Example Visual Hall", stage: "conversation" }],
    invoices: [],
    settlements: [],
    accessState: "manage",
    onOpenWorkspace: () => {},
    ...overrides
  });
}

function assertBookingOrder(tree, title) {
  const card = elements(tree).find((element) => element.type === "surface-card" && texts(element).includes("Booking"));
  assert.ok(card, "Shows must render a Booking card");
  const heading = elements(card).find((element) => element.type === "h3");
  assert.equal(texts(heading).join(""), title);

  const note = shared.NO_AUTO_PITCH_COPY;
  const cardText = texts(card).join(" ");
  assert.ok(cardText.includes(title), cardText);
  assert.equal(cardText.split(note).length - 1, 1, cardText);
  assert.ok(cardText.indexOf(note) > cardText.indexOf(title), cardText);
  const pageText = texts(tree).join(" ");
  assert.ok(pageText.indexOf(note) > pageText.indexOf(title), pageText);
}

test("the Shows header leaves the no-send note to the Booking card", () => {
  const tree = render();
  const header = elements(tree).find((element) => element.type === "header");
  assert.ok(header, "Shows must render a header");
  assert.ok(!texts(header).join(" ").includes(shared.NO_AUTO_PITCH_COPY));
  assertBookingOrder(tree, "Example Visual Hall");
});

test("with no gig, only the primary action asks the band to add one", () => {
  const empty = render({ events: [], bookings: [] });
  const actions = elements(empty).filter((element) => element.type === "button" || element.type === "a");
  assert.equal(actions.length, 1);
  assert.equal(actions[0].props["data-testid"], "ops-show-control-primary");
  assert.ok(texts(actions[0]).includes("Add an event"));

  for (const tree of [empty, render({ events: [] })]) {
    const cards = elements(tree).filter((element) => element.type === "surface-card");
    const showCard = cards.find((card) => texts(card).includes("Show"));
    const setCard = cards.find((card) => texts(card).includes("Set"));
    assert.ok(showCard && setCard, "the empty Show and Set cards must both still render");
    assert.notEqual(showCard, setCard);
    assert.match(texts(showCard).join(" "), /No upcoming or live gig is recorded/);
    assert.match(texts(setCard).join(" "), /Waiting for a show/);
    assert.doesNotMatch(texts([showCard, setCard]).join(" "), /\b(?:add|record)\b/i);
  }
});

test("Shows names the cards in plain language", () => {
  const pageText = texts(render()).join(" ");
  assert.doesNotMatch(pageText, /what['’]s recorded/i);
  assert.doesNotMatch(pageText, /why this action is first/i);
  assert.doesNotMatch(pageText, /show, set, and booking records support the priority above/i);
  assert.doesNotMatch(pageText, /these cards are evidence/i);
  assert.match(pageText, /Show, set, and booking details/);
});

test("booking actions keep their instructions and show the no-send note only after the title", () => {
  for (const stage of ["outreach", "target", "hold", "offer"]) {
    const tree = render({ bookings: [{ id: "booking-1", title: "Example Visual Hall", stage }] });
    assertBookingOrder(tree, "Example Visual Hall");
    const next = elements(tree).find((element) => element.props["data-testid"] === "ops-show-control-next");
    const instruction = shared.bookingStageNextAction(stage).nextAction.split(shared.NO_AUTO_PITCH_COPY)[0].trim();
    assert.equal(texts(next).join(" ").trim(), instruction);
  }
});

test("empty and unavailable bookings still put their status before the no-send note", () => {
  assertBookingOrder(render({ bookings: [] }), "No open pipeline work");
  assertBookingOrder(render({ bookingsAvailable: false }), "Booking list couldn't be loaded");
});

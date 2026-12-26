import assert from "node:assert/strict";
import test from "node:test";
import * as shared from "@storyboard/shared";
import { elements, loadWebModule } from "./component-harness.mjs";

const icon = () => null;
const { OperationsShowControl } = loadWebModule("../src/app/(app)/operations/operations-show-control.tsx", {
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
        locationName: "Example Visual Hall"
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

function bookingCardText(tree) {
  const cards = elements(tree).filter((element) => element.type === "surface-card");
  const bookingCard = cards.find((card) => texts(card).includes("Booking"));
  assert.ok(bookingCard, "Shows must render a Booking card");
  return texts(bookingCard).join(" ");
}

function headerText(tree) {
  const header = elements(tree).find((element) => element.type === "header");
  assert.ok(header, "Shows must render a header");
  return texts(header).join(" ");
}

test("the Shows header carries no no-send disclaimer ahead of the next action and the record", () => {
  const disclaimer = shared.NO_AUTO_PITCH_COPY;
  const tree = render();

  assert.ok(!headerText(tree).includes(disclaimer), `disclaimer still rendered in the Shows header: ${headerText(tree)}`);

  // Conversation-stage next action does not repeat the note, so the first one on the page is the
  // Booking card note. It must come after the venue or pitch name, never before it.
  const pageText = texts(tree).join(" ");
  assert.ok(
    pageText.indexOf(disclaimer) > pageText.indexOf("Example Visual Hall"),
    `disclaimer rendered before the booking title: ${pageText}`
  );
});

test("with no recorded gig the empty Show and Set cards stay separate", () => {
  const cards = elements(render({ events: [] })).filter((element) => element.type === "surface-card");
  const showCard = cards.find((card) => texts(card).includes("Show"));
  const setCard = cards.find((card) => texts(card).includes("Set"));
  assert.ok(showCard && setCard, "the empty Show and Set cards must both still render");
  assert.notEqual(showCard, setCard);
  assert.match(texts(showCard).join(" "), /No upcoming or live gig is recorded/);
  assert.match(texts(setCard).join(" "), /Waiting for a show/);
});

test("Shows drops the robotic heading block and leads the Booking card with the real record", () => {
  const pageText = texts(render()).join(" ");
  assert.doesNotMatch(pageText, /what['’]s recorded/i);
  assert.doesNotMatch(pageText, /why this action is first/i);
  assert.doesNotMatch(pageText, /these cards are evidence/i);
  assert.match(pageText, /Show, set, and booking details/);
});

test("the no-send disclaimer never renders before the booking title", () => {
  const disclaimer = shared.NO_AUTO_PITCH_COPY;

  // A stage whose next action does not repeat the note: the card note must follow the title.
  const withCardNote = bookingCardText(render());
  assert.ok(withCardNote.includes(disclaimer), "the Booking card must still carry the no-send note");
  assert.ok(
    withCardNote.indexOf(disclaimer) > withCardNote.indexOf("Example Visual Hall"),
    `disclaimer rendered before the booking title: ${withCardNote}`
  );

  // A stage whose next action already says it: the note is not duplicated, and still follows the title.
  const outreach = bookingCardText(
    render({ bookings: [{ id: "booking-1", title: "Example Visual Hall", stage: "outreach" }] })
  );
  assert.equal(outreach.split(disclaimer).length - 1, 1, `note rendered twice: ${outreach}`);
  assert.ok(outreach.indexOf(disclaimer) > outreach.indexOf("Example Visual Hall"));

  // No open booking work: the fallback title still comes first.
  const empty = bookingCardText(render({ bookings: [] }));
  assert.ok(empty.indexOf(disclaimer) > empty.indexOf("No open pipeline work"), empty);

  // Booking list unavailable: same rule.
  const unavailable = bookingCardText(render({ bookingsAvailable: false }));
  assert.ok(unavailable.indexOf(disclaimer) > unavailable.indexOf("Booking list couldn't be loaded"), unavailable);
});

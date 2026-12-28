import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(webRoot, "../..");
const shared = await import(pathToFileURL(join(repoRoot, "packages/shared/dist/index.js")).href);

function source(relativePath) {
  return readFileSync(join(repoRoot, relativePath), "utf8");
}

test("S08 ops next-action and booking-stage review use person-shaped no-auto-pitch copy", () => {
  const operatorCopy = source("packages/shared/src/operator-copy.ts");
  assert.match(
    operatorCopy,
    /export const NO_AUTO_PITCH_COPY =\s*"BandDuder will not send a pitch; a person still books"/
  );

  const nextAction = source("packages/shared/src/ops-next-action.ts");
  assert.match(nextAction, /import \{ NO_AUTO_PITCH_COPY \} from "\.\/operator-copy"/);
  assert.match(nextAction, /When you are ready, add this room to a pitch campaign\. \$\{NO_AUTO_PITCH_COPY\}\./);
  assert.match(nextAction, /Record outreach when you are ready\. \$\{NO_AUTO_PITCH_COPY\}\./);
  assert.match(nextAction, /Confirm the date when you are ready\. Confirming creates a gig\. \$\{NO_AUTO_PITCH_COPY\}\./);
  assert.match(
    nextAction,
    /Confirm this booking to create a reviewable approval when you are ready\. \$\{NO_AUTO_PITCH_COPY\}\./
  );
  assert.doesNotMatch(nextAction, /Travis/);

  const review = source("packages/shared/src/booking-stage-review.ts");
  assert.match(review, /bookingStageReviewCopy/);
  assert.match(review, /NO_AUTO_PITCH_COPY/);
  assert.match(review, /after the booker has confirmed/);
  assert.match(review, /When you are ready, closing ends this opportunity's pipeline history/);
  assert.match(review, /When you are ready, this records the stage only/);
  assert.doesNotMatch(review, /Travis/);

  const confirmed = shared.bookingStageReviewCopy("confirmed");
  const closed = shared.bookingStageReviewCopy("closed");
  const other = shared.bookingStageReviewCopy("outreach");
  assert.ok(confirmed.includes(shared.NO_AUTO_PITCH_COPY));
  assert.match(confirmed, /after the booker has confirmed/);
  assert.ok(closed.includes(shared.NO_AUTO_PITCH_COPY), "Closed-stage review must render NO_AUTO_PITCH_COPY");
  assert.match(closed, /when you are ready/i);
  assert.match(closed, /does not cancel an existing gig or send a message/);
  assert.ok(other.includes(shared.NO_AUTO_PITCH_COPY));
  assert.match(other, /when you are ready/i);
  for (const copy of [confirmed, closed, other, shared.BOOKING_TERMS_APPLIED_COPY]) {
    assert.doesNotMatch(copy, /Travis/i);
  }

  const editor = source("apps/web/src/app/(app)/booking/booking-stage-editor.tsx");
  assert.match(editor, /bookingStageReviewCopy\(review\.stage\)/);
  assert.match(editor, /data-testid="booking-stage-review-copy"/);
  assert.doesNotMatch(editor, /Travis/);

  const inbox = source("apps/web/src/app/(app)/booking-inbox/booking-inbox-client.tsx");
  assert.match(inbox, /BOOKING_TERMS_APPLIED_COPY/);
  assert.doesNotMatch(inbox, /Travis/);
  assert.ok(shared.BOOKING_TERMS_APPLIED_COPY.includes(shared.NO_AUTO_PITCH_COPY));
  assert.match(shared.BOOKING_TERMS_APPLIED_COPY, /when you are ready/i);

  const showControl = source("apps/web/src/app/(app)/operations/operations-show-control.tsx");
  assert.match(showControl, /Nothing needs attention\./);
  assert.doesNotMatch(showControl, /Current records|No recorded action right now|Review what's recorded below|invent work to fill an empty queue/i);
  assert.match(showControl, /"Open day-of view"/);
  assert.match(showControl, /"Check the schedule and lineup for this show\."/);
  assert.match(showControl, />\s*Add an event\s*</);
});

const { OperationsShowControl } = loadWebModule("../src/app/(app)/operations/operations-show-control.tsx", {
  globals: { URL },
  imports: { "@storyboard/ui": { Badge: "span", SurfaceCard: "article" } }
});

test("Shows leads with the show and its local date when nothing needs attention", () => {
  const show = {
    id: "gig", type: "gig", status: "confirmed", title: "Harbor Night",
    startsAt: "2099-04-12T01:00:00Z", timezone: "America/Chicago"
  };
  const render = (events, bookingsAvailable = true) => renderToStaticMarkup(OperationsShowControl({
    accessState: "manage", eventsAvailable: true, readinessAvailable: true, setlistsAvailable: true,
    bookingsAvailable, events, setlists: [], invoices: [], settlements: [], bookings: [],
    readiness: [{ eventId: show.id, status: "ready", gaps: [], score: 100 }]
  })).split('data-testid="ops-show-control-posture"')[0];

  const lead = render([show]);
  assert.match(lead, /Harbor Night.*Apr 11, 2099.*Nothing needs attention\./);
  assert.doesNotMatch(lead, /Current records|recorded action|empty queue|One clear next move|Do this next|Add an event/i);
  const unavailable = render([show], false);
  assert.match(unavailable, /Harbor Night.*Apr 11, 2099.*Refresh Shows/);
  assert.doesNotMatch(unavailable, /Nothing needs attention/);
  assert.match(render([]), /<button[^>]*>Add an event<\/button>/);
});

test("Shows only gives the all-clear for a ready assessment belonging to this gig", () => {
  const show = {
    id: "gig", type: "gig", status: "confirmed", title: "Harbor Night",
    startsAt: "2099-04-12T01:00:00Z", timezone: "America/Chicago"
  };
  const render = (readiness) => renderToStaticMarkup(OperationsShowControl({
    accessState: "manage", eventsAvailable: true, readinessAvailable: true, setlistsAvailable: true,
    bookingsAvailable: true, events: [show], readiness, setlists: [], invoices: [], settlements: [], bookings: []
  }));
  for (const rows of [[], [{ eventId: "another-gig", status: "ready", gaps: [], score: 100 }]]) {
    const html = render(rows);
    assert.doesNotMatch(html, /Nothing needs attention/);
    assert.match(html, /Harbor Night.*Apr 11, 2099.*No readiness check for this show yet/);
    assert.equal(html.match(/No readiness/gi)?.length, 1);
  }
  assert.doesNotMatch(render([{ eventId: show.id, status: "attention", gaps: [], score: 75 }]), /Nothing needs attention/);
});

test("Shows leads an actionable gig with its name and local time, then the step and one action", () => {
  const html = renderToStaticMarkup(OperationsShowControl({
    accessState: "manage", eventsAvailable: true, readinessAvailable: true, setlistsAvailable: true,
    bookingsAvailable: true, setlists: [], invoices: [], settlements: [],
    bookings: [{ id: "pitch", title: "The Lantern Room", stage: "offer", targetDate: "2027-03-12" }],
    events: [{ id: "gig", type: "gig", status: "confirmed", title: "Harbor Night",
      startsAt: "2099-04-12T01:00:00Z", timezone: "America/Chicago" }],
    readiness: [{ eventId: "gig", status: "attention", score: 75,
      gaps: [{ code: "setlist_missing", nextAction: "Choose the set for this show." }] }]
  }));
  assert.doesNotMatch(html, /One clear next move|Do this next/);
  assert.match(html, /<h2[^>]*>Harbor Night<.*Apr 11, 2099.*Choose a setlist and check how long it runs.*<button[^>]*>Attach a setlist</);
  assert.equal(html.match(/Attach a setlist/g)?.length, 1);
  const booking = html.split('<section aria-label="Booking"')[1];
  assert.match(booking, /^[^>]*><h3[^>]*>The Lantern Room<\/h3>/);
  assert.match(booking, /The Lantern Room.*Offer.*Mar 12, 2027.*Review terms with the venue/);
  assert.doesNotMatch(booking, /will not send a pitch|a person still books|<button|<a /i);
});

test("Shows displays a Set card only when there is a show to plan", () => {
  const render = (events) => renderToStaticMarkup(OperationsShowControl({
    accessState: "manage", eventsAvailable: true, readinessAvailable: true, setlistsAvailable: true,
    bookingsAvailable: true, events, readiness: [], setlists: [], invoices: [], settlements: [],
    bookings: [{ id: "pitch", title: "The Lantern Room", stage: "offer" }]
  }));
  const noShow = render([]);
  assert.match(noShow, /The Lantern Room.*No upcoming shows/);
  assert.match(noShow, /aria-label="Booking"[^>]*><h2[^>]*>The Lantern Room/);
  assert.doesNotMatch(noShow, />Set<|Waiting for a show/);

  const withShow = render([{
    id: "gig", type: "gig", status: "confirmed", title: "Spring show", startsAt: "2099-03-12T21:00:00Z"
  }]);
  assert.match(withShow, /Spring show.*No setlist assigned/);
  assert.doesNotMatch(noShow, /No setlist assigned/);
});

for (const [stage, step] of [
  ["target", "Mark this as Pitched after you contact the venue"],
  ["outreach", "Check the pitch in Campaigns"],
  ["conversation", "Check for replies"],
  ["offer", "Review offer"],
  ["hold", "once the venue agrees to the date and terms"]
]) {
  test(`Shows names the booking before any no-send note for ${stage}`, () => {
    const html = renderToStaticMarkup(OperationsShowControl({
      accessState: "manage", eventsAvailable: true, readinessAvailable: true, setlistsAvailable: true,
      bookingsAvailable: true, events: [], readiness: [], setlists: [], invoices: [], settlements: [],
      bookings: [
        { id: "other", title: "Another room", stage: "target", targetDate: "2027-04-11" },
        { id: "pitch", title: "The Lantern Room", stage, targetDate: "2027-03-12T00:00:00Z", campaignRecipients: [{ id: "contact" }] }
      ]
    }));
    assert.doesNotMatch(html, /One clear next move|Do this next/);
    assert.equal(html.match(/The Lantern Room/g)?.length, 1, "Show the active booking once");
    assert.match(html, /<h2[^>]*>The Lantern Room<.*Mar 12, 2027.*ops-show-control-primary/);
    const booking = html.match(/<article\b.*?<\/article>/gs)?.find(card => card.includes('aria-label="Booking"'));
    assert.ok(booking, "Expected a Booking card");
    const title = booking.indexOf("The Lantern Room");
    const note = booking.indexOf(shared.NO_AUTO_PITCH_COPY);
    assert.ok(title >= 0, "Expected the booking title");
    assert.ok(note < 0 || title < note, "Booking title must precede the first no-send note");
    assert.ok(booking.includes(shared.bookingStageLabel(stage)));
    const day = booking.indexOf("Mar 12, 2027");
    assert.ok(title < day && day < booking.indexOf(step), "Expected the selected booking’s date and stage-specific next step");
    assert.doesNotMatch(booking, /Apr 11|open ·|will not send a pitch/i);
    const firstNote = html.indexOf(shared.NO_AUTO_PITCH_COPY);
    assert.ok(firstNote < 0 || html.indexOf("The Lantern Room") < firstNote, "Nothing on Shows may put the no-send note ahead of the booking");
    assert.doesNotMatch(html, /What(?:&#x27;|')s recorded|Why this action is first|Show, set, and booking records support the priority above/i);
  });
}

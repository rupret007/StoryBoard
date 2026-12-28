import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

test("Duder leads with the venue and next step before any disclaimer, once", () =>
  checkPitchAnswer({ artistName: "River Crossing" }));

test("Home leads with the venue and next step before any disclaimer, once", () =>
  checkPitchAnswer({ variant: "home" }));

async function checkPitchAnswer(props) {
  const venue = {
    venueName: "The Lantern Room", recordId: "room", href: "/prospects#prospect-room",
    bucket: "ready_for_review", evidenceKind: "gmail_draft", evidenceDate: "2026-12-24",
    action: "Open the Gmail draft and decide whether a person should send it.",
    reason: "A Gmail draft exists from 2026-12-24. Creating the draft did not send it."
  };
  const stateDetail = "Tulsa. This read did not call a model, send mail, write a calendar event, or contact a venue.";
  const result = {
    bandName: "River Crossing", mode: "deterministic", proposal: null,
    answer: stateDetail + "\n• " + venue.venueName + " - " + venue.action + " Evidence: gmail_draft",
    marketPitch: { city: "Tulsa", state: "ready", incomplete: false, stateDetail, venues: [venue] },
    citations: [{ id: venue.recordId, label: venue.venueName, href: venue.href }]
  };
  const html = await renderAnswer(props, "Who should we pitch in Tulsa?", result);
  const text = html.replace(/<[^>]*>/g, " ");
  const answer = text.indexOf(venue.venueName);
  assert.ok(answer >= 0);
  const next = text.search(/decide whether to send/i);
  assert.doesNotMatch(next < 0 ? text : text.slice(0, next), /did not call|nothing (?:was|has been)|does not send|no AI key|recorded facts only|no model|I (?:didn’t|haven’t) (?:send|sent)/i);
  assert.ok(next > answer);
  assert.doesNotMatch(text, /gmail_draft|Evidence:|Ready for human review/);
  assert.equal(html.split('href="' + venue.href + '"').length - 1, 1);
}

const draftDisclaimer = /private draft|nothing (?:booked|sent|has|was|is)|did not (?:book|send)|haven[’']t (?:booked|sent)|this draft stays/i;
const plan = {
  today: "2027-03-25", signOff: "",
  request: { city: "Tulsa", month: "March", year: "2027", days: [5], slot: "opening" }
};

test("Duder shows the hold and the band’s decision before any draft disclaimer", async () => {
  const calendar = {
    city: "Tulsa", today: plan.today, zone: "America/Chicago",
    nights: [{ date: "2027-03-26", sources: [{ kind: "hold", href: "/booking#hold" }] }]
  };
  const html = await renderAnswer({}, "Find us a Friday opening slot in Tulsa in March 2027", {
    bandName: "River Crossing", bookingPlan: { ...plan, calendar }
  }, { Date: class extends Date { constructor() { super("2027-03-25T15:00:00Z"); } } });
  const text = html.replace(/<[^>]*>/g, " ");
  const hold = text.indexOf("Fri, Mar 26, 2027");
  assert.ok(hold >= 0);
  assert.doesNotMatch(text.slice(0, hold), draftDisclaimer);
  assert.match(text, /review the hold with the band, then decide which dates to offer/i);
  const note = text.indexOf("This draft stays on this page");
  assert.ok(note > hold && note > text.indexOf("decide which dates to offer"));
  assert.equal(html.split('href="/booking#hold"').length - 1, 1);
});

test("Duder asks for the missing year before the fields or a disclaimer", async () => {
  const html = await renderAnswer({}, "Find us a Friday opening slot in Tulsa in March", {
    bandName: "River Crossing", bookingPlan: { ...plan, request: { ...plan.request, year: "" } }
  });
  const question = html.indexOf("Which year");
  assert.ok(question >= 0 && question < html.indexOf("Destination city"));
  assert.doesNotMatch(html.slice(0, question), draftDisclaimer);
});

async function renderAnswer(props, question, result, globals = {}) {
  let panel;
  const { AskStoryBoardPanel } = loadWebModule("../src/app/(app)/manager/ask-storyboard-panel.tsx", {
    globals: { AbortSignal, ...globals },
    imports: {
      react: {
        useState: value => panel.useState(value), useRef: value => panel.useRef(value), useEffect() {}
      },
      "@/components/visible-band": { useVisibleBand: () => "band" },
      "@/lib/api": { scopedApiFetch: () => async () => result },
      "@/components/approval-card/inline-approval-card": { InlineApprovalCard: "div" }
    }
  });
  panel = mountComponent(AskStoryBoardPanel);
  const render = () => panel.render({ artistId: "band", ...props });
  elements(render()).find(node => node.type === "input").props.onChange({ target: { value: question } });
  elements(render()).find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  return renderToStaticMarkup(render());
}

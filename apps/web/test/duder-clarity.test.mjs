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
  let panel;
  const { AskStoryBoardPanel } = loadWebModule("../src/app/(app)/manager/ask-storyboard-panel.tsx", {
    globals: { AbortSignal },
    imports: {
      react: {
        useState: value => panel.useState(value), useRef: value => panel.useRef(value), useEffect() {}
      },
      "@/components/visible-band": { useVisibleBand: () => "band" },
      "@/lib/api": { scopedApiFetch: () => async () => result },
      "./booking-request-editor": { BookingRequestEditor: "div" },
      "@/components/approval-card/inline-approval-card": { InlineApprovalCard: "div" }
    }
  });
  panel = mountComponent(AskStoryBoardPanel);
  const render = () => panel.render({ artistId: "band", ...props });
  elements(render()).find(node => node.type === "input").props.onChange({ target: { value: "Who should we pitch in Tulsa?" } });
  elements(render()).find(node => node.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  const html = renderToStaticMarkup(render());
  const text = html.replace(/<[^>]*>/g, " ");
  const answer = text.indexOf(venue.venueName);
  assert.ok(answer >= 0);
  const next = text.search(/decide whether to send/i);
  assert.doesNotMatch(next < 0 ? text : text.slice(0, next), /did not call|nothing (?:was|has been)|does not send|no AI key|recorded facts only|no model|I (?:didn’t|haven’t) (?:send|sent)/i);
  assert.ok(next > answer);
  assert.doesNotMatch(text, /gmail_draft|Evidence:|Ready for human review/);
  assert.equal(html.split('href="' + venue.href + '"').length - 1, 1);
}

import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const desk = {
  version: "market_pitch_desk_v1",
  externalWrites: false,
  state: "ready",
  stateDetail: "Example City push on 2026-06-15. This read did not call a model.",
  incomplete: false,
  counts: { follow_up_due: 0, ready_for_review: 1, awaiting_reply: 0, needs_research: 0, blocked: 0 },
  brief: "Example Room — Ready for human review.",
  scope: {
    artistId: "band-a", memberId: "member-a", role: "member",
    market: { sprintId: "sprint-1", name: "Example City push", city: "Example City", region: "EX" },
    dateWindow: { start: "2026-06-01", end: "2026-08-31" },
    bandLocalDay: "2026-06-15",
    sender: { state: "connected", label: "band@example.test" }
  },
  venues: [{
    bucket: "ready_for_review",
    venueName: "Example Room",
    action: "Prepare a pitch for human review.",
    reason: "This room is qualified. Nothing has been sent.",
    evidenceDate: null,
    evidenceKind: "qualified_prospect",
    states: ["qualified_prospect"],
    sender: "band@example.test",
    href: "/prospects#prospect-room-1",
    recordId: "room-1",
    stale: false
  }]
};

function view(props) {
  const { MarketPitchDeskView } = loadWebModule("../src/app/(app)/manager/market-pitch-desk-card.tsx", {
    imports: { "@/lib/api": { scopedApiFetch: () => { throw new Error("the view does not fetch"); } } }
  });
  return MarketPitchDeskView(props);
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string")).join(" ");

test("the next action opens the scoped prospect and the brief can be copied", () => {
  let copied = 0;
  const tree = view({ desk, error: null, copied: false, onCopy: () => { copied += 1; } });
  const link = elements(tree).find((node) => node.type === "a");
  assert.equal(link.props.href, "/prospects#prospect-room-1");
  assert.match(text(link), /Example Room/);
  const button = elements(tree).find((node) => node.type === "button");
  assert.match(text(button), /Copy brief/);
  button.props.onClick();
  assert.equal(copied, 1);
  assert.match(text(tree), /did not call a model/);
  assert.doesNotMatch(text(tree), /band-b|Secret Other/);
});

test("loading, error, and empty states stay explicit", () => {
  assert.match(text(view({ desk: null, error: null, copied: false, onCopy() {} })), /Checking recorded rooms/);
  const failed = view({ desk: null, error: "The market list could not be loaded.", copied: false, onCopy() {} });
  assert.equal(elements(failed).find((node) => node.props?.role === "alert").props.children, "The market list could not be loaded.");
  const empty = view({
    desk: { ...desk, state: "empty", venues: [], stateDetail: "No rooms are recorded. An empty list is not a green light." },
    error: null, copied: false, onCopy() {}
  });
  assert.match(text(empty), /not a green light/);
  assert.equal(elements(empty).find((node) => node.type === "a"), undefined);
});

test("each venue shows its real status and next step first, and the mailbox is named once", () => {
  const venue = (recordId, patch) => ({ ...desk.venues[0], recordId, sender: "Disconnected", bucket: "blocked", ...patch });
  const tree = view({ desk: { ...desk, venues: [
    venue("a", { venueName: "Maple Room", evidenceKind: "reply", action: "Read their reply and decide how to answer.", reason: "This venue wrote back." }),
    venue("b", { venueName: "Oak Club", evidenceKind: "hold", action: "Open the hold.", reason: "This venue is holding a date." }),
    venue("c", { venueName: "Elm Bar", evidenceKind: "failed_send", action: "Open the pitch.", reason: "It failed." })
  ] }, error: null, copied: false, onCopy() {} });
  const shown = text(tree);
  assert.match(shown, /Replied/);
  assert.match(shown, /On hold/);
  assert.match(shown, /Needs a check/);
  assert.doesNotMatch(shown, /Blocked/);
  assert.ok(shown.indexOf("Read their reply") < shown.indexOf("This venue wrote back"));
  assert.equal(shown.split("Gmail is disconnected").length - 1, 1);
});

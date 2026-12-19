import assert from "node:assert/strict";
import { test } from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function mount(requests) {
  let component;
  const { OfferCheckCard } = loadWebModule("../src/app/(app)/booking-inbox/offer-check-card.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span" },
      "./counter-offer-drafter": { CounterOfferDrafter: function CounterOfferDrafter() { return null; } },
      "@/lib/api": { scopedApiFetch: (band) => async (path, init) => { requests.push([band, path, init]); } },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: { useState: (initial) => component.useState(initial), useEffect() {} }
    }
  });
  component = mountComponent(OfferCheckCard);
  return component;
}

const check = {
  id: "example-reply", source: "campaign", version: "a".repeat(64), draftBlocked: null, draftWaiting: false,
  evaluation: {
    verdict: "unclear", currency: "USD", dealKind: "door_split",
    takeHome: { lowMinor: 20000, highMinor: 50000 }, payout: { lowMinor: 30000, highMinor: 60000 }, minimumTakeHomeMinor: null,
    reasons: ["The estimate could fall below the fee floor."],
    assumptions: ["Assumes 40–80 paid tickets."], risks: ["No guaranteed performance fee."],
    history: { scope: "venue", source: "settlements", count: 1, medianMinor: 47000, position: "around" },
    members: [{ name: "Example Member", lowMinor: 20000, highMinor: 50000 }],
    nextStep: { kind: "clarify", question: "guarantee" }
  }
};

const text = (node) => {
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node?.props ? text(node.props.children) : "";
};
const button = (tree) => elements(tree).find(({ type }) => type === "button");

test("showing an offer check records only the verdict", () => {
  const events = [];
  let effect = () => {};
  let component;
  const { OfferCheckCard } = loadWebModule("../src/app/(app)/booking-inbox/offer-check-card.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span" },
      "./counter-offer-drafter": { CounterOfferDrafter: function CounterOfferDrafter() { return null; } },
      "@/lib/api": { scopedApiFetch: () => async () => ({}) },
      "@/lib/observability/band-events": {
        captureBandEvent(event, properties) {
          events.push({ event, properties: { ...properties } });
          return { sent: true, properties };
        }
      },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: {
        useState: (initial) => component.useState(initial),
        useEffect(fn) { effect = fn; }
      }
    }
  });
  component = mountComponent(OfferCheckCard);
  const noisy = {
    ...check,
    evaluation: {
      ...check.evaluation,
      verdict: "strong",
      reasons: ["Example Hall offered $400 on 2027-03-13. Email booker@venue.example."],
      assumptions: ["Call +1 214 555 0100"]
    }
  };
  component.render({ check: noisy, artistId: "test-band", canManage: true });
  effect();
  assert.deepEqual(events, [{ event: "offer_evaluated", properties: { verdict: "strong" } }]);
  const payload = JSON.stringify(events);
  for (const secret of ["Example Hall", "400", "2027", "booker@venue.example", "214"]) {
    assert.equal(payload.includes(secret), false, secret);
  }
});

test("the offer card shows a range, its assumptions, member shares and a single draft-only action", async () => {
  const requests = [];
  const component = mount(requests);
  const props = { check, artistId: "example-band", canManage: true };
  const tree = component.render(props);
  assert.match(text(tree), /Offer check Unclear Door split/);
  assert.match(text(tree), /\$200\.00-\$500\.00/);
  assert.match(text(tree), /\$470\.00\s+before band expenses/);
  assert.match(text(tree), /Assumes 40–80 paid tickets.*Example Member/);
  assert.match(text(tree), /No guaranteed performance fee/);
  assert.equal(text(button(tree)), "Prepare clarifying question");
  button(tree).props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [[
    "example-band", "/offer-check/campaign/example-reply/prepare-draft", { method: "POST", json: { version: check.version } }
  ]]);
  assert.match(text(component.render(props)), /Draft waiting in\s+Approvals\s*\. Review pay and contract terms/);
  assert.equal(button(component.render(props)), undefined);
});

test("the estimate details toggle is a full 44px tap target", () => {
  const component = mount([]);
  const summary = elements(component.render({ check, artistId: "example-band", canManage: true })).find(({ type }) => type === "summary");
  assert.match(text(summary), /Estimate details\s+and member shares/);
  assert.match(summary.props.className, /\bmin-h-11\b/);
});

test("strong advice has no acceptance action, and viewers cannot draft", () => {
  const requests = [];
  const component = mount(requests);
  const props = { artistId: "example-band", check, canManage: false };
  assert.equal(button(component.render(props)), undefined);
  const strong = { ...check, evaluation: { ...check.evaluation, verdict: "strong", nextStep: { kind: "accept" } } };
  const tree = component.render({ ...props, check: strong, canManage: true });
  assert.match(text(tree), /Accept after reviewing/);
  assert.equal(button(tree), undefined);
  assert.deepEqual(requests, []);
});

const readyCounters = {
  status: "ready", currency: "USD", floorMinor: 50000, costsMinor: 12400, travelKnown: true, recommended: "target", recommendedBecause: "default",
  options: [
    { tier: "safe", amountMinor: 62500, takeHomeMinor: 50100, members: [{ name: "Example Member", amountMinor: 50100 }], basis: "Floor plus costs." },
    { tier: "target", amountMinor: 72500, takeHomeMinor: 60100, members: [{ name: "Example Member", amountMinor: 60100 }], basis: "15% above safe." },
    { tier: "stretch", amountMinor: 85000, takeHomeMinor: 72600, members: [{ name: "Example Member", amountMinor: 72600 }], basis: "15% above target." }
  ]
};
const drafter = (tree) => elements(tree).find(({ type }) => type?.name === "CounterOfferDrafter");
const belowFloor = (counters) => ({
  ...check,
  counters,
  evaluation: { ...check.evaluation, verdict: "below_floor", nextStep: { kind: "counter", amountMinor: null } }
});

test("with counter options, the drafter replaces the single floor counter and leads the card", () => {
  const component = mount([]);
  const props = { check: belowFloor(readyCounters), artistId: "example-band", canManage: true };
  const tree = component.render(props);
  assert.match(text(tree), /Choose a counter\. Each one keeps the band at or above its floor\./);
  assert.equal(button(tree), undefined, "no second counter button beside the drafter");
  const { props: given } = drafter(tree);
  assert.equal(given.counters, readyCounters);
  assert.equal(given.primary, true);
  assert.equal(given.canPrepare, true);
  assert.equal(given.artistId, "example-band");
  given.onPrepared();
  const waiting = component.render(props);
  assert.match(text(waiting), /Draft waiting in\s+Approvals/);
  assert.equal(drafter(waiting).props.canPrepare, false, "one draft waits at a time");
});

test("a clarifying question stays the next step and counter options sit behind it", () => {
  const component = mount([]);
  const tree = component.render({ check: { ...check, counters: readyCounters }, artistId: "example-band", canManage: true });
  assert.equal(text(button(tree)), "Prepare clarifying question");
  assert.equal(drafter(tree).props.primary, false);
  const viewer = component.render({ check: { ...check, counters: readyCounters }, artistId: "example-band", canManage: false });
  assert.equal(drafter(viewer).props.canPrepare, false);
  const blocked = component.render({ check: { ...check, counters: readyCounters, draftBlocked: "The venue has no contact email." }, artistId: "example-band", canManage: true });
  assert.equal(drafter(blocked).props.canPrepare, false);
});

test("a drop move hides the counter and says why, even when the offer is below the floor", () => {
  const component = mount([]);
  const tree = component.render({
    check: {
      ...belowFloor(readyCounters),
      draftBlocked: "This venue is marked do not contact.",
      move: { action: "drop", label: "Drop", reason: "This venue is marked do not contact.", policy: "next_move_v1" }
    },
    artistId: "example-band", canManage: true
  });
  assert.match(text(tree), /Next move:\s+Drop/);
  assert.match(text(tree), /This venue is marked do not contact/);
  assert.equal(drafter(tree), undefined);
  assert.equal(button(tree), undefined);
  assert.doesNotMatch(text(tree), /Choose a counter/);
  assert.doesNotMatch(text(tree), /Prepare counter/);
});

test("without counter options the card says why and keeps the plain counter question", () => {
  const component = mount([]);
  const tree = component.render({
    check: belowFloor({ status: "unavailable", reason: "Ask the owner to approve the fee floor before drafting a counter." }),
    artistId: "example-band", canManage: true
  });
  assert.equal(drafter(tree), undefined);
  assert.match(text(tree), /Ask whether there’s room to raise the guaranteed fee\. Ask the owner to approve the fee floor/);
  assert.equal(text(button(tree)), "Prepare counter");
});

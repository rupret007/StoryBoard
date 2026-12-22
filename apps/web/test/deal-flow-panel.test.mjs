import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";
import { ApiHttpError } from "../src/lib/api.ts";

const deal = (patch) => ({
  id: "d1", title: "Example Hall offer", status: "proposed", offer: { feeMinor: 40000, currency: "USD", date: "2027-03-13" },
  counter: null, counterWaiting: false, terms: "Two sets", buyerName: "Example Booker", hasBuyerEmail: true,
  opportunity: { id: "o1", title: "Example Hall show", stage: "offer" }, eventId: null, nextStep: "Accept, counter or pass.", ...patch
});

function load(requests, refreshes, respond = async () => ({}), events = []) {
  let component;
  const { DealFlowPanel } = loadWebModule("../src/app/(app)/booking-inbox/deal-flow-panel.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "lucide-react": { Handshake: "svg" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": { ApiHttpError, scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(); } },
      "@/lib/observability/band-events": { captureBandEvent(event, properties) { events.push({ event, properties: { ...properties } }); return { sent: true, properties }; } },
      "./offer-check-card": { OfferCheckCard: () => null },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(DealFlowPanel);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const button = (tree, label) => elements(tree).find(({ type, props }) => type === "button" && text({ type, props }) === label);
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init.method, init.json])));

test("an open offer shows its terms; accepting asks first, then books and says nothing was sent", async () => {
  const requests = [];
  const refreshes = [];
  const events = [];
  const component = load(requests, refreshes, async () => ({}), events);
  const props = { artistId: "test-band", canManage: true, deals: [deal()], loadError: false };
  let tree = component.render(props);
  const all = text(tree);
  assert.match(all, /Offer in/);
  assert.match(all, /\$400\.00 · Saturday, March 13, 2027/);
  assert.match(all, /Accept, counter or pass\./);
  assert.equal(button(tree, "They said yes to our counter"), undefined, "no counter yet");
  button(tree, "Accept their offer").props.onClick();
  assert.deepEqual(requests, [], "the first click only asks");
  tree = component.render(props);
  assert.match(text(elements(tree).find(({ props: p }) => p?.["data-testid"] === "deal-accept-confirm")), /Nothing is sent until you approve it/);
  button(tree, "Yes, book it").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [["test-band", "/deal-flow/d1/accept", "POST", { basis: "their_offer" }]]);
  assert.deepEqual(events, [{ event: "show_created", properties: { status: "confirmed" } }]);
  assert.equal(JSON.stringify(events).includes("Example"), false);
  assert.equal(JSON.stringify(events).includes("400"), false);
  assert.equal(JSON.stringify(events).includes("2027"), false);
  assert.equal(refreshes.length, 1);
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "status")), /waiting in Approvals\.\s+Nothing was sent\./);
});

test("accepting a do-not-contact venue says the show is booked and nothing was prepared", async () => {
  const requests = [];
  const component = load(requests, [], async () => ({ approval: null, draftSkipped: "Example Hall is marked do not contact. Nothing was prepared." }));
  const props = { artistId: "test-band", canManage: true, deals: [deal()], loadError: false };
  button(component.render(props), "Accept their offer").props.onClick();
  button(component.render(props), "Yes, book it").props.onClick();
  await new Promise(setImmediate);
  const status = text(elements(component.render(props)).find(({ props: p }) => p?.role === "status"));
  assert.match(status, /^Booked Example Hall offer\.\s+Example Hall is marked do not contact\.\s+Nothing was prepared\./);
  assert.doesNotMatch(status, /waiting in Approvals/);
});

test("a refreshed offer must be reviewed again before confirming its changed terms", async () => {
  const requests = [];
  const component = load(requests, []);
  const props = { artistId: "test-band", canManage: true, deals: [deal({ updatedAt: "2026-12-09T21:00:00Z" })], loadError: false };
  button(component.render(props), "Accept their offer").props.onClick();
  const updatedAt = "2026-12-09T21:10:00Z";
  const refreshed = { ...props, deals: [deal({ updatedAt, offer: { feeMinor: 50000, currency: "USD", date: "2027-03-13" } })] };
  const tree = component.render(refreshed);
  assert.equal(button(tree, "Yes, book it").props.disabled, true);
  assert.match(text(tree), /The offer changed/);
  button(tree, "Accept their offer").props.onClick();
  button(component.render(refreshed), "Yes, book it").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [["test-band", "/deal-flow/d1/accept", "POST", { basis: "their_offer", expectedUpdatedAt: updatedAt }]]);
});

test("a counter goes to Approvals with the fee in cents; one waiting counter hides the button", async () => {
  const requests = [];
  const component = load(requests, []);
  const props = { artistId: "test-band", canManage: true, deals: [deal()], loadError: false };
  button(component.render(props), "Counter").props.onClick();
  let tree = component.render(props);
  const inputs = elements(tree).filter(({ type }) => type === "input" || type === "textarea");
  inputs[0].props.onChange({ target: { value: "500" } });
  inputs[1].props.onChange({ target: { value: "2027-03-20" } });
  inputs[2].props.onChange({ target: { value: "  We can bring backline.  " } });
  tree = component.render(props);
  elements(tree).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [["test-band", "/deal-flow/d1/prepare-counter", "POST", { feeMinor: 50000, date: "2027-03-20", note: "We can bring backline." }]]);

  const waiting = component.render({ ...props, deals: [deal({ status: "negotiating", counter: { feeMinor: 50000, date: null, note: null }, counterWaiting: true, nextStep: "Your counter is waiting in Approvals." })] });
  assert.equal(button(waiting, "Counter"), undefined);
  assert.equal(button(waiting, "They said yes to our counter"), undefined, "cannot accept a counter that has not gone out");
  assert.match(text(waiting), /Your counter:\s+\$500\.00 · Saturday, March 13, 2027/);
  const answered = component.render({ ...props, deals: [deal({ status: "negotiating", counter: { feeMinor: 50000, date: null, note: null }, counterWaiting: false })] });
  button(answered, "They said yes to our counter").props.onClick();
  button(component.render(props), "Yes, book it").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests).at(-1), ["test-band", "/deal-flow/d1/accept", "POST", { basis: "our_counter" }]);
});

test("a counter typed for one venue never carries into another venue's counter", async () => {
  const requests = [];
  const component = load(requests, []);
  const props = {
    artistId: "test-band", canManage: true, loadError: false,
    deals: [deal(), deal({ id: "d2", title: "Example Room offer", opportunity: { id: "o2", title: "Example Room show", stage: "offer" } })]
  };
  const counterButtons = (tree) => elements(tree).filter(({ type, props: p }) => type === "button" && text({ props: p }) === "Counter");
  const fields = (tree) => elements(elements(tree).find(({ type }) => type === "form")).filter(({ type }) => type === "input" || type === "textarea");
  counterButtons(component.render(props))[0].props.onClick();
  let [fee, date, note] = fields(component.render(props));
  fee.props.onChange({ target: { value: "500" } });
  date.props.onChange({ target: { value: "2027-03-20" } });
  note.props.onChange({ target: { value: "Example Hall only: we bring backline." } });

  counterButtons(component.render(props))[0].props.onClick();
  counterButtons(component.render(props))[0].props.onClick();
  assert.deepEqual(fields(component.render(props)).map(({ props: p }) => p.value), ["500", "2027-03-20", "Example Hall only: we bring backline."],
    "closing and reopening the same deal keeps what was typed");

  counterButtons(component.render(props))[1].props.onClick();
  [fee, date, note] = fields(component.render(props));
  assert.deepEqual([fee, date, note].map(({ props: p }) => p.value), ["", "", ""], "another deal starts with a blank counter");
  fee.props.onChange({ target: { value: "300" } });
  elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [["test-band", "/deal-flow/d2/prepare-counter", "POST", { feeMinor: 30000 }]]);

  counterButtons(component.render(props))[0].props.onClick();
  assert.deepEqual(fields(component.render(props)).map(({ props: p }) => p.value), ["", "", ""], "a sent counter clears the form");
});

test("passing asks first, says what it releases, and only then passes", async () => {
  const requests = [];
  const refreshes = [];
  const events = [];
  const component = load(requests, refreshes, async () => ({}), events);
  const held = deal({ opportunity: { id: "o1", title: "Example Hall show", stage: "hold" } });
  const props = { artistId: "test-band", canManage: true, deals: [held], loadError: false };
  button(component.render(props), "Pass").props.onClick();
  assert.deepEqual(requests, [], "the first tap only asks");
  let tree = component.render(props);
  const confirm = text(elements(tree).find(({ props: p }) => p?.["data-testid"] === "deal-pass-confirm"));
  assert.match(confirm, /Pass on\s+Example Hall offer\s*\?/);
  assert.match(confirm, /releases the hold on that date/);
  assert.match(confirm, /Nothing is sent to the venue\./);
  assert.deepEqual(bookingCopyLintViolations(confirm), []);
  for (const label of ["Yes, pass", "Not yet"]) assert.match(button(tree, label).props.className, /\bmin-h-11\b/);

  button(tree, "Not yet").props.onClick();
  tree = component.render(props);
  assert.equal(elements(tree).find(({ props: p }) => p?.["data-testid"] === "deal-pass-confirm"), undefined);
  assert.deepEqual(requests, []);
  assert.deepEqual(events, [], "asking records nothing");

  button(tree, "Pass").props.onClick();
  button(component.render(props), "Yes, pass").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [["test-band", "/deal-flow/d1/pass", "POST", {}]]);
  assert.deepEqual(events, [{ event: "hold_released", properties: { reason: "offer_passed" } }], "passing on a held offer lets the hold go");
  assert.equal(JSON.stringify(events).includes("Example"), false);
  assert.equal(refreshes.length, 1);
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "status")), /Passed on Example Hall offer\.\s+Nothing was sent\./);

  const plain = load([], []);
  button(plain.render({ ...props, deals: [deal()] }), "Pass").props.onClick();
  assert.doesNotMatch(text(plain.render({ ...props, deals: [deal()] })), /releases the hold/, "no hold, no hold copy");
});

test("an offer conflict is shown before the operator can explicitly book anyway", async () => {
  const requests = [];
  const component = load(requests, [], async () => {
    if (requests.length === 1) throw new ApiHttpError(409, "Conflicts on that date: Example Drummer away.");
    return {};
  });
  const props = { artistId: "test-band", canManage: true, deals: [deal()], loadError: false };
  button(component.render(props), "Accept their offer").props.onClick();
  button(component.render(props), "Yes, book it").props.onClick();
  await new Promise(setImmediate);
  const warning = component.render(props);
  assert.match(text(warning), /Example Drummer away/);
  button(warning, "Book despite conflicts").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests).map((request) => request[3]), [
    { basis: "their_offer" }, { basis: "their_offer", acknowledgeConflicts: true }
  ]);
});

test("bad fees, missing email, viewers, failures and empty lists are honest", async () => {
  const requests = [];
  const component = load(requests, [], async () => { throw new Error("Another show is already booked that day"); });
  const props = { artistId: "test-band", canManage: true, deals: [deal({ hasBuyerEmail: false })], loadError: false };
  button(component.render(props), "Counter").props.onClick();
  let tree = component.render(props);
  elements(tree).find(({ type }) => type === "input").props.onChange({ target: { value: "five hundred" } });
  elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  assert.deepEqual(requests, []);
  tree = component.render(props);
  assert.match(text(elements(tree).find(({ props: p }) => p?.role === "alert")), /Enter the fee as a number/);
  assert.equal(elements(tree).find(({ type, props: p }) => type === "button" && p.type === "submit").props.disabled, true);
  assert.match(text(tree), /Add the venue's email to the deal first/);

  button(component.render(props), "Accept their offer").props.onClick();
  button(component.render(props), "Yes, book it").props.onClick();
  await new Promise(setImmediate);
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /Another show is already booked that day/);

  assert.equal(elements(component.render({ ...props, canManage: false })).find(({ type }) => type === "button"), undefined, "viewers only read");
  assert.equal(elements(component.render({ ...props, deals: [deal({ status: "accepted", nextStep: "Booked." })] })).find(({ type }) => type === "button"), undefined);
  assert.match(text(elements(component.render({ ...props, deals: null, loadError: true })).find(({ props: p }) => p?.role === "alert")), /does not mean there are no offers/);
  assert.match(text(component.render({ ...props, deals: [] })), /No open offers/);
});

test("the inbox page loads deals separately and copy stays neutral", () => {
  const page = readFileSync(new URL("../src/app/(app)/booking-inbox/tab.tsx", import.meta.url), "utf8");
  assert.match(page, /serverApiFetch<DealFlowItem\[\]>\("\/deal-flow", \{ cache: "no-store", artistId \}\)/);
  assert.match(page, /catch \{\n\s*dealsLoadError = true;/);
  assert.match(page, /<DealFlowPanel key=\{`deals-\$\{artistId \?\? "unverified"\}`\} artistId=\{artistId\} canManage=\{canManage\} deals=\{deals\} loadError=\{dealsLoadError\} \/>/);
  const all = text(load([], []).render({ artistId: "test-band", canManage: true, deals: [deal(), deal({ id: "d2", status: "negotiating", counter: { feeMinor: 50000, date: "2027-03-20", note: null } })], loadError: false }));
  assert.deepEqual(bookingCopyLintViolations(all), []);
});

test("an offer check shows what to look at and prefills a counter at the suggested fee", async () => {
  const requests = [];
  const component = load(requests, []);
  const check = {
    checks: [
      { rule: "fee_floor", status: "warn", message: "$300.00 is below your floor of $450.00." },
      { rule: "night", status: "ok", message: "Saturday is one of your nights." },
      { rule: "drive", status: "unset", message: "No drive limit set." },
      { rule: "set_length", status: "unset", message: "No set length set." }
    ],
    needsPerson: true, rulesUnapproved: true, unset: ["drive", "set_length"],
    counter: { feeMinor: 45000, reason: "fee_floor", message: "Counter at your floor of $450.00." },
    sameNight: [{ id: "d2", title: "Example Room offer", feeMinor: 25000, currency: "USD" }], highestForNight: true
  };
  const props = { artistId: "test-band", canManage: true, deals: [deal({ offer: { feeMinor: 30000, currency: "USD", date: "2027-03-13" }, check })], loadError: false };
  let tree = component.render(props);
  const box = text(elements(tree).find(({ props: p }) => p?.["data-testid"] === "offer-check"));
  assert.match(box, /Check:\s+\$300\.00 is below your floor of \$450\.00\./);
  assert.match(box, /OK:\s+Saturday is one of your nights\./);
  assert.match(box, /Not set in band rules:\s+drive limit, set length\s*\./);
  assert.match(box, /not approved by an owner yet/);
  assert.match(box, /Example Room offer \(\$250\.00\)\s*\./);
  assert.match(box, /This is the highest offer for that night\./);
  assert.deepEqual(bookingCopyLintViolations(box), []);

  button(tree, "Counter at $450.00").props.onClick();
  tree = component.render(props);
  const form = elements(tree).find(({ type }) => type === "form");
  assert.ok(form, "the counter form opens");
  const feeInput = elements(form).find(({ type, props: p }) => type === "input" && p?.placeholder === "500");
  assert.equal(feeInput.props.value, "450");
  form.props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [["test-band", "/deal-flow/d1/prepare-counter", "POST", { feeMinor: 45000 }]], "only a counter draft for approval");
});

test("a closed deal or one without a check shows no check box", () => {
  const component = load([], []);
  const tree = component.render({ artistId: "test-band", canManage: true, deals: [deal({ status: "accepted", check: null }), deal({ id: "d3" })], loadError: false });
  assert.equal(elements(tree).find(({ props: p }) => p?.["data-testid"] === "offer-check"), undefined);
  assert.equal(button(tree, "Counter at $450.00"), undefined);
});


test("offer net shows the math and its travel source, and the higher counter prefills the form", async () => {
  const requests = [];
  const component = load(requests, []);
  const check = {
    checks: [], needsPerson: false, rulesUnapproved: false, unset: [],
    counter: { feeMinor: 45000, reason: "fee_floor", message: "Counter at your floor of $450.00." }, sameNight: [], highestForNight: null
  };
  const net = {
    netMinor: 17400, status: "below_floor", counterFeeMinor: 57500,
    travelReason: "Travel about $126.00: 90 min each way at about 70 cents a minute (60 mph, 70 cents a mile)",
    counterReason: "Counter at $575.00: your floor of $450.00 plus $126.00 travel, rounded up to the next 25.",
    summary: "$300.00 fee minus $126.00 travel leaves $174.00. That is $276.00 under your floor of $450.00."
  };
  const props = { artistId: "test-band", canManage: true, deals: [deal({ offer: { feeMinor: 30000, currency: "USD", date: "2027-03-13" }, check, net })], loadError: false };
  let tree = component.render(props);
  const box = text(elements(tree).find(({ props: p }) => p?.["data-testid"] === "offer-net"));
  assert.match(box, /Net:\s+\$300\.00 fee minus \$126\.00 travel leaves \$174\.00\. That is \$276\.00 under your floor/);
  assert.match(box, /90 min each way/);
  assert.match(box, /Counter at \$575\.00: your floor of \$450\.00 plus \$126\.00 travel/);
  assert.deepEqual(bookingCopyLintViolations(box), []);
  assert.equal(button(tree, "Counter at $450.00"), undefined, "the lower rule counter is not offered");
  button(tree, "Counter at $575.00").props.onClick();
  tree = component.render(props);
  const form = elements(tree).find(({ type }) => type === "form");
  form.props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [["test-band", "/deal-flow/d1/prepare-counter", "POST", { feeMinor: 57500 }]], "only a counter draft for approval");
});

test("a closed deal shows no net box", () => {
  const component = load([], []);
  const tree = component.render({ artistId: "test-band", canManage: true, deals: [deal({ status: "accepted", net: null })], loadError: false });
  assert.equal(elements(tree).find(({ props: p }) => p?.["data-testid"] === "offer-net"), undefined);
});


test("venue wording is shown for review and is not labeled as accepted terms", () => {
  const component = load([], []);
  const tree = component.render({
    artistId: "test-band", canManage: true, loadError: false,
    deals: [deal({ terms: null, materialConditions: "80/20 after costs" })]
  });
  const all = text(tree);
  assert.match(all, /In their words, still to review:\s+80\/20 after costs/);
  assert.doesNotMatch(all, /Terms:/);
  assert.deepEqual(bookingCopyLintViolations(all), []);
});

test("a coached door offer keeps the extracted figure out of the flat-fee acceptance path", () => {
  const component = load([], []);
  const coached = deal({
    offer: { feeMinor: 1000, currency: "USD", date: "2027-03-13" },
    offerCoach: { version: "door-terms", evaluation: { dealKind: "door_split", date: "2027-03-13" } }
  });
  const tree = component.render({ artistId: "test-band", canManage: true, deals: [coached], loadError: false });
  assert.doesNotMatch(text(tree), /\$10\.00/);
  assert.equal(button(tree, "Accept their offer"), undefined);
  assert.ok(button(tree, "Counter"), "the operator can still write a reviewed counter");
});

test("deal conversation: a newer reply is visible and changing it invalidates an open confirmation", async () => {
  const requests = [];
  const component = load(requests, []);
  const render = id => component.render({ artistId: "test-band", canManage: true, loadError: false,
    deals: [deal({ latestReply: { id, excerpt: "Yes, that works." }, counter: { feeMinor: 50000 } })] });
  assert.match(text(render("r2")), /Yes, that works/);
  button(render("r2"), "They said yes to our counter").props.onClick();
  assert.equal(button(render("r3"), "Yes, book it").props.disabled, true);
  button(render("r3"), "They said yes to our counter").props.onClick();
  button(render("r3"), "Yes, book it").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests)[0][3], { basis: "our_counter", reviewedReplyId: "r3" });
  button(render("r3"), "Counter").props.onClick();
  const changed = render("r4");
  assert.ok(elements(changed).find(node => node.type === "button" && node.props.type === "submit").props.disabled);
});

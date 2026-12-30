import assert from "node:assert/strict";
import test from "node:test";
import * as shared from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const preview = loadWebModule("../src/app/(app)/approvals/approval-email-preview.tsx");
function load(requests, refreshes, respond = async () => ({}), { effects = [], document } = {}) {
  let component;
  const react = {
    useState: (initial) => component.useState(initial),
    useRef: (value) => component.useState({ current: value })[0],
    useEffect: (effect) => effects.push(effect),
    useCallback: (callback) => callback
  };
  const pitchSends = loadWebModule("../src/app/(app)/approvals/pitch-sends.tsx", { imports: { react } });
  const { QuickQueue } = loadWebModule("../src/app/(app)/approvals/quick/quick-queue.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": { scopedApiFetch: (artistId) => async (path, init) => { requests.push({ path, init, artistId }); return respond(path); } },
      "../approval-email-preview": preview,
      "../pitch-sends": pitchSends,
      react
    },
    globals: { document }
  });
  component = mountComponent(QuickQueue);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ type, props }) => typeof type === "function" && type.name !== "GuardrailBadge"
  ? [text(type(props))]
  : [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const buttons = (tree, label) => elements(tree).filter(({ type, props }) => type === "button" && text({ type, props }) === label);
const item = (id, patch = {}) => ({
  id, revision: 1, contentHash: "a".repeat(64), title: `Draft reply ${id}`, status: "pending", actionType: "outbound_email_batch", campaignId: null, opportunityId: null, eventId: null,
  capabilities: { canApprove: true, canReject: true },
  payload: { drafts: [{ message: { to: "booker@example.com", subject: `Re: ${id}`, body: "Hi Sam, Saturday works. Jess" } }], bookingReplyId: "r1" }, ...patch
});
const queue = (patch = {}) => ({ capabilities: { canDecide: true, canExecute: true, canReconcile: true }, pendingDecision: [item("a1"), item("a2")], ...patch });

test("each waiting item gets one-tap approve and set-aside; deciding records only and says nothing was sent", async () => {
  const requests = [];
  const refreshes = [];
  const component = load(requests, refreshes);
  const props = { queue: queue(), loadError: null };
  let tree = component.render(props);
  const all = text(tree);
  assert.match(all, /2 waiting on you/);
  assert.match(all, /Approve records your decision/);
  assert.match(all, /Re: a1/);
  assert.equal(all.includes("booker@example.com"), false);
  assert.equal(buttons(tree, "Approve").length, 2);
  buttons(tree, "Approve")[0].props.onClick();
  await new Promise(setImmediate);
  tree = component.render(props);
  buttons(tree, "Not this one")[0].props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(requests.map(({ path, init }) => [path, init.method, init.json ?? null]))), [
    ["/approvals/quick/a1/approve", "POST", { expectedRevision: 1, contentHash: "a".repeat(64) }],
    ["/approvals/quick/a2/reject", "POST", { expectedRevision: 1, contentHash: "a".repeat(64) }]
  ]);
  assert.equal(requests.some(({ path }) => path.includes("execute")), false, "nothing runs from here");
  assert.equal(refreshes.length, 2);
  const statuses = elements(component.render(props)).filter(({ props: p }) => p?.role === "status").map((node) => text(node));
  assert.deepEqual(statuses, ["Approved. Nothing was sent.", "Set aside. Nothing was sent."]);
  assert.deepEqual(shared.bookingCopyLintViolations(text(component.render(props))), []);
});

test("Quick approvals sends expired promotion reviews back to the kit without offering approval", () => {
  const pendingDecision = [item("gig", {
    actionType: shared.SHOW_PROMOTION_APPROVAL, eventId: "friday", payload: {}, promotionDatesExpired: true,
    capabilities: { canApprove: false, canReject: true }
  })];
  const tree = load([], []).render({ queue: queue({ pendingDecision }), loadError: null });
  assert.equal(buttons(tree, "Approve").length, 0);
  assert.equal(buttons(tree, "Not this one").length, 1);
  assert.match(text(tree), /Campaign dates have passed/);
  assert.ok(elements(tree).some(({ type, props }) => type === "a" && props.href === shared.showPromotionHref("friday")));
});

test("a viewer sees the queue and edit links but no decision buttons", () => {
  const tree = load([], []).render({ queue: queue({ capabilities: { canDecide: false, canExecute: false, canReconcile: false } }), loadError: null });
  assert.equal(buttons(tree, "Approve").length, 0);
  assert.equal(buttons(tree, "Not this one").length, 0);
  assert.match(text(tree), /You can read this list\. A member or owner can approve it/);
  assert.equal(elements(tree).filter(({ type, props }) => type === "a" && props.href === "/booking-inbox").length, 2);
});

test("a failed decision points to the saved status and keeps the buttons", async () => {
  const requests = [];
  const component = load(requests, [], async () => { throw new Error("This approval changed. Reload and try again."); });
  const props = { queue: queue({ pendingDecision: [item("a1")] }), loadError: null };
  buttons(component.render(props), "Approve")[0].props.onClick();
  await new Promise(setImmediate);
  const tree = component.render(props);
  assert.match(text(elements(tree).find(({ props: p }) => p?.role === "alert")), /Refresh Approvals to check whether your decision was saved/);
  assert.equal(buttons(tree, "Approve").length, 1);
});

test("an empty or unavailable queue is said plainly", () => {
  assert.match(text(load([], []).render({ queue: queue({ pendingDecision: [] }), loadError: null })), /Nothing waiting on you/);
  assert.match(text(load([], []).render({ queue: null, loadError: "The queue could not be loaded." })), /could not be loaded/);
});

test("pitch approvals show their fit reasons in queue order and leave other approvals alone", () => {
  const requests = [];
  const payload = { drafts: [{ message: { to: "booker@example.test", subject: "Booking inquiry", body: "Is the room open in May?" } }] };
  const pendingDecision = [
    item("best", { title: "Pitch to Example Hall", payload, pitchFit: { score: 100, scoredVenueCount: 1, venueCount: 1, reasons: ["Capacity 200 fits your 100–300 target", "Shared genre: rock"] } }),
    item("reply", { payload: { ...payload, bookingReplyId: "example-reply" } }),
    item("batch", { title: "Three-room pitch", payload, pitchFit: { score: 50, scoredVenueCount: 2, venueCount: 3, reasons: ["Example Hall fits your target"] } }),
    item("unknown", { title: "Pitch to Example Room", payload, pitchFit: { score: null, scoredVenueCount: 0, venueCount: 1, reasons: ["Too little information to score the venue"] } })
  ];
  const tree = load(requests, []).render({ queue: queue({ pendingDecision }), loadError: null });
  const rows = elements(tree).filter(({ type }) => type === "li").map(text);
  assert.equal(rows.length, 4);
  assert.match(rows[0], /Pitch to Example Hall.*Venue fit 100\/100.*Capacity 200 fits your 100–300 target.*Shared genre: rock/);
  assert.match(rows[1], /Draft reply reply/);
  assert.doesNotMatch(rows[1], /Venue fit/i);
  assert.match(rows[2], /Three-room pitch.*Average venue fit 50\/100 \(2 of 3 venues scored\)/);
  assert.match(rows[3], /Pitch to Example Room.*Too little information to score the venue/);
  assert.deepEqual(requests, []);
  assert.deepEqual(shared.bookingCopyLintViolations(rows.join("\n")), []);
});

test("voice flags on a draft are shown before deciding", () => {
  const tree = load([], []).render({ queue: queue({ pendingDecision: [item("a1", { payload: { drafts: [{ message: { subject: "Re", body: "x" } }], voiceFlags: ["as_an_ai"] } })] }), loadError: null });
  assert.match(text(tree), /This draft has wording that sounds automated/);
  assert.doesNotMatch(text(tree), /as_an_ai/);
  const stored = load([], []).render({ queue: queue({ pendingDecision: [item("a2", { payload: { drafts: [{ message: { subject: "Re", body: "x" } }], voiceFlags: [{ code: "dash", message: "Use a comma or period instead of a long dash.", excerpt: "x" }] } })] }), loadError: null });
  assert.match(text(stored), /Use a comma or period instead of a long dash\./, "stored lint objects show their message");
});

test("the phone queue tells a signed-out user to sign in before trying again", async () => {
  const requests = [];
  const component = load(requests, [], async () => {
    throw Object.assign(new Error("401 SESSION_EXPIRED"), { status: 401 });
  });
  const props = { artistId: "example-band", queue: queue(), loadError: null };
  buttons(component.render(props), "Approve")[0].props.onClick();
  await new Promise(setImmediate);
  const alert = elements(component.render(props)).find(({ props: p }) => p?.role === "alert");
  const copy = text(alert);
  assert.match(copy, /sign in again/i);
  assert.doesNotMatch(copy, /401|SESSION_EXPIRED/);
  assert.deepEqual(shared.bookingCopyLintViolations(copy), []);
  assert.deepEqual(requests.map(({ path }) => path), ["/approvals/quick/a1/approve"]);
});

test("selected January pitches send in order after one deliberate tap and keep one result per row", async () => {
  const requests = [];
  const pendingDecision = Array.from({ length: 28 }, (_, at) => {
    const id = `pitch-${at + 1}`;
    return item(id, {
      title: `January pitch ${at + 1}`,
      campaignId: id,
      capabilities: { canApprove: true, canReject: true },
      payload: {
        drafts: [{ message: { to: `${id}@example.test`, subject: "January in Oklahoma City", body: "Is there a Friday opening?" } }],
        campaign: { campaignId: id, recipients: [{ recipientId: id }], deliveryMode: "draft_only" }
      }
    });
  });
  const component = load(requests, [], async (path) => {
    const draft = pendingDecision.find(({ id }) => path.split("/").at(-2) === id);
    if (!path.endsWith("/execute")) return draft;
    const sent = draft.id === "pitch-1";
    return { status: sent ? "executed" : "failed", payload: {
      ...draft.payload, executionResult: { gmailMode: "mock", sent: [{ recipientId: draft.id, status: sent ? "sent" : "unknown" }] }
    } };
  });
  const props = { queue: queue({ pendingDecision }), loadError: null, artistId: "test-band" };
  const initial = component.render(props);
  assert.equal(buttons(initial, "Approve and send").length, 28);
  const checkbox = (label) => {
    const control = elements(component.render(props)).find(({ type, props }) => typeof type === "function" && type.name === "SendCheckbox" && props.approval.title === label);
    return elements(control.type(control.props)).find(({ type }) => type === "input");
  };
  assert.match(text(initial), /pitch-1@example\.test.*January in Oklahoma City.*Is there a Friday opening/);
  checkbox("January pitch 1").props.onChange();
  assert.equal(checkbox("January pitch 1").props.checked, true);
  checkbox("January pitch 3").props.onChange();
  assert.equal(checkbox("January pitch 3").props.checked, true);
  assert.deepEqual(requests, []);
  const selection = elements(component.render(props)).find(({ type }) => typeof type === "function" && type.name === "SendSelection");
  assert.deepEqual(Array.from(selection.props.sends.selected, row => row.id), ["pitch-1", "pitch-3"]);
  const send = selection.type(selection.props);
  assert.equal(send.type, "button");
  assert.equal(text(send), "Approve and send 2 selected");
  send.props.onClick();
  send.props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(requests.map(({ path }) => path), [
    "/approvals/quick/pitch-1/approve", "/approvals/pitch-1/execute",
    "/approvals/quick/pitch-3/approve", "/approvals/pitch-3/execute"
  ]);
  assert.ok(requests.every(({ artistId }) => artistId === "test-band"));
  const remaining = pendingDecision.filter(({ id }) => !["pitch-1", "pitch-3"].includes(id));
  const replyChecks = { type: "button", props: { children: "Turn on reply checks" } };
  const refreshed = component.render({ ...props, queue: queue({ pendingDecision: remaining }), replyChecks });
  const after = text(refreshed);
  assert.match(after, /January pitch 1.*pitch-1@example\.test.*Test send recorded/);
  assert.match(after, /January pitch 3.*pitch-3@example\.test.*Could not confirm send/);
  const sendResults = elements(refreshed).find(({ type }) => typeof type === "function" && type.name === "PitchSendResults");
  assert.equal(buttons(sendResults.type(sendResults.props), "Turn on reply checks").length, 1);
});

test("a reviewed phone send moves focus to its delivery result", async () => {
  const requests = [];
  const refreshes = [];
  const effects = [];
  const focused = [];
  let renderedResults;
  const document = {
    getElementById(id) {
      const target = elements(renderedResults).find(({ props }) => props?.id === id && props.tabIndex === -1);
      return target ? { focus: () => focused.push(text(target)) } : null;
    }
  };
  const pitch = item("pitch", {
    title: "January pitch",
    campaignId: "example-campaign",
    payload: {
      drafts: [
        { message: { to: "friday@example.test", subject: "January Friday", body: "Is there a Friday opening?" } },
        { message: { to: "saturday@example.test", subject: "January Saturday", body: "Is there a Saturday opening?" } }
      ],
      campaign: {
        campaignId: "example-campaign",
        recipients: [{ recipientId: "friday" }, { recipientId: "saturday" }],
        deliveryMode: "draft_only"
      }
    }
  });
  const component = load(requests, refreshes, async (path) => path.endsWith("/approve") ? { status: "approved", revision: 1, contentHash: "b".repeat(64) } : {
    status: "failed",
    payload: { executionResult: { gmailMode: "mock", sent: [
      { recipientId: "saturday", status: "unknown" },
      { recipientId: "friday", status: "sent" }
    ] } }
  }, { effects, document });
  const props = { artistId: "example-band", queue: queue({ pendingDecision: [pitch] }), loadError: null };
  const render = (nextProps) => {
    const tree = component.render(nextProps);
    const results = elements(tree).find(({ type }) => typeof type === "function" && type.name === "PitchSendResults");
    renderedResults = results.type(results.props);
    for (const effect of effects.splice(0)) effect();
    return tree;
  };
  const initial = render(props);
  assert.match(text(initial), /friday@example\.test.*January Friday.*Is there a Friday opening/);
  assert.deepEqual(requests, []);
  assert.deepEqual(focused, []);
  buttons(initial, "Approve and send")[0].props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(requests.map(r => r.path), ["/approvals/quick/pitch/approve", "/approvals/pitch/execute"]);
  assert.ok(requests.every(r => r.artistId === "example-band" && r.init.method === "POST" && r.init.headers["Idempotency-Key"]));
  assert.equal(requests[0].init.json.send, true);
  assert.equal(requests[1].init.json.contentHash, "b".repeat(64));
  assert.equal(refreshes.length, 1);
  const refreshed = render({ ...props, queue: queue({ pendingDecision: [] }) });
  const after = text(refreshed);
  assert.match(after, /friday@example\.test.*January Friday.*Test send recorded/);
  assert.match(after, /saturday@example\.test.*January Saturday.*Could not confirm send/);
  assert.match(after, /Check Gmail before sending again/);
  assert.equal(buttons(refreshed, "Approve and send").length, 0);
  assert.equal(requests.length, 2);
  assert.deepEqual(focused, ["January pitch"]);
});

const quickPitch = id => item(id, {
  campaignId: id,
  payload: {
    drafts: [{ message: { to: "booker@example.test", subject: "May show", body: "Is Friday open?" } }],
    campaign: { campaignId: id, recipients: [{ recipientId: id }] }
  }
});

test("Approve only reveals the Gmail refusal on the tapped Quick approvals row", async () => {
  const requests = [];
  const component = load(requests, [], async () => {
    throw Object.assign(new Error(shared.GMAIL_NOT_CONNECTED), { status: 400 });
  });
  const pendingDecision = ["a1", "a2", "a3"].map(quickPitch);
  const props = { artistId: "example-band", queue: queue({ pendingDecision }) };
  buttons(component.render(props), "Approve only")[1].props.onClick();
  await new Promise(setImmediate);
  const tree = component.render(props);
  const row = elements(tree).filter(node => node.type === "li")[1];
  const alert = elements(row).find(node => node.props.role === "alert");
  assert.equal(text(alert), shared.GMAIL_NOT_CONNECTED);
  const scrolls = [];
  alert.props.ref({ scrollIntoView: options => scrolls.push(options.block) });
  assert.deepEqual(scrolls, ["center"]);
  assert.deepEqual(requests.map(r => r.path), ["/approvals/quick/a2/approve"]);
});

test("a successful Quick send clears the earlier Approve only Gmail refusal", async () => {
  const requests = [];
  const pitch = quickPitch("a1");
  const component = load(requests, [], async path => {
    if (requests.length === 1) throw Object.assign(new Error(shared.GMAIL_NOT_CONNECTED), { status: 400 });
    return path.endsWith("/approve") ? pitch : {
      status: "executed", payload: { executionResult: { gmailMode: "real", sent: [{ recipientId: pitch.id, status: "sent" }] } }
    };
  });
  const props = { artistId: "example-band", queue: queue({ pendingDecision: [pitch] }) };
  buttons(component.render(props), "Approve only")[0].props.onClick();
  await new Promise(setImmediate);
  const refused = component.render(props);
  assert.match(text(refused), /Gmail is not connected/);
  buttons(refused, "Approve and send")[0].props.onClick();
  await new Promise(setImmediate);
  const after = text(component.render({ ...props, queue: queue({ pendingDecision: [] }) }));
  assert.match(after, /Approved and run.*Sent/);
  assert.doesNotMatch(after, /Gmail is not connected|Nothing was drafted or sent/);
});

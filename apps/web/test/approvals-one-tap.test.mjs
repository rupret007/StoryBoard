import assert from "node:assert/strict";
import test from "node:test";
import * as shared from "@storyboard/shared";
import { loadWebModule, mountComponent } from "./component-harness.mjs";
const { approvalAge, approvalEmailPreviews, bookingCopyLintViolations, GMAIL_NOT_CONNECTED, GROKBOT_RESULT_REVIEW_ACTION } = shared;

const preview = loadWebModule("../src/app/(app)/approvals/approval-email-preview.tsx", {
  imports: { "@storyboard/shared": { approvalAge, approvalEmailPreviews } }
});
const reviewDetails = loadWebModule("../src/components/grok-bot-review-details.tsx");

function load({ respond = async (path) => path.endsWith("/execute") ? {
  status: "executed", payload: { executionResult: { gmailMode: "mock", sent: [{ recipientId: "recipient-a1", status: "sent" }] } }
} : {} } = {}) {
  const calls = [];
  const refreshes = [];
  let component;
  const icon = () => null;
  const react = {
    useCallback: callback => callback,
    useState: (initial) => component.useState(initial),
    useRef: (value) => component.useState({ current: value })[0]
  };
  const pitchSends = loadWebModule("../src/app/(app)/approvals/pitch-sends.tsx", { imports: { react } });
  const { ApprovalsClient } = loadWebModule("../src/app/(app)/approvals/approvals-client.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@storyboard/ui": { Badge: "span", EmptyState: "div", SurfaceCard: "section" },
      "lucide-react": { CircleAlert: icon, CircleCheck: icon, Info: icon, Play: icon, Shield: icon, ShieldCheck: icon, TriangleAlert: icon },
      "next/navigation": { useRouter: () => ({ refresh: () => refreshes.push(1) }) },
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: (artistId) => async (path, init) => {
        assert.equal(artistId, "example-band");
        calls.push([path, init]);
        return respond(path, init);
      } },
      "./approval-email-preview": preview,
      "./pitch-sends": pitchSends,
      react
    },
    // Share this realm's Error so `error instanceof Error` sees the errors thrown here.
    globals: { Error }
  });
  component = mountComponent(ApprovalsClient);
  return { component, calls, refreshes };
}

function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== "object") return node;
  // GuardrailBadge loads its saved report with hooks; these pure expansions skip it.
  if (typeof node.type === "function" && node.type.name !== "GuardrailBadge") return expand(node.type(node.props));
  return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
}
function all(node) {
  if (Array.isArray(node)) return node.flatMap(all);
  if (!node || typeof node !== "object") return [];
  return [node, ...all(node.props?.children)];
}
function words(node) {
  if (Array.isArray(node)) return node.map(words).join(" ");
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  return words(node.props?.children);
}
const buttons = (tree) => all(tree).filter(({ type }) => type === "button");
const button = (tree, label) => buttons(tree).find((node) => words(node) === label);
const settle = () => new Promise((resolve) => setImmediate(resolve));

const approval = (patch = {}) => ({
  revision: 1, contentHash: "a".repeat(64), id: "a1", title: "Pitch to Example Hall", status: "pending", actionType: "outbound_email_send_batch", lifecycleStage: "pending_decision",
  createdAt: "2026-12-05T17:00:00.000Z", payload: {
    drafts: [{ message: { to: "booker@example.test", subject: "Booking", body: "Hello" } }],
    campaign: { campaignId: "example-campaign", recipients: [{ recipientId: "recipient-a1" }] }
  },
  reconciliations: [], deliverySummary: null, eventId: null, campaignId: null, opportunityId: null, managerRecommendationId: null,
  capabilities: { canApprove: true, canReject: true, canExecute: false, canReconcile: false, canRetry: false }, ...patch
});
const queue = (pending, capabilities = {}) => ({
  observedAt: "2026-12-05T18:00:00.000Z",
  counts: { needsReconciliation: 0, pendingDecision: pending.length, readyToExecute: 0, executionInProgress: 0, reconciled: 0, attentionTotal: pending.length },
  capabilities: { canDecide: true, canExecute: true, canReconcile: true, ...capabilities },
  pendingDecision: pending, readyToExecute: [], executionInProgress: [], needsReconciliation: [], reconciled: [], approvedNotExecutable: []
});
const render = (component, q, replyChecks) => expand(component.render({
  artistId: "example-band", initialQueue: q, loadError: null, replyChecks
}));

test("an expired promotion links back to the kit for a new review instead of offering export", () => {
  const { component } = load();
  const tree = render(component, queue([approval({
    actionType: shared.SHOW_PROMOTION_APPROVAL, eventId: "friday", payload: {}, promotionDatesExpired: true,
    capabilities: { canApprove: false, canReject: true }
  })]));
  assert.match(words(tree), /Campaign dates have passed/);
  assert.ok(all(tree).some(({ type, props }) => type === "a" && props.href === shared.showPromotionHref("friday")));
  assert.equal(button(tree, "Approve for export"), undefined);
  assert.ok(button(tree, "Reject"));
});

test("a confirmed Calendar draft exposes the reviewed venue and schedule beside Approve", () => {
  const { component, calls } = load();
  const tree = render(component, queue([approval({
    actionType: "calendar_hold_batch", title: "Add Example Show to Google Calendar",
    payload: { holds: [{ title: "Example Show", start: "2031-02-15T01:00:00Z", end: "2031-02-15T04:00:00Z", kind: "confirmed",
      timeZone: "America/Chicago", location: "Example Hall", description: "Load-in: 5:00 PM" }] }
  })]));
  const preview = all(tree).find(({ props }) => props["aria-label"] === "Calendar events");
  assert.match(words(preview), /Example Show.*7:00 PM CST.*Example Hall.*Load-in: 5:00 PM/);
  assert.ok(button(tree, "Approve"));
  assert.deepEqual(calls, []);
});

test("an email pitch has one tap that approves and then runs, as two separate requests in order", async () => {
  const { component, calls, refreshes } = load();
  const tree = render(component, queue([approval()]));
  assert.match(words(tree), /Sends 1 email to booker@example\.test as soon as you tap\./);
  button(tree, "Approve and send").props.onClick();
  await settle();
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve", "/approvals/a1/execute"]);
  assert.ok(calls.every(([,init]) => init.method === "POST" && init.headers["Idempotency-Key"]));
  assert.equal(calls[0][1].json.contentHash, "a".repeat(64));
  assert.equal(refreshes.length, 1);
  assert.match(words(render(component, queue([]))), /Pitch to Example Hall.*Test send recorded/);
});

test("the owner's reply-check prompt appears beside the recorded send after refresh", async () => {
  const { component, calls } = load();
  const before = render(component, queue([approval()]));
  assert.equal(button(before, "Turn on reply checks"), undefined);
  button(before, "Approve and send").props.onClick();
  await settle();

  const replyChecks = { type: "button", props: { children: "Turn on reply checks" } };
  const after = render(component, queue([]), replyChecks);
  const results = all(after).find(({ props }) => props["aria-labelledby"] === "pitch-send-results");
  assert.match(words(results), /Test send recorded/);
  assert.ok(button(results, "Turn on reply checks"));
  assert.equal(buttons(after).filter((node) => words(node) === "Turn on reply checks").length, 1);
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve", "/approvals/a1/execute"]);
});

test("Approve only still approves and does not run", async () => {
  const { component, calls } = load();
  const tree = render(component, queue([approval()]));
  button(tree, "Approve only").props.onClick();
  await settle();
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve"]);
});

test("a Grok Bot result shows the offer and draft, with review as the only approval action", async () => {
  const { component, calls } = load();
  const item = approval({
    title: "Review Grok Bot result for Example Hall", actionType: GROKBOT_RESULT_REVIEW_ACTION,
    payload: { result: {
      version: 2, outcome: "info_found", offeredDates: ["2030-04-19"],
      fee: { amountMinor: 45000, currency: "USD" }, terms: "Venue provides sound.",
      nextStep: "Check the date with the band.", notes: "The venue offered April 19.",
      draftReply: { subject: "April availability", body: "Thanks for the date." }
    } }
  });
  const tree = render(component, queue([item]));
  assert.match(words(tree), /USD 450\.00/);
  assert.match(words(tree), /Venue provides sound/);
  assert.match(words(tree), /Draft reply.*April availability/);
  assert.equal(button(tree, "Approve and send"), undefined);
  button(tree, "Approve").props.onClick();
  await settle();
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve"]);
});

test("if the approval fails, nothing runs", async () => {
  const { component, calls } = load({ respond: async (path) => { if (path.endsWith("/approve")) throw new Error("Approval is not pending"); return {}; } });
  const tree = render(component, queue([approval()]));
  button(tree, "Approve and send").props.onClick();
  await settle();
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve"]);
  assert.match(words(render(component, queue([approval()]))), /Could not confirm your approval\. Refresh the queue/);
});

test("if execution fails before claiming the send, reread before offering a manual retry", async () => {
  let attempts = 0;
  const { component, calls, refreshes } = load({ respond: async (path) => {
    if (path.endsWith("/execute") && ++attempts === 1) throw new Error("Gmail refused the message.");
    if (path.endsWith("/execute")) return {
      status: "executed", payload: { executionResult: { gmailMode: "mock", sent: [{ recipientId: "recipient-a1", status: "sent" }] } }
    };
    return { ...approval(), status: "approved", executionAttemptedAt: null };
  } });
  const tree = render(component, queue([approval()]));
  button(tree, "Approve and send").props.onClick();
  await settle();
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve", "/approvals/a1/execute", "/approvals/a1"]);
  const after = render(component, queue([]));
  assert.match(words(after), /Send failed/);
  assert.match(words(after), /try this approved send again/);
  assert.equal(refreshes.length, 1);
  button(after, "Retry approved send").props.onClick();
  await settle();
  assert.equal(calls.at(-1)[0], "/approvals/a1/execute");
  assert.equal(calls.filter(([path]) => path.endsWith("/approve")).length, 1);
  assert.match(words(render(component, queue([]))), /Test send recorded/);
});

for (const [refusal, reason] of [
  ["Example Hall is marked do not contact. Nothing was sent.", /a venue marked Do not contact/i],
  ["One recipient has opted out of booking email. Nothing was sent.", /opted out of booking email/i]
]) {
  test(`an unclaimed pitch blocked before sending explains the refusal: ${refusal}`, async () => {
    const { component, calls } = load({ respond: async (path) => {
      if (path.endsWith("/execute")) throw Object.assign(new Error(refusal), { status: 400 });
      return { ...approval(), status: "approved", executionAttemptedAt: null };
    } });
    button(render(component, queue([approval()])), "Approve and send").props.onClick();
    await settle();

    const after = render(component, queue([]));
    const copy = words(after);
    assert.match(copy, reason);
    assert.match(copy, /booker@example\.test.*Not sent.*Nothing was sent/);
    assert.match(copy, /Review the recipients before preparing a new pitch/);
    assert.doesNotMatch(copy, /Check Gmail|try this approved send again/);
    assert.equal(button(after, "Retry approved send"), undefined);
    assert.deepEqual(bookingCopyLintViolations(copy), []);
    assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve", "/approvals/a1/execute", "/approvals/a1"]);
  });
}

for (const [refusal, reason] of [
  ["This booking is closed. Nothing was sent.", /booking is closed/i],
  ["The saved recipient changed. Nothing was sent.", /recipient.*changed/i],
  ["The campaign or a recipient has changed. Nothing was sent.", /campaign or a recipient has changed.*Open the campaign/i],
  ["The campaign or a recipient has changed. Open the campaign and review the saved email addresses before sending.", /open the campaign/i],
  ["These follow-ups are no longer allowed (a venue replied). Nothing was sent.", /follow-up.*review/i],
  ["BAD_REQUEST", /review.*approval/i]
]) {
  test(`an unclaimed send refused with HTTP 400 gives safe next steps (${refusal})`, async () => {
    const { component, calls } = load({ respond: async (path) => {
      if (path.endsWith("/execute")) throw Object.assign(new Error(refusal), { status: 400 });
      return { ...approval(), status: "approved", executionAttemptedAt: null };
    } });
    button(render(component, queue([approval()])), "Approve and send").props.onClick();
    await settle();

    const after = render(component, queue([]));
    const copy = words(after);
    assert.match(copy, /booker@example\.test.*Not sent.*Nothing was sent/);
    assert.match(copy, reason);
    assert.doesNotMatch(copy, /Gmail|try again|Retry approved send|BAD_REQUEST/i);
    assert.equal(button(after, "Retry approved send"), undefined);
    assert.deepEqual(bookingCopyLintViolations(copy), []);
    assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve", "/approvals/a1/execute", "/approvals/a1"]);
  });
}

test("the missing Gmail connection refusal still offers a retry after reading the unclaimed approval", async () => {
  const { component } = load({ respond: async (path) => {
    if (path.endsWith("/execute")) {
      throw Object.assign(new Error("Gmail is not connected for this band. Connect Gmail, then execute again. Nothing was sent."), { status: 400 });
    }
    return { ...approval(), status: "approved", executionAttemptedAt: null };
  } });
  button(render(component, queue([approval()])), "Approve and send").props.onClick();
  await settle();

  const after = render(component, queue([]));
  assert.match(words(after), /Check Gmail is connected for this band/);
  assert.ok(button(after, "Retry approved send"));
});

test("a refusal with no readable receipt asks the operator to check status before taking action", async () => {
  const { component } = load({ respond: async (path) => {
    if (path.endsWith("/execute")) throw Object.assign(new Error("This booking is closed. Nothing was sent."), { status: 400 });
    if (path === "/approvals/a1") throw new Error("STATUS_UNAVAILABLE");
    return {};
  } });
  button(render(component, queue([approval()])), "Approve and send").props.onClick();
  await settle();

  const after = render(component, queue([]));
  assert.match(words(after), /Could not confirm send.*Refresh Approvals/);
  assert.doesNotMatch(words(after), /Gmail|Nothing was sent|STATUS_UNAVAILABLE/);
  assert.equal(button(after, "Retry approved send"), undefined);
});

test("a campaign changed during approve and send tells the operator to review the campaign", async () => {
  const { component, calls } = load({ respond: async () => {
    throw Object.assign(new Error("The campaign or a recipient has changed. Open the campaign and review the saved email addresses before sending."), { status: 400 });
  } });
  button(render(component, queue([approval()])), "Approve and send").props.onClick();
  await settle();

  const copy = words(render(component, queue([approval()])));
  assert.match(copy, /campaign or a recipient has changed.*Open the campaign/i);
  assert.doesNotMatch(copy, /Gmail|trying again|Retry approved send/);
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve"]);
});

const INCOMPLETE_PITCH = "This pitch's saved details are incomplete or invalid: the follow-up date for a recipient is missing. Nothing was sent.";
const incompletePitch = () => Object.assign(new Error(INCOMPLETE_PITCH), { status: 400 });

test("a saved pitch refused at approve names the missing follow-up date instead of a generic refusal", async () => {
  const { component, calls } = load({ respond: async () => { throw incompletePitch(); } });
  button(render(component, queue([approval()])), "Approve and send").props.onClick();
  await settle();

  const copy = words(render(component, queue([approval()])));
  assert.match(copy, /saved details are incomplete or invalid: the follow-up date for a recipient is missing\. Ask for the saved pitch to be repaired, then try again\./);
  assert.doesNotMatch(copy, /BandDuder refused this pitch|Could not confirm your approval|Retry approved send/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve"]);
});

test("an approved pitch refused at execute shows the specific reason once, with a repair step", async () => {
  const { component, calls } = load({ respond: async (path) => {
    if (path.endsWith("/execute")) throw incompletePitch();
    return { ...approval(), status: "approved", executionAttemptedAt: null };
  } });
  button(render(component, queue([approval()])), "Approve and send").props.onClick();
  await settle();

  const after = render(component, queue([]));
  const copy = words(after);
  assert.match(copy, /booker@example\.test.*Not sent/);
  assert.match(copy, /the follow-up date for a recipient is missing\. Nothing was sent\. Ask for the saved pitch to be repaired, then try again\./);
  assert.equal(copy.match(/Nothing was sent/g).length, 1, "the server's trailing sentence is not repeated");
  assert.doesNotMatch(copy, /BandDuder refused this pitch|Check Gmail/);
  assert.equal(button(after, "Retry approved send"), undefined);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve", "/approvals/a1/execute", "/approvals/a1"]);
});

test("Approve only shows the saved-pitch problem instead of an unconfirmed decision", async () => {
  const { component } = load({ respond: async () => { throw incompletePitch(); } });
  button(render(component, queue([approval()])), "Approve only").props.onClick();
  await settle();
  const copy = words(render(component, queue([approval()])));
  assert.match(copy, /the follow-up date for a recipient is missing\. Nothing was sent\. Ask for the saved pitch to be repaired, then try again\./);
  assert.doesNotMatch(copy, /couldn’t confirm your decision/);
});

test("sendRefusal and reviewResult map the saved-pitch prefix and leave other refusals as they were", () => {
  const { sendRefusal, reviewResult } = loadWebModule("../src/app/(app)/approvals/pitch-sends.tsx", { imports: { react: { useState: () => [], useRef: () => ({}) } } });
  assert.deepEqual({ ...sendRefusal(incompletePitch()) }, {
    reason: "This pitch's saved details are incomplete or invalid: the follow-up date for a recipient is missing.",
    nextStep: "Ask for the saved pitch to be repaired, then try again."
  });
  assert.equal(sendRefusal(Object.assign(new Error(INCOMPLETE_PITCH), { status: 409 })), null);
  assert.equal(sendRefusal(Object.assign(new Error("Gmail is not connected for this band. Connect Gmail, then execute again. Nothing was sent."), { status: 400 })), null);
  assert.equal(sendRefusal(Object.assign(new Error("BAD_REQUEST"), { status: 400 })).reason, "BandDuder refused this pitch.");
  assert.equal(sendRefusal(Object.assign(new Error("This booking is closed. Nothing was sent."), { status: 400 })).reason, "This booking is closed.");

  const result = reviewResult(approval(), { status: "approved", executionAttemptedAt: null, payload: {} }, sendRefusal(incompletePitch()));
  assert.equal(result.retry, false);
  assert.deepEqual([...result.messages.map(({ text }) => text)], ["Not sent"]);
  assert.equal(result.nextStep, "This pitch's saved details are incomplete or invalid: the follow-up date for a recipient is missing. Nothing was sent. Ask for the saved pitch to be repaired, then try again.");
});

test("the saved send outcome takes precedence over an execute refusal", async () => {
  const { component } = load({ respond: async (path) => {
    if (path.endsWith("/execute")) {
      throw Object.assign(new Error("One recipient has opted out of booking email. Nothing was sent."), { status: 400 });
    }
    return {
      status: "executed",
      payload: { executionResult: { gmailMode: "mock", sent: [{ recipientId: "recipient-a1", status: "sent" }] } }
    };
  } });
  button(render(component, queue([approval()])), "Approve and send").props.onClick();
  await settle();
  const copy = words(render(component, queue([])));
  assert.match(copy, /Test send recorded/);
  assert.doesNotMatch(copy, /opted out|Nothing was sent/);
});

test("other kinds of approval, and people who cannot execute, keep plain Approve", () => {
  const hold = approval({ actionType: "calendar_hold_batch", payload: { holds: [{ title: "Hold", start: "2027-01-09T19:00:00-06:00" }] } });
  const { component } = load();
  const holdTree = render(component, queue([hold]));
  assert.ok(button(holdTree, "Approve"));
  assert.equal(button(holdTree, "Approve and send"), undefined);
  const readOnlyExecute = render(component, queue([approval()], { canExecute: false }));
  assert.ok(button(readOnlyExecute, "Approve"));
  assert.equal(button(readOnlyExecute, "Approve and send"), undefined);
});

test("an existing campaign draft offers an explicit send and reports only recorded delivery", async () => {
  const draft = approval({
    title: "January Oklahoma City pitch",
    actionType: "outbound_email_batch",
    campaignId: "example-campaign",
    payload: {
      drafts: [{ message: { to: "venue@example.test", subject: "January in Oklahoma City", body: "Is there a Friday opening?" } }],
      campaign: { campaignId: "example-campaign", recipients: [{ recipientId: "r1" }], deliveryMode: "draft_only" }
    }
  });
  const { component, calls } = load({ respond: async (path) => path.endsWith("/execute") ? {
    status: "failed",
    payload: { ...draft.payload, executionResult: { gmailMode: "mock", sent: [{ recipientId: "r1", status: "unknown" }] } }
  } : draft });
  const tree = render(component, queue([draft]));
  assert.deepEqual(calls, []);
  assert.ok(button(tree, "Approve and make drafts"));
  button(tree, "Approve and send").props.onClick();
  await settle();
  assert.equal(calls[0][1].json.send, true);
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve", "/approvals/a1/execute"]);
  const after = words(render(component, queue([])));
  assert.match(after, /January Oklahoma City pitch.*venue@example\.test.*Could not confirm send/);
  assert.match(after, /Check Gmail before sending again/);
  assert.doesNotMatch(after, /Approved and run/);
  assert.equal(button(render(component, queue([])), "Retry approved send"), undefined);
});

test("a campaign batch reports the saved outcome beside each recipient", async () => {
  const batch = approval({
    payload: {
      drafts: [
        { message: { to: "first@example.test", subject: "January Friday", body: "One date" } },
        { message: { to: "second@example.test", subject: "January Saturday", body: "Another date" } }
      ],
      campaign: { recipients: [{ recipientId: "r1" }, { recipientId: "r2" }] }
    }
  });
  const { component } = load({ respond: async () => ({ status: "failed", payload: {
    executionResult: { gmailMode: "real", sent: [{ recipientId: "r2", status: "failed" }, { recipientId: "r1", status: "sent" }] }
  } }) });
  const tree = render(component, queue([batch]));
  assert.match(words(tree), /Sends 2 emails as soon as you tap/);
  assert.match(words(tree), /second@example\.test.*January Saturday.*Another date/);
  button(tree, "Approve and send").props.onClick();
  await settle();
  const after = words(render(component, queue([])));
  assert.match(after, /first@example\.test.*January Friday.*Sent.*second@example\.test.*January Saturday.*Send failed/);
});

test("the new button copy passes the booking copy lint", () => {
  for (const text of ["Approve and send", "Approve only", "Approve and make drafts", "Approved and run: Pitch.", "Approval saved. Refresh Approvals and check Gmail before trying again."]) {
    assert.deepEqual(bookingCopyLintViolations(text), []);
  }
});

test("approval decision failures explain recovery without showing transport details", async () => {
  const props = queue([approval()]);
  for (const [status, nextStep] of [
    [401, /sign in again/i],
    [403, /Ask a band owner/],
    [429, /Wait a moment/],
    [undefined, /Refresh Approvals to check whether your decision was saved/]
  ]) {
    const { component, calls } = load({ respond: async () => {
      throw Object.assign(new Error("APPROVAL_WRITE_FAILED"), { status });
    } });
    button(render(component, props), "Approve only").props.onClick();
    await settle();
    const alert = all(render(component, props)).find((node) => node.props.role === "alert");
    const copy = words(alert);
    assert.match(copy, nextStep);
    assert.doesNotMatch(copy, /APPROVAL_WRITE_FAILED/);
    assert.deepEqual(bookingCopyLintViolations(copy), []);
    assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve"]);
  }
});

test("an HTTP success with a failed draft result directs the user to check Gmail", async () => {
  const draft = approval({ actionType: "outbound_email_batch" });
  const { component, calls } = load({ respond: async (path) => path.endsWith("/execute")
    ? { status: "failed", payload: { executionError: "TEST_DRAFT_ERROR" } }
    : { status: "approved" } });
  button(render(component, queue([draft])), "Approve and make drafts").props.onClick();
  await settle();
  const alert = all(render(component, queue([draft]))).find((node) => node.props.role === "alert");
  const copy = words(alert);
  assert.match(copy, /Approval saved. Check the result in Approvals and check Gmail before trying again/);
  assert.doesNotMatch(words(render(component, queue([draft]))), /TEST_DRAFT_ERROR|drafts are ready/i);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve", "/approvals/a1/execute"]);
});

test("an expired session during Approve and send explains how to sign in without executing", async () => {
  const { component, calls } = load({ respond: async () => {
    throw Object.assign(new Error("401 SESSION_EXPIRED"), { status: 401 });
  } });
  const props = queue([approval()]);
  button(render(component, props), "Approve and send").props.onClick();
  await settle();
  const copy = words(render(component, props));
  assert.match(copy, /sign in again/i);
  assert.doesNotMatch(copy, /401|SESSION_EXPIRED/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve"]);
});

const unverifiedMailbox = () => Object.assign(new Error(
  "Reconnect the band Google account to verify its mailbox before drafting or sending. Nothing was sent."
), { status: 400 });

test("an unverified band mailbox explains reconnecting after an approved send", async () => {
  const { component, calls } = load({ respond: async (path) => {
    if (path.endsWith("/execute")) throw unverifiedMailbox();
    return { ...approval(), status: "approved", executionAttemptedAt: null };
  } });
  button(render(component, queue([approval()])), "Approve and send").props.onClick();
  await settle();
  const after = render(component, queue([]));
  assert.match(words(after), /Not sent.*Band Gmail’s mailbox could not be verified.*Nothing was sent.*Reconnect band Gmail/i);
  assert.equal(button(after, "Retry approved send"), undefined);
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve", "/approvals/a1/execute", "/approvals/a1"]);
});

test("an unverified band mailbox explains reconnecting after a draft refusal", async () => {
  const draft = approval({ actionType: "outbound_email_batch" });
  const { component } = load({ respond: async (path) => {
    if (path.endsWith("/execute")) throw unverifiedMailbox();
    return { status: "approved" };
  } });
  button(render(component, queue([draft])), "Approve and make drafts").props.onClick();
  await settle();
  const alert = all(render(component, queue([draft]))).find((node) => node.props.role === "alert");
  assert.match(words(alert), /Approval saved. Nothing was sent. Reconnect band Gmail/i);
});

test("a selected personal mailbox needing reconnect gets personal recovery guidance", async () => {
  const { component } = load({ respond: async (path) => {
    if (path.endsWith("/execute")) throw Object.assign(new Error("Your selected Gmail needs reconnecting. No email was sent."), { status: 503 });
    return { ...approval(), status: "approved", executionAttemptedAt: null };
  } });
  button(render(component, queue([approval()])), "Approve and send").props.onClick();
  await settle();
  const after = render(component, queue([]));
  assert.match(words(after), /Not sent.*Your selected Gmail needs reconnecting.*Reconnect your Gmail/i);
  assert.equal(button(after, "Retry approved send"), undefined);
});

test("a draft refusal identifies the selected personal mailbox", async () => {
  const draft = approval({ actionType: "outbound_email_batch" });
  const { component } = load({ respond: async (path) => {
    if (path.endsWith("/execute")) throw Object.assign(new Error("Your selected Gmail needs reconnecting. No email was sent."), { status: 503 });
    return { status: "approved" };
  } });
  button(render(component, queue([draft])), "Approve and make drafts").props.onClick();
  await settle();
  const alert = all(render(component, queue([draft]))).find((node) => node.props.role === "alert");
  assert.match(words(alert), /Nothing was sent. Reconnect your Gmail/i);
});

test("executing an approved draft shows mailbox recovery guidance", async () => {
  for (const [error, expected] of [
    [unverifiedMailbox(), /Nothing was sent. Reconnect band Gmail/i],
    [Object.assign(new Error("Your selected Gmail needs reconnecting. No email was sent."), { status: 503 }),
      /Nothing was sent. Reconnect your Gmail/i]
  ]) {
    const draft = approval({ actionType: "outbound_email_batch", status: "approved",
      capabilities: { canApprove: false, canReject: false, canExecute: true, canReconcile: false, canRetry: false } });
    const { component } = load({ respond: async () => { throw error; } });
    const q = { ...queue([]), readyToExecute: [draft] };
    button(render(component, q), "Carry out").props.onClick();
    await settle();
    const alert = all(render(component, q)).find((node) => node.props.role === "alert");
    assert.match(words(alert), expected);
  }
});

function selectPitches(component, q) {
  const publish = all(render(component, q)).find(node => typeof node.props.value === "function").props.value;
  for (const row of q.pendingDecision) publish(row.id, row.revision, false);
  for (const checkbox of all(render(component, q)).filter(node => node.props.type === "checkbox")) {
    checkbox.props.onChange();
  }
}

const noGmail = () => { throw Object.assign(new Error(GMAIL_NOT_CONNECTED), { status: 400 }); };

test("bulk send shares the sticky phone bar with the decision receipt", async () => {
  const { component } = load();
  const q = queue([approval(), approval({ id: "a2" })]);
  selectPitches(component, q);
  const tree = render(component, q);
  const second = all(tree).find(node => node.props.id === "approval-a2");
  all(second).find(node => node.props.type === "checkbox").props.onChange();
  button(second, "Reject").props.onClick();
  button(render(component, q), "Confirm reject").props.onClick();
  await settle();

  const after = render(component, q);
  const bar = all(after).find(node => node.props.className?.split(" ").includes("sticky"));
  assert.match(bar.props.className, /top-\[calc\(4rem\+/);
  const receipt = all(bar).find(node => node.props["aria-live"] === "polite");
  assert.match(words(receipt), /Set aside\./);
  assert.ok(button(bar, "Approve and send 1 selected"));
  assert.equal(button(receipt, "Approve and send 1 selected"), undefined);
});

test("two selected pitches refused for Gmail reveal one alert and never execute", async () => {
  const { component, calls } = load({ respond: noGmail });
  const q = queue([approval(), approval({ id: "a2", title: "Pitch to Willow Room" })]);
  selectPitches(component, q);
  button(render(component, q), "Approve and send 2 selected").props.onClick();
  await settle();
  const tree = render(component, q);
  assert.deepEqual(calls.map(([path]) => path), ["/approvals/a1/approve", "/approvals/a2/approve"]);
  assert.equal(words(tree).split(GMAIL_NOT_CONNECTED).length - 1, 1);
  const alert = all(tree).find(node => node.props.role === "alert" && words(node) === GMAIL_NOT_CONNECTED);
  const scrolls = [];
  alert.props.ref({ scrollIntoView: options => scrolls.push(options.block) });
  assert.deepEqual(scrolls, ["center"]);
});

for (const count of [2, 3]) {
  test(`a mixed send names the ${count - 1} Gmail refusal(s) beside the confirmed result`, async () => {
    const { component, calls } = load({ respond: async path => {
      if (path === "/approvals/a1/approve") return approval();
      if (path === "/approvals/a1/execute") return {
        status: "executed", payload: { executionResult: { gmailMode: "real", sent: [{ recipientId: "recipient-a1", status: "sent" }] } }
      };
      return noGmail();
    } });
    const pitches = [approval(), approval({ id: "a2", title: "Pitch to Willow Room" }), approval({ id: "a3", title: "Pitch to Pine Hall" })].slice(0, count);
    const q = queue(pitches);
    selectPitches(component, q);
    button(render(component, q), `Approve and send ${count} selected`).props.onClick();
    await settle();
    const tree = render(component, queue(pitches.slice(1)));
    const results = all(tree).find(node => node.props["aria-labelledby"] === "pitch-send-results");
    assert.match(words(results), /Pitch to Example Hall.*Sent/);
    const alert = all(results).find(node => node.props.role === "alert");
    assert.match(words(alert), /Gmail is not connected/);
    assert.doesNotMatch(words(alert), /Example Hall|Nothing was drafted or sent/);
    for (const pitch of pitches.slice(1)) assert.ok(words(alert).includes(pitch.title));
    // The list of names may be taller than a phone. Reveal the explanation itself.
    const explanation = all(alert).find(node => node.type === "p" && words(node).includes("Gmail is not connected"));
    const scrolls = [];
    explanation.props.ref({ scrollIntoView: options => scrolls.push(options.block) });
    assert.deepEqual(scrolls, ["center"]);
    assert.deepEqual(calls.map(([path]) => path).filter(path => path.endsWith("/execute")), ["/approvals/a1/execute"]);
  });
}

test("a selected pitch still shows the Gmail refusal with its reject form open", async () => {
  const { component } = load({ respond: noGmail });
  const q = queue([approval()]);
  selectPitches(component, q);
  button(render(component, q), "Reject").props.onClick();
  button(render(component, q), "Approve and send 1 selected").props.onClick();
  await settle();
  const card = all(render(component, q)).find(node => node.props.id === "approval-a1");
  assert.ok(button(card, "Confirm reject"));
  assert.ok(all(card).some(node => node.props.role === "alert" && words(node) === GMAIL_NOT_CONNECTED));
});

test("a refreshed pitch loses its selection instead of inheriting consent", () => {
  const { component } = load();
  const waiting = render(component, queue([approval()]));
  const publish = all(waiting).find(node => typeof node.props.value === "function").props.value;
  publish("a1", 1, true);
  assert.equal(button(render(component, queue([approval()])), "Approve only").props.disabled, true);
  publish("a1", 1, false);
  const first = render(component, queue([approval()]));
  all(first).find(node => node.props.type === "checkbox").props.onChange();
  assert.ok(button(render(component, queue([approval()])), "Approve and send 1 selected"));
  const after = render(component, queue([approval({ revision: 2, contentHash: "b".repeat(64) })]));
  assert.match(words(after), /1 selected pitch changed since you picked it. Review it again./);
  assert.equal(button(after, "Approve and send 1 selected"), undefined);
  assert.equal(all(after).find(node => node.props.type === "checkbox").props.checked, false);
});

test("retry keeps the promoted campaign binding and disappears after a later edit", async () => {
  const promoted = approval({ revision: 2, contentHash: "b".repeat(64), status: "approved", executionAttemptedAt: null });
  const { component, calls } = load({ respond: async path => {
    if (path.endsWith("/execute")) throw new Error("Disconnected");
    return promoted;
  } });
  button(render(component, queue([approval({ actionType: "outbound_email_batch", campaignId: "example-campaign" })])), "Approve and send").props.onClick();
  await settle();
  button(render(component, queue([])), "Retry approved send").props.onClick();
  await settle();
  const requests = calls.filter(([path]) => path.endsWith("/execute")).map(([, init]) => init);
  assert.equal(requests.length, 2);
  for (const init of requests) {
    assert.equal(init.json.expectedRevision, 2);
    assert.equal(init.json.contentHash, promoted.contentHash);
    assert.equal(init.headers["Idempotency-Key"], requests[0].headers["Idempotency-Key"]);
  }
  assert.equal(button(render(component, queue([approval({ revision: 3 })])), "Retry approved send"), undefined);
});

test("lost response retries reuse a key scoped to the action, binding and batch", () => {
  const { reviewedAction, reviewKey, finishReview } = loadWebModule("../src/lib/approval-review.ts");
  const key = (row, kind) => reviewedAction(row, kind).headers["Idempotency-Key"];
  const first = key(approval(), "approve");
  assert.equal(key(approval(), "approve"), first);
  assert.notEqual(key(approval(), "reject"), first);
  assert.notEqual(key(approval({ revision: 2 }), "approve"), first);
  assert.notEqual(key(approval({ contentHash: "c".repeat(64) }), "approve"), first);
  assert.equal(reviewKey(["band", "batch", [approval()]]), reviewKey(["band", "batch", [approval()]]));
  finishReview(first);
  assert.notEqual(key(approval(), "approve"), first);
});

test("booking draft recovery: return one approved draft to review without execution or a recipient change", async () => {
  const row = approval({ status: "approved", lifecycleStage: "ready_to_execute", executionState: "pending",
    actionType: "outbound_email_batch", capabilities: { canExecute: true },
    payload: { bookingReplyId: "message", drafts: [{ message: { to: "example@example.test", subject: "Show", body: "y".repeat(20000) } }] } });
  const { component, calls, refreshes } = load({ respond: async () => ({
    outcome: "applied", approval: { status: "pending", revision: 2, id: row.id }
  }) });
  const show = item => render(component, { ...queue([]), readyToExecute: [item] });
  for (const patch of [{ executionState: "unknown" }, { actionType: "outbound_email_send_batch" },
    { payload: approval().payload }, { capabilities: { canExecute: false } }]) {
    assert.equal(button(show({ ...row, ...patch }), "Return to review"), undefined);
  }
  const reminder = { ...row, actionType: "outbound_email_send_batch", payload: {
    drafts: row.payload.drafts, followUp: { campaignId: "spring", recipients: [{ recipientId: "first" }], step: 1, deliveryMode: "send_on_execution" }
  } };
  assert.ok(button(show(reminder), "Return to review"));
  assert.equal(button(show({ ...reminder, executionAttemptedAt: "2027-01-01" }), "Return to review"), undefined);
  const reset = button(show(row), "Return to review");
  assert.ok(reset);
  reset.props.onClick();
  await settle();
  assert.deepEqual(calls.map(([path, init]) => [path, init.method]), [["/approvals/a1/content", "PATCH"]]);
  assert.ok(calls[0][1].headers["Idempotency-Key"]);
  assert.deepEqual({ ...calls[0][1].json }, { expectedRevision: 1, contentHash: row.contentHash, returnToReview: true });
  assert.equal(refreshes.length, 1);
});

test("Carry out explains a social approval completed without a connected account", async () => {
  const row = approval({ actionType: "social_post_batch", status: "approved", title: "Social post",
    payload: {}, capabilities: { canExecute: true } });
  const { component } = load({ respond: async () => ({
    ...row, status: "executed", payload: { executionResult: { noAccount: true, results: [] } }
  }) });
  button(render(component, { ...queue([]), readyToExecute: [row] }), "Carry out").props.onClick();
  await settle();
  assert.match(words(render(component, queue([]))), /Captions approved.*No social account is connected for this drop.*Nothing was posted.*Download CSV/);
});

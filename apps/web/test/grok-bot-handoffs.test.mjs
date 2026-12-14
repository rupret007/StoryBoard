import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import storyboard, { scrubClipboardText } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const shared = {
  ...storyboard,
  GROKBOT_RESULT_OUTCOMES: ["reached", "left_message", "no_answer", "info_found", "declined", "other"],
  GROKBOT_RESULT_OUTCOME_LABELS: { reached: "Reached them", left_message: "Left a message", no_answer: "No answer", info_found: "Found the information", declined: "They passed", other: "Other" },
  GROKBOT_INTEREST: ["yes", "maybe", "no", "unknown"],
  GROKBOT_INTEREST_LABELS: { yes: "Interested", maybe: "Maybe", no: "Not interested", unknown: "Not clear" }
};
const handoff = (patch = {}) => ({
  id: "h1", kind: "call", status: "awaiting_approval", summary: "Call Example Hall", deepLink: "https://app.example.com/venues?venue=v1",
  suggestedByApp: true, lastError: null, responseNote: null, approvedAt: null, result: null, createdAt: "2026-12-03T10:00:00.000Z",
  briefing: { version: 1, kind: "call", goal: "g", context: "c", facts: [], questions: [], guardrails: [], text: "Goal: Call the venue\nRules\n- Do not agree to dates, fees or terms." },
  ...patch
});
const list = (patch = {}) => ({ configured: false, canRequest: true, canApprove: false, escalations: [handoff()], ...patch });
const suggestion = { kind: "call", venueId: "v2", opportunityId: null, reason: "No booking email, but there is a phone number.", summary: "Call Example Room and ask how they book shows." };

function load(requests, respond, extras = {}) {
  let component;
  const events = extras.events ?? [];
  const copied = extras.copied ?? [];
  const timers = extras.timers ?? [];
  const reviewDetails = loadWebModule("../src/components/grok-bot-review-details.tsx", { imports: { "@storyboard/shared": shared } });
  const { GrokBotHandoffs } = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      "@/lib/observability/band-events": {
        captureBandEvent(event, properties) {
          events.push({ event, properties: { ...properties } });
          return { sent: true, properties };
        }
      },
      react: extras.react ?? {
        useState: (initial) => component.useState(initial),
        useEffect() {},
        useRef(initial) { return { current: initial }; }
      }
    },
    globals: {
      setTimeout(fn, ms) {
        const id = timers.length + 1;
        timers.push({ id, fn, ms, cleared: false });
        return id;
      },
      clearTimeout(id) {
        const timer = timers.find((item) => item.id === id);
        if (timer) timer.cleared = true;
      },
      FormData: class {
        constructor(fields) { this.fields = fields; }
        get(name) { return this.fields[name] ?? null; }
        getAll(name) { return this.fields[name] ?? []; }
      },
      navigator: {
        clipboard: {
          writeText: async (value) => {
            if (extras.failCopy) throw new Error("clipboard denied");
            copied.push(value);
          }
        }
      },
      ...(extras.globals ?? {})
    }
  });
  component = extras.mount ?? mountComponent(GrokBotHandoffs);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.method ?? "GET", init?.json ?? null])));
const button = (tree, label) => elements(tree).find(({ type, props }) => type === "button" && [props.children].flat().join("") === label);
const flush = () => new Promise(setImmediate);

test("a member prepares a suggested handoff; it waits for an owner and nothing is sent", async () => {
  const requests = [];
  const component = load(requests, async () => handoff({ id: "h2", summary: suggestion.summary }));
  const props = { artistId: "test-band", initial: list(), suggestions: [suggestion] };
  let tree = component.render(props);
  assert.match(text(tree), /No booking email, but there is a phone number\./);
  assert.match(text(tree), /Waiting for an owner to approve/);
  assert.match(text(tree), /Do not agree to dates, fees or terms/);
  assert.equal(button(tree, "Approve handoff"), undefined, "members cannot approve");
  button(tree, "Prepare a handoff").props.onClick();
  await flush();
  tree = component.render(props);
  assert.deepEqual(sent(requests), [["test-band", "/grokbot/escalations", "POST", { kind: "call", summary: suggestion.summary, suggestedByApp: true, venueId: "v2" }]]);
  assert.match(text(tree), /saved for an owner to approve\. Nothing was sent\./);
  assert.equal(button(tree, "Prepare a handoff"), undefined, "a prepared suggestion leaves the list");
});

test("the rendered briefing summary is a 44px tap target", () => {
  const component = load([], async () => handoff());
  const tree = component.render({ artistId: "test-band", initial: list(), suggestions: [] });
  const summary = elements(tree).find(({ type, props }) => type === "summary" && props.children === "Briefing for Grok Bot");
  assert.ok(summary, "briefing summary not rendered");
  assert.match(summary.props.className, /\bmin-h-11\b/);
});

test("an owner approves; without a connection the briefing stays in the app", async () => {
  const requests = [];
  const component = load(requests, async () => handoff({ status: "not_configured", approvedAt: "2026-12-03T11:00:00.000Z" }));
  const props = { artistId: "test-band", initial: list({ canApprove: true }), suggestions: [] };
  button(component.render(props), "Approve handoff").props.onClick();
  await flush();
  const tree = component.render(props);
  assert.deepEqual(sent(requests), [["test-band", "/grokbot/escalations/h1/approve", "POST", null]]);
  assert.match(text(tree), /Hand the briefing to Grok Bot yourself; nothing was sent\./);
  assert.equal(button(tree, "Retry"), undefined, "a parked handoff is not retried until a webhook is configured");
  assert.ok(button(tree, "Record the result"));
});

test("recording a result sends the structured record and an optional next-step task", async () => {
  const requests = [];
  const approved = handoff({ status: "not_configured", approvedAt: "2026-12-03T11:00:00.000Z" });
  const component = load(requests, async (_path, init) => ({ ...approved, status: "answered", result: { outcome: init.json.outcome, summary: init.json.summary, facts: [], nextSteps: init.json.nextSteps } }));
  const props = { artistId: "test-band", initial: list({ escalations: [approved] }), suggestions: [] };
  button(component.render(props), "Record the result").props.onClick();
  const form = () => elements(component.render(props)).find(({ type }) => type === "form");
  form().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.match(text(component.render(props)), /Add a short summary/);
  assert.equal(requests.length, 0);
  const byName = (name) => elements(component.render(props)).find(({ props: p }) => p?.name === name);
  byName("summary").props.onChange({ target: { value: "Open in April" } });
  byName("nextStep").props.onChange({ target: { value: "Pitch April dates" } });
  form().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(sent(requests), [["test-band", "/grokbot/escalations/h1/result", "POST", { outcome: "reached", summary: "Open in April", nextSteps: ["Pitch April dates"], followUpTask: true }]]);
  const tree = component.render(props);
  assert.match(text(tree), /Reached them :\s+Open in April/);
  assert.match(text(tree), /next step added to Tasks\. Nothing was sent\./);
});

test("viewers read only, and the page and Ask Grok Bot say an owner approves first", () => {
  const component = load([], async () => ({}));
  const tree = component.render({ artistId: "test-band", initial: list({ canRequest: false }), suggestions: [suggestion] });
  assert.equal(button(tree, "Approve handoff"), undefined);
  assert.equal(button(tree, "Prepare a handoff"), undefined);
  assert.equal(button(tree, "Retry"), undefined);
  assert.equal(button(tree, "Record the result"), undefined);
  assert.ok(button(tree, "Copy briefing"), "reading the briefing is not a send");
  const page = readFileSync(new URL("../src/app/(app)/grok-bot/page.tsx", import.meta.url), "utf8");
  assert.match(page, /Nothing is sent to venues without owner approval\./);
  assert.match(page, /sends it to the live Grok Bot/);
  const ask = readFileSync(new URL("../src/components/ask-grok-bot.tsx", import.meta.url), "utf8");
  assert.match(ask, /Saved for an owner to approve\. Nothing goes to Grok Bot until then/);
});

test("a call result can carry who they spoke with, dates offered, terms and a follow-up; research results cannot", async () => {
  const requests = [];
  const approved = handoff({ status: "not_configured", approvedAt: "2026-12-03T11:00:00.000Z" });
  const component = load(requests, async (_path, init) => ({ ...approved, status: "answered", outcomeTaskId: "t1",
    result: { outcome: init.json.outcome, summary: init.json.summary, facts: [], nextSteps: [], booking: { interest: "yes", datesOffered: [], ...init.json.booking } } }));
  const props = { artistId: "test-band", initial: list({ escalations: [approved] }), suggestions: [] };
  button(component.render(props), "Record the result").props.onClick();
  const byName = (name) => elements(component.render(props)).find(({ props: p }) => p?.name === name);
  byName("summary").props.onChange({ target: { value: "Talked to the buyer" } });
  byName("contactRole").props.onChange({ target: { value: "Talent buyer" } });
  byName("interest").props.onChange({ target: { value: "yes" } });
  byName("offered0").props.onChange({ target: { value: "2026-12-12" } });
  byName("offerTerms").props.onChange({ target: { value: "$300 guarantee" } });
  byName("followUpOn").props.onChange({ target: { value: "2026-12-07" } });
  elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(sent(requests), [["test-band", "/grokbot/escalations/h1/result", "POST", { outcome: "reached", summary: "Talked to the buyer", nextSteps: [],
    booking: { reached: true, interest: "yes", datesOffered: ["2026-12-12"], contactRole: "Talent buyer", offerTerms: "$300 guarantee", followUpOn: "2026-12-07" } }]]);
  const tree = component.render(props);
  assert.match(text(tree), /The dates, terms and follow-up are in Tasks\. Nothing was sent or accepted\./);
  assert.match(text(tree), /Interested\. Spoke with: Talent buyer\. Dates offered: Sat, Dec 12\. Terms: \$300 guarantee\. Follow up Mon, Dec 7/);

  const research = handoff({ id: "h3", kind: "research", status: "not_configured", approvedAt: "2026-12-03T11:00:00.000Z" });
  const other = load([], async () => ({}));
  const researchProps = { artistId: "test-band", initial: list({ escalations: [research] }), suggestions: [] };
  button(other.render(researchProps), "Record the result").props.onClick();
  assert.equal(elements(other.render(researchProps)).find(({ props: p }) => p?.name === "offered0"), undefined);
  const ask = readFileSync(new URL("../src/components/ask-grok-bot.tsx", import.meta.url), "utf8");
  assert.match(ask, /reply_chase: "Chase a reply"/);
  assert.match(ask, /says it is an AI if asked/);
});

test("a review-only handoff puts the result in the active band's approval queue", async () => {
  const requests = [];
  const approved = handoff({
    status: "not_configured", approvedAt: "2026-12-03T11:00:00.000Z",
    briefing: { ...handoff().briefing, packet: { version: 2, mode: "review_only", availableDates: ["2030-04-19"] } }
  });
  const component = load(requests, async (_path, init) => ({ ...approved, status: "answered", result: init.json, responseApprovalId: "approval-example" }));
  const props = { artistId: "test-band", initial: list({ escalations: [approved] }), suggestions: [] };
  button(component.render(props), "Record the result").props.onClick();
  const form = elements(component.render(props)).find(({ type }) => type === "form");
  form.props.onSubmit({
    preventDefault() {},
    currentTarget: {
      outcome: "info_found", offered: ["2030-04-19", ""], fee: "450", currency: "USD",
      terms: "Sound included", nextStep: "Review with the band", notes: "Example Hall has one opening.",
      subject: "April availability", body: "Thanks for sending the date."
    }
  });
  await flush();
  assert.deepEqual(sent(requests), [["test-band", "/grokbot/escalations/h1/result", "POST", {
    version: 2, outcome: "info_found", offeredDates: ["2030-04-19"], fee: { amountMinor: 45000, currency: "USD" },
    terms: "Sound included", nextStep: "Review with the band", notes: "Example Hall has one opening.",
    draftReply: { subject: "April availability", body: "Thanks for sending the date." }
  }]]);
  const output = component.render(props);
  assert.match(text(output), /Result saved in Approvals/);
  assert.ok(elements(output).some(({ props: element }) => element?.href === "/approvals#approval-approval-example"));
});

test("a live connection shows its status, a failed handoff can be retried, and analytics stay scrubbed", async () => {
  const requests = [];
  const events = [];
  const failed = handoff({ status: "failed", approvedAt: "2026-12-03T11:00:00.000Z", lastError: "webhook responded 502" });
  const component = load(requests, async () => ({ ...failed, status: "sent", lastError: null }), { events });
  const props = { artistId: "test-band", initial: list({ configured: true, canApprove: true, escalations: [failed] }), suggestions: [] };
  const tree = component.render(props);
  assert.match(text(tree), /Grok Bot webhook active/);
  assert.match(text(tree), /Grok Bot did not accept the handoff \(502\)\./);
  assert.match(button(tree, "Retry").props.className, /min-h-11/);
  assert.match(button(tree, "Copy briefing").props.className, /min-h-11/);
  button(tree, "Retry").props.onClick();
  await flush();
  assert.deepEqual(sent(requests), [["test-band", "/grokbot/escalations/h1/retry", "POST", null]]);
  assert.deepEqual(events, [{ event: "grokbot_handoff_retried", properties: { type: "call", dispatchStatus: "sent" } }]);
  assert.match(text(component.render(props)), /Handoff sent to Grok Bot\./);
  const payload = JSON.stringify(events);
  for (const secret of ["Example Hall", "502", "booker@", "+1"]) assert.equal(payload.includes(secret), false, secret);

  const member = load([], async () => ({}));
  const memberTree = member.render({ artistId: "test-band", initial: list({ canApprove: false, escalations: [failed] }), suggestions: [] });
  assert.equal(button(memberTree, "Retry"), undefined);
  assert.match(text(memberTree), /Grok Bot did not accept the handoff \(502\)\./);

  const unsafe = handoff({ id: "h-secret", status: "failed", approvedAt: "2026-12-03T11:00:00.000Z", lastError: "Bearer secret booker@venue.example +1 512 555 0100" });
  const hidden = load([], async () => ({}));
  const hiddenText = text(hidden.render({ artistId: "test-band", initial: list({ canApprove: true, escalations: [unsafe] }), suggestions: [] }));
  assert.doesNotMatch(hiddenText, /booker@venue\.example|512 555|Bearer secret/);
});

function inside(tree, type, testId) {
  function walk(node, nested) {
    if (!node || typeof node !== "object") return false;
    const next = nested || node.type === type;
    if (node.props?.["data-testid"] === testId) return next;
    return [node.props?.children].flat().some((child) => walk(child, next));
  }
  return walk(tree, false);
}

test("copy briefing scrubs contact details, resets, and offers a manual fallback", async () => {
  const copied = [];
  const timers = [];
  const requests = [];
  const events = [];
  const dirty = "Reach booker@venue.example or +1 512 555 0100\u200b. Token sk-abcdefghijklmnop";
  const briefing = { ...handoff().briefing, text: dirty };
  const component = load(requests, async () => ({}), { copied, timers, events });
  const props = { artistId: "test-band", initial: list({ escalations: [handoff({ briefing })] }), suggestions: [] };
  button(component.render(props), "Copy briefing").props.onClick();
  await flush();
  const expected = scrubClipboardText(dirty);
  assert.deepEqual(copied, [expected]);
  assert.deepEqual(events, [{ event: "grokbot_handoff_copied", properties: { type: "call" } }]);
  assert.equal(JSON.stringify(events).includes("booker"), false);
  assert.equal(JSON.stringify(events).includes("Goal"), false);
  assert.equal(JSON.stringify(events).includes(dirty), false);
  assert.equal(expected.includes("booker@venue.example"), false);
  assert.equal(expected.includes("512"), false);
  assert.equal(expected.includes("sk-"), false);
  assert.equal(requests.length, 0);
  let tree = component.render(props);
  assert.ok(button(tree, "Copied"));
  const reset = timers.find((timer) => timer.ms === 2_500 && !timer.cleared);
  assert.ok(reset);
  reset.fn();
  tree = component.render(props);
  assert.ok(button(tree, "Copy briefing"));
  assert.equal(button(tree, "Copied"), undefined);

  const denied = [];
  const deniedEvents = [];
  const failing = load([], async () => ({}), { copied: denied, failCopy: true, events: deniedEvents });
  button(failing.render(props), "Copy briefing").props.onClick();
  await flush();
  const fallback = failing.render(props);
  const box = elements(fallback).find(({ props: node }) => node?.["data-testid"] === "copy-briefing-fallback-h1");
  assert.equal(box?.props.value, expected);
  assert.equal(inside(fallback, "details", "copy-briefing-fallback-h1"), false);
  assert.match(button(fallback, "Dismiss").props.className, /min-h-11/);
  assert.equal(denied.length, 0);
  assert.deepEqual(deniedEvents, []);
  assert.doesNotMatch(text(fallback), /could not be copied/);
  button(fallback, "Dismiss").props.onClick();
  assert.equal(elements(failing.render(props)).find(({ props: node }) => node?.["data-testid"] === "copy-briefing-fallback-h1"), undefined);
});

test("retry stays hidden while sending and until a webhook is configured", () => {
  const pending = handoff({ status: "failed", approvedAt: "2026-12-03T11:00:00.000Z", lastError: "dispatch pending", updatedAt: new Date(Date.now() - 30_000).toISOString() });
  const sending = load([], async () => ({}));
  const sendingTree = sending.render({ artistId: "test-band", initial: list({ configured: true, canApprove: true, escalations: [pending] }), suggestions: [] });
  assert.equal(button(sendingTree, "Retry"), undefined);
  assert.match(text(sendingTree), /Sending this handoff to Grok Bot/);

  const unknownAge = handoff({ status: "failed", approvedAt: "2026-12-03T11:00:00.000Z", lastError: "dispatch pending" });
  const hidden = load([], async () => ({}));
  assert.equal(button(hidden.render({ artistId: "test-band", initial: list({ configured: true, canApprove: true, escalations: [unknownAge] }), suggestions: [] }), "Retry"), undefined);

  const stale = handoff({ status: "failed", approvedAt: "2026-12-03T11:00:00.000Z", lastError: "dispatch pending", updatedAt: new Date(Date.now() - 180_000).toISOString() });
  const stuck = load([], async () => ({}));
  const stuckTree = stuck.render({ artistId: "test-band", initial: list({ configured: true, canApprove: true, escalations: [stale] }), suggestions: [] });
  assert.ok(button(stuckTree, "Retry"));
  assert.doesNotMatch(text(stuckTree), /Sending this handoff to Grok Bot/);

  const parked = handoff({ status: "not_configured", approvedAt: "2026-12-03T11:00:00.000Z" });
  const quiet = load([], async () => ({}));
  assert.equal(button(quiet.render({ artistId: "test-band", initial: list({ configured: false, canApprove: true, escalations: [parked] }), suggestions: [] }), "Retry"), undefined);
  const ready = load([], async () => ({}));
  assert.ok(button(ready.render({ artistId: "test-band", initial: list({ configured: true, canApprove: true, escalations: [parked] }), suggestions: [] }), "Retry"));
});

test("a fresh dispatch pending row reveals Retry when its two-minute wait elapses", async () => {
  const started = Date.now();
  const updatedAt = new Date(started - 45_000).toISOString();
  const pending = handoff({ status: "failed", approvedAt: "2026-12-03T11:00:00.000Z", lastError: "dispatch pending", updatedAt });
  const timers = [];
  const react = createReact();
  const reviewDetails = loadWebModule("../src/components/grok-bot-review-details.tsx", { imports: { "@storyboard/shared": shared } });
  const { GrokBotHandoffs } = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: () => async () => { throw new Error("poll should not start"); } },
      "@/lib/observability/band-events": { captureBandEvent() { return { sent: false, properties: {} }; } },
      react
    },
    globals: {
      setTimeout(fn, ms) { const id = timers.length + 1; timers.push({ id, fn, ms, cleared: false }); return id; },
      clearTimeout(id) { const timer = timers.find((item) => item.id === id); if (timer) timer.cleared = true; }
    }
  });
  const props = { artistId: "test-band", initial: list({ configured: true, canApprove: true, escalations: [pending] }), suggestions: [] };
  let tree = react.render(GrokBotHandoffs, props);
  assert.equal(button(tree, "Retry"), undefined);
  react.flush();
  const unlock = timers.find((timer) => timer.ms > 60_000 && timer.ms <= 75_001);
  assert.ok(unlock, `expected a wait near 75s, saw ${timers.map((timer) => timer.ms).join(",")}`);
  assert.equal(elements(tree).some(({ props: node }) => node?.["data-testid"] === "grokbot-live-poll"), false);
  unlock.fn();
  tree = react.render(GrokBotHandoffs, props);
  assert.ok(button(tree, "Retry"));
  assert.doesNotMatch(text(tree), /Sending this handoff to Grok Bot/);
  react.flush();
  assert.equal(unlock.cleared, true, "the wait is cleared once the row is old enough to retry");

  const listTimers = [];
  const listReact = createReact();
  const documentStub = {
    hidden: false,
    addEventListener() {},
    removeEventListener() {}
  };
  const sentRow = handoff({ id: "h-sent", status: "sent", approvedAt: "2026-12-03T11:00:00.000Z" });
  const { GrokBotHandoffs: ListHandoffs } = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: () => async () => ({ configured: true, canRequest: true, canApprove: true, escalations: [sentRow] }) },
      "@/lib/observability/band-events": { captureBandEvent() { return { sent: false, properties: {} }; } },
      react: listReact
    },
    globals: {
      document: documentStub,
      setTimeout(fn, ms) { const id = listTimers.length + 1; listTimers.push({ id, fn, ms, cleared: false }); return id; },
      clearTimeout(id) { const timer = listTimers.find((item) => item.id === id); if (timer) timer.cleared = true; }
    }
  });
  const mixed = { artistId: "test-band", initial: list({ configured: true, canApprove: true, escalations: [pending, sentRow] }), suggestions: [] };
  listReact.render(ListHandoffs, mixed);
  listReact.flush();
  const pendingUnlock = listTimers.find((timer) => timer.ms > 60_000);
  const poll = listTimers.find((timer) => timer.ms === 6_000);
  assert.ok(pendingUnlock);
  assert.ok(poll);
  poll.fn();
  await flush();
  listReact.render(ListHandoffs, mixed);
  listReact.flush();
  assert.equal(pendingUnlock.cleared, true, "dropping the pending row clears its wait");

  const unmountTimers = [];
  const unmountReact = createReact();
  const unmountModule = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: () => async () => { throw new Error("poll should not start"); } },
      "@/lib/observability/band-events": { captureBandEvent() { return { sent: false, properties: {} }; } },
      react: unmountReact
    },
    globals: {
      setTimeout(fn, ms) { const id = unmountTimers.length + 1; unmountTimers.push({ id, fn, ms, cleared: false }); return id; },
      clearTimeout(id) { const timer = unmountTimers.find((item) => item.id === id); if (timer) timer.cleared = true; }
    }
  });
  unmountReact.render(unmountModule.GrokBotHandoffs, props);
  unmountReact.flush();
  assert.ok(unmountTimers.some((timer) => timer.ms > 60_000));
  unmountReact.cleanup();
  assert.ok(unmountTimers.every((timer) => timer.cleared));
});

test("the live indicator shows only while visible polling is active", async () => {
  const requests = [];
  const timers = [];
  const documentStub = {
    hidden: false,
    listeners: new Map(),
    addEventListener(type, fn) { this.listeners.set(type, fn); },
    removeEventListener(type, fn) { if (this.listeners.get(type) === fn) this.listeners.delete(type); }
  };
  const react = createReact();
  const reviewDetails = loadWebModule("../src/components/grok-bot-review-details.tsx", { imports: { "@storyboard/shared": shared } });
  const sentRow = handoff({ status: "sent", approvedAt: "2026-12-03T11:00:00.000Z" });
  const { GrokBotHandoffs } = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: () => async () => ({ configured: true, canRequest: true, canApprove: true, escalations: [sentRow] }) },
      "@/lib/observability/band-events": { captureBandEvent() { return { sent: false, properties: {} }; } },
      react
    },
    globals: {
      document: documentStub,
      setTimeout(fn, ms) { const id = timers.length + 1; timers.push({ id, fn, ms, cleared: false }); return id; },
      clearTimeout(id) { const timer = timers.find((item) => item.id === id); if (timer) timer.cleared = true; }
    }
  });
  const open = { artistId: "test-band", initial: list({ configured: true, escalations: [sentRow] }), suggestions: [] };
  let tree = react.render(GrokBotHandoffs, open);
  assert.equal(elements(tree).find(({ props: node }) => node?.["data-testid"] === "grokbot-live-poll"), undefined);
  react.flush();
  tree = react.render(GrokBotHandoffs, open);
  const indicator = elements(tree).find(({ props: node }) => node?.["data-testid"] === "grokbot-live-poll");
  assert.equal(indicator?.props.role, "status");
  assert.match(indicator?.props.className, /min-h-11/);
  assert.match(indicator?.props.className, /text-\[var\(--text-muted\)\]/);
  assert.match(text(indicator), /Live · checking every 6s/);
  assert.ok(elements(indicator).some(({ props: node }) => String(node?.className).includes("bg-[var(--success)]")));
  documentStub.hidden = true;
  documentStub.listeners.get("visibilitychange")();
  tree = react.render(GrokBotHandoffs, open);
  assert.equal(elements(tree).find(({ props: node }) => node?.["data-testid"] === "grokbot-live-poll"), undefined);
  assert.equal(requests.length, 0);
  documentStub.hidden = false;
  documentStub.listeners.get("visibilitychange")();
  await flush();
  tree = react.render(GrokBotHandoffs, open);
  assert.match(text(tree), /Live · checking every 6s/);
  react.cleanup();
  assert.equal(documentStub.listeners.size, 0);

  const idleReact = createReact();
  const idle = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: () => async () => { throw new Error("poll should not start"); } },
      "@/lib/observability/band-events": { captureBandEvent() { return { sent: false, properties: {} }; } },
      react: idleReact
    },
    globals: {
      document: { hidden: false, addEventListener() {}, removeEventListener() {} },
      setTimeout() { return 1; },
      clearTimeout() {}
    }
  });
  idleReact.render(idle.GrokBotHandoffs, { artistId: "test-band", initial: list(), suggestions: [] });
  idleReact.flush();
  const idleTree = idleReact.render(idle.GrokBotHandoffs, { artistId: "test-band", initial: list(), suggestions: [] });
  assert.equal(elements(idleTree).find(({ props: node }) => node?.["data-testid"] === "grokbot-live-poll"), undefined);
});

test("preparing and approving a handoff records only the kind and dispatch status", async () => {
  const requests = [];
  const events = [];
  const component = load(requests, async (_path, init) => init?.method === "POST" && String(_path).endsWith("/approve")
    ? handoff({ status: "sent", approvedAt: "2026-12-03T11:00:00.000Z" })
    : handoff({ id: "h2", summary: suggestion.summary }), { events });
  const props = { artistId: "test-band", initial: list({ canApprove: true, configured: true, escalations: [] }), suggestions: [suggestion] };
  button(component.render(props), "Prepare a handoff").props.onClick();
  await flush();
  button(component.render(props), "Approve handoff").props.onClick();
  await flush();
  assert.deepEqual(events, [
    { event: "grokbot_handoff_created", properties: { type: "call" } },
    { event: "grokbot_handoff_approved", properties: { type: "call", dispatchStatus: "sent" } }
  ]);
  assert.equal(JSON.stringify(events).includes("Example"), false);
});

function sameDeps(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

function createReact() {
  const states = [];
  const effects = [];
  const refs = [];
  let cursor = 0;
  let effectCursor = 0;
  let refCursor = 0;
  return {
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
      return [states[index], (value) => { states[index] = typeof value === "function" ? value(states[index]) : value; }];
    },
    useRef(initial) {
      const index = refCursor++;
      if (!Object.prototype.hasOwnProperty.call(refs, index)) refs[index] = { current: initial };
      return refs[index];
    },
    useEffect(fn, deps) {
      const index = effectCursor++;
      const prev = effects[index];
      const dirty = !prev || !sameDeps(prev.deps, deps);
      effects[index] = { fn, deps, cleanup: prev?.cleanup, dirty, ran: prev?.ran === true };
    },
    begin() { cursor = 0; effectCursor = 0; refCursor = 0; },
    render(Component, props) {
      this.begin();
      return Component(props);
    },
    flush() {
      for (const effect of effects) {
        if (!effect || (effect.ran && !effect.dirty)) continue;
        effect.cleanup?.();
        const cleanup = effect.fn();
        effect.cleanup = typeof cleanup === "function" ? cleanup : undefined;
        effect.dirty = false;
        effect.ran = true;
      }
    },
    cleanup() { for (const effect of effects) effect?.cleanup?.(); }
  };
}

test("live polling runs every 6 seconds only for open handoffs and pauses while hidden", async () => {
  const requests = [];
  const timers = [];
  const documentStub = {
    hidden: false,
    listeners: new Map(),
    addEventListener(type, fn) { this.listeners.set(type, fn); },
    removeEventListener(type, fn) { if (this.listeners.get(type) === fn) this.listeners.delete(type); }
  };
  const react = createReact();
  let view;
  const reviewDetails = loadWebModule("../src/components/grok-bot-review-details.tsx", { imports: { "@storyboard/shared": shared } });
  const { GrokBotHandoffs } = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return { configured: true, canRequest: true, canApprove: true, escalations: [handoff({ status: "in_progress", approvedAt: "2026-12-03T11:00:00.000Z" })] }; } },
      "@/lib/observability/band-events": { captureBandEvent() { return { sent: false, properties: {} }; } },
      react
    },
    globals: {
      document: documentStub,
      setTimeout(fn, ms) { const id = timers.length + 1; timers.push({ id, fn, ms, cleared: false }); return id; },
      clearTimeout(id) { const timer = timers.find((item) => item.id === id); if (timer) timer.cleared = true; }
    }
  });
  view = (props) => react.render(GrokBotHandoffs, props);
  const open = { artistId: "test-band", initial: list({ configured: true, escalations: [handoff({ status: "sent", approvedAt: "2026-12-03T11:00:00.000Z" })] }), suggestions: [] };
  view(open);
  react.flush();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 6_000);
  assert.equal(requests.length, 0);
  timers[0].fn();
  await flush();
  assert.equal(requests[0].path, "/grokbot/escalations");
  assert.equal(requests[0].init, undefined);
  documentStub.hidden = true;
  timers[0].fn();
  await flush();
  assert.equal(requests.length, 1);
  documentStub.hidden = false;
  documentStub.listeners.get("visibilitychange")();
  await flush();
  assert.equal(requests.length, 2);
  react.cleanup();
  assert.equal(timers[0].cleared, true);
  assert.equal(documentStub.listeners.size, 0);
  timers[0].fn();
  await flush();
  assert.equal(requests.length, 2);

  const quietTimers = [];
  const quietReact = createReact();
  const quietModule = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: () => async () => { throw new Error("poll should not start"); } },
      "@/lib/observability/band-events": { captureBandEvent() { return { sent: false, properties: {} }; } },
      react: quietReact
    },
    globals: { document: documentStub, setTimeout(fn, ms) { quietTimers.push({ fn, ms }); return 1; }, clearTimeout() {} }
  });
  quietReact.render(quietModule.GrokBotHandoffs, { artistId: "test-band", initial: list(), suggestions: [] });
  quietReact.flush();
  assert.deepEqual(quietTimers, []);
});

test("live polling skips an overlapping fetch, stops on 401, and backs off after network errors", async () => {
  const reviewDetails = loadWebModule("../src/components/grok-bot-review-details.tsx", { imports: { "@storyboard/shared": shared } });
  const documentStub = {
    hidden: false,
    listeners: new Map(),
    addEventListener(type, fn) { this.listeners.set(type, fn); },
    removeEventListener() {}
  };
  const open = { artistId: "test-band", initial: list({ configured: true, escalations: [handoff({ status: "sent", approvedAt: "2026-12-03T11:00:00.000Z" })] }), suggestions: [] };

  const overlapRequests = [];
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  const overlapTimers = [];
  const overlapReact = createReact();
  const overlap = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: () => async () => { overlapRequests.push("poll"); await gate; return { configured: true, canRequest: true, canApprove: true, escalations: [] }; } },
      "@/lib/observability/band-events": { captureBandEvent() { return { sent: false, properties: {} }; } },
      react: overlapReact
    },
    globals: {
      document: documentStub,
      setTimeout(fn, ms) { const id = overlapTimers.length + 1; overlapTimers.push({ id, fn, ms }); return id; },
      clearTimeout() {}
    }
  });
  overlapReact.render(overlap.GrokBotHandoffs, open);
  overlapReact.flush();
  overlapTimers[0].fn();
  overlapTimers[0].fn();
  assert.equal(overlapRequests.length, 1);
  release();
  await flush();
  assert.equal(overlapRequests.length, 1);

  const denied = [];
  const deniedTimers = [];
  const deniedReact = createReact();
  const deniedModule = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: () => async () => { denied.push("poll"); const error = new Error("Sign in again"); error.status = 401; throw error; } },
      "@/lib/observability/band-events": { captureBandEvent() { return { sent: false, properties: {} }; } },
      react: deniedReact
    },
    globals: {
      document: documentStub,
      setTimeout(fn, ms) { const id = deniedTimers.length + 1; deniedTimers.push({ id, fn, ms }); return id; },
      clearTimeout() {}
    }
  });
  deniedReact.render(deniedModule.GrokBotHandoffs, open);
  deniedReact.flush();
  deniedTimers[0].fn();
  await flush();
  deniedTimers[0].fn();
  await flush();
  assert.equal(denied.length, 1);

  const failures = [];
  const failureTimers = [];
  const failureReact = createReact();
  const failing = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: () => async () => { failures.push("poll"); throw new Error("network down"); } },
      "@/lib/observability/band-events": { captureBandEvent() { return { sent: false, properties: {} }; } },
      react: failureReact
    },
    globals: {
      document: documentStub,
      setTimeout(fn, ms) { const id = failureTimers.length + 1; failureTimers.push({ id, fn, ms, cleared: false }); return id; },
      clearTimeout(id) { const timer = failureTimers.find((item) => item.id === id); if (timer) timer.cleared = true; }
    }
  });
  failureReact.render(failing.GrokBotHandoffs, open);
  failureReact.flush();
  assert.equal(failureTimers[0].ms, 6_000);
  failureTimers[0].fn();
  await flush();
  assert.equal(failureTimers.at(-1).ms, 12_000);
  failureTimers.at(-1).fn();
  await flush();
  assert.equal(failureTimers.at(-1).ms, 24_000);
  failureTimers.at(-1).fn();
  await flush();
  assert.equal(failures.length, 3);
  const stopped = failures.length;
  failureTimers.at(-1).fn();
  await flush();
  assert.equal(failures.length, stopped);
});

test("a copied briefing from band A does not appear after switching to B and back to A", async () => {
  const react = createReact();
  const copied = [];
  let finish = () => {};
  const reviewDetails = loadWebModule("../src/components/grok-bot-review-details.tsx", { imports: { "@storyboard/shared": shared } });
  const { GrokBotHandoffs } = loadWebModule("../src/app/(app)/grok-bot/grok-bot-handoffs.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@/components/grok-bot-review-details": reviewDetails,
      "@/lib/api": { scopedApiFetch: () => async () => ({ configured: false, canRequest: true, canApprove: false, escalations: [] }) },
      "@/lib/observability/band-events": { captureBandEvent() { return { sent: false, properties: {} }; } },
      react
    },
    globals: {
      navigator: {
        clipboard: {
          writeText(value) {
            return new Promise((resolve) => {
              finish = () => { copied.push(value); resolve(); };
            });
          }
        }
      },
      setTimeout() { return 1; },
      clearTimeout() {}
    }
  });
  const briefing = { ...handoff().briefing, text: "Reach booker@venue.example or +1 512 555 0100" };
  const propsFor = (artistId) => ({ artistId, initial: list({ escalations: [handoff({ briefing })] }), suggestions: [] });
  const view = (artistId) => react.render(GrokBotHandoffs, propsFor(artistId));
  view("band-a");
  react.flush();
  button(view("band-a"), "Copy briefing").props.onClick();
  view("band-b");
  react.flush();
  assert.equal(button(view("band-b"), "Copied"), undefined);
  view("band-a");
  react.flush();
  finish();
  await flush();
  const tree = view("band-a");
  assert.equal(button(tree, "Copied"), undefined);
  assert.ok(button(tree, "Copy briefing"));
  assert.equal(copied.length, 1);
  assert.equal(copied[0].includes("booker@venue.example"), false);
  assert.equal(copied[0].includes("512"), false);
});

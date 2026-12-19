import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const item = (patch) => ({
  source: "campaign", id: "r1", category: "offer", state: "needs_you", priority: 98, nextStep: "Check the offer terms and decide.",
  from: "Example Hall", subject: "Re: Booking", snippet: "We can offer a Friday.", receivedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  href: "/booking-inbox#reply-r1", canPrepareReply: true, ...patch
});
const triage = (patch) => ({
  needsYou: [item(), item({ source: "agent", id: "a1", category: "yes", from: "Example Theater", href: "/booking-agent?tab=replies", canPrepareReply: false })],
  hiddenCount: 0, waiting: [item({ id: "w1", state: "waiting" })], handledCount: 5,
  mailbox: { mode: "mock", syncEnabled: false, lastSyncedAt: null, lastSyncError: null }, ...patch
});

function load(requests, refreshes, respond = async () => ({ approval: { id: "ap1" } })) {
  let component;
  const { ReplyTriagePanel } = loadWebModule("../src/app/(app)/booking-inbox/reply-triage-panel.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "lucide-react": { Inbox: "svg" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(); } },
      "./offer-check-card": { OfferCheckCard: "agent-offer-check" },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(ReplyTriagePanel);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");

test("needs-you replies from both sources show with counts, labels and the mailbox in use", async () => {
  const requests = [];
  const refreshes = [];
  const component = load(requests, refreshes);
  const props = { artistId: "test-band", canManage: true, triage: triage(), loadError: false };
  const tree = component.render(props);
  const all = text(tree);
  assert.match(all, /simulated mailbox \(test data\)/);
  assert.match(all, /2\s+need you/);
  assert.match(all, /1\s+waiting in Approvals/);
  assert.match(all, /5\s+handled/);
  assert.match(all, /Offer/);
  assert.match(all, /Said yes/);
  assert.match(all, /3 days waiting/);
  assert.deepEqual(elements(tree).filter(({ type }) => type === "li").map(({ props }) => props.id),
    ["triage-campaign-r1", "triage-agent-a1"]);
  assert.deepEqual(elements(tree).filter(({ type }) => type === "a").map(({ props: p }) => p.href), ["/booking-inbox#reply-r1", "/booking-agent?tab=replies"]);
  const buttons = elements(tree).filter(({ type }) => type === "button");
  assert.deepEqual(buttons.map((button) => text(button)), ["Prepare an answer for approval", "Start a deal"],
    "only campaign replies get buttons; only offers can start a deal");
  buttons[0].props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init.method, init.json]))),
    [["test-band", "/reply-triage/campaign/r1/prepare-reply", "POST", {}]]);
  assert.equal(refreshes.length, 1);
  const status = elements(component.render(props)).find(({ props: p }) => p?.role === "status");
  assert.match(text(status), /Gmail draft\. Nothing was sent\./);
});

test("an offer can start a deal; it only records the deal and says nothing was sent", async () => {
  const requests = [];
  const refreshes = [];
  const component = load(requests, refreshes, async () => ({ deal: { id: "d1" }, reused: false }));
  const props = { artistId: "test-band", canManage: true, triage: triage({ needsYou: [item(), item({ id: "r2", category: "needs_info" })] }), loadError: false };
  const starts = elements(component.render(props)).filter(({ type, props: p }) => type === "button" && text({ type, props: p }) === "Start a deal");
  assert.equal(starts.length, 1, "questions do not get a deal button");
  starts[0].props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init.method, init.json]))),
    [["test-band", "/deal-flow/start", "POST", { replyId: "r1" }]]);
  assert.equal(refreshes.length, 1);
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "status")), /now a deal under Offers and deals\.\s+Nothing was sent\./);
});

test("viewers cannot prepare; Gmail states are described honestly", () => {
  const component = load([], []);
  assert.equal(elements(component.render({ artistId: "test-band", canManage: false, triage: triage(), loadError: false })).find(({ type }) => type === "button"), undefined);
  const off = text(component.render({ artistId: "test-band", canManage: true, loadError: false, triage: triage({ mailbox: { mode: "real", syncEnabled: false, lastSyncedAt: null, lastSyncError: null } }) }));
  assert.match(off, /reply checks are off/);
  const broken = text(component.render({ artistId: "test-band", canManage: true, loadError: false, triage: triage({ mailbox: { mode: "real", syncEnabled: true, lastSyncedAt: null, lastSyncError: "1 tracked thread(s) failed" } }) }));
  assert.match(broken, /Last check had a problem: 1 tracked thread\(s\) failed/);
});

test("a failed load is not an empty inbox, and a failed prepare says nothing was sent", async () => {
  const component = load([], [], async () => { throw new Error("An answer to this reply is already waiting in Approvals."); });
  const failed = component.render({ artistId: "test-band", canManage: true, triage: null, loadError: true });
  assert.match(text(elements(failed).find(({ props: p }) => p?.role === "alert")), /not an empty inbox/);
  const empty = text(component.render({ artistId: "test-band", canManage: true, loadError: false, triage: triage({ needsYou: [], waiting: [] }) }));
  assert.match(empty, /No replies need you right now/);
  const props = { artistId: "test-band", canManage: true, triage: triage(), loadError: false };
  elements(component.render(props)).find(({ type }) => type === "button").props.onClick();
  await new Promise(setImmediate);
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /already waiting in Approvals/);
});

test("the inbox page loads the queue separately and copy stays neutral", () => {
  const page = readFileSync(new URL("../src/app/(app)/booking-inbox/page.tsx", import.meta.url), "utf8");
  assert.match(page, /serverApiFetch<ReplyTriage>\("\/reply-triage", \{ cache: "no-store", artistId \}\)/);
  assert.match(page, /catch \{\n\s*triageLoadError = true;/);
  assert.match(page, /<ReplyTriagePanel key=\{`triage-\$\{artistId \?\? "unverified"\}`\} artistId=\{artistId\} canManage=\{canManage\} triage=\{triage\} loadError=\{triageLoadError\} \/>/);
  const all = text(load([], []).render({ artistId: "test-band", canManage: true, triage: triage(), loadError: false }));
  assert.deepEqual(bookingCopyLintViolations(all), []);
});

test("a prepared answer says who signs it and what still needs fixing", async () => {
  const component = load([], [], async () => ({ approval: { id: "ap1" }, voice: "not_set", voiceFlags: [{ code: "placeholder", message: "Fill in the placeholder before approving.", excerpt: "[add dates]" }] }));
  const props = { artistId: "test-band", canManage: true, triage: triage(), loadError: false };
  elements(component.render(props)).filter(({ type }) => type === "button")[0].props.onClick();
  await new Promise(setImmediate);
  const status = text(elements(component.render(props)).find(({ props: p }) => p?.role === "status"));
  assert.match(status, /Nothing was sent\.\s+Edit it before approving: Fill in the placeholder before approving\.\s+It is signed by the band\. Pick who signs replies under Reply voice/);
});

test("a reply the read is not sure about is flagged for you, with no prepare or deal button; a sure one shows how it was read", () => {
  const component = load([], []);
  const unsure = item({
    route: "owner", canPrepareReply: false,
    routeReasons: ["Read as a counter or offer at 45% confidence.", "Below the 60% line, so it goes to you to read; no answer is suggested."],
    nextStep: "Not sure enough to suggest a step. Read as a counter or offer at 45% confidence. Read it yourself and decide."
  });
  const sure = item({ id: "r2", category: "needs_info", route: "suggest", routeReasons: ["Read as a question at 92% confidence.", "Sure enough to suggest a next step. You still decide."] });
  const tree = component.render({ artistId: "test-band", canManage: true, triage: triage({ needsYou: [unsure, sure] }), loadError: false });
  const words = text(tree);
  assert.match(words, /Not sure: for you to read/);
  assert.match(words, /Read it yourself and decide\./);
  assert.match(words, /Read as a question at 92% confidence\./);
  const labels = elements(tree).filter(({ type }) => type === "button").map(({ type, props: p }) => text({ type, props: p }));
  assert.equal(labels.filter((label) => label === "Start a deal").length, 0, "no deal button on an unsure offer read");
  assert.equal(labels.filter((label) => label === "Prepare an answer for approval").length, 1, "only the sure reply can be prepared");
  assert.deepEqual(bookingCopyLintViolations(words), []);
});

test("an unclear reply is flagged for you too, with no prepare button", () => {
  const component = load([], []);
  const unclear = item({
    id: "u1", category: "unknown", route: "owner", canPrepareReply: false,
    routeReasons: ["Read as unclear at 90% confidence.", "It is unclear, so it goes to you to read; no answer is suggested."],
    nextStep: "Not sure enough to suggest a step. It is unclear, so it goes to you to read; no answer is suggested. Read it yourself and decide."
  });
  const tree = component.render({ artistId: "test-band", canManage: true, triage: triage({ needsYou: [unclear] }), loadError: false });
  const words = text(tree);
  assert.match(words, /Not sure: for you to read/);
  const labels = elements(tree).filter(({ type }) => type === "button").map(({ type, props: p }) => text({ type, props: p }));
  assert.equal(labels.filter((label) => label === "Prepare an answer for approval").length, 0);
  assert.equal(labels.filter((label) => label === "Start a deal").length, 0);
  assert.deepEqual(bookingCopyLintViolations(words), []);
});


test("the agent money escalation shows the band-scoped Offer check beside its reply", () => {
  const component = load([], []);
  const check = { source: "agent", id: "a1", version: "agent-version" };
  const queue = triage({ needsYou: [
    item({ source: "agent", id: "a1", category: "offer", canPrepareReply: false, offerCheck: check }),
    item({ id: "r1" })
  ] });
  const tree = component.render({ artistId: "test-band", canManage: true, triage: queue, loadError: false });
  const row = elements(tree).find(({ props }) => props?.id === "triage-agent-a1");
  const card = elements(row).find(({ type }) => type === "agent-offer-check");
  assert.ok(card);
  assert.equal(card.props.check, check);
  assert.equal(card.props.artistId, "test-band");
  assert.equal(card.props.canManage, true);
  assert.equal(elements(tree).filter(({ type }) => type === "agent-offer-check").length, 1);
});

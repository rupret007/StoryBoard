import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const item = (patch = {}) => ({
  messageId: "msg-offer-1", threadId: "thread-1", category: "offer", categoryLabel: "Offer", summary: "Offer from Example Hall for Sun, Apr 11: $400.00 guarantee vs door.",
  nextAction: { key: "review_offer", label: "Check the offer, then counter or accept" }, sender: "Riley Fixture", subject: "Offer for Example Hall",
  receivedAt: "2027-02-28T10:00:00.000Z", dates: ["2027-04-11"], feeMinor: 40000, currency: "USD", feeNeedsReview: false, dealType: "guarantee_vs_door",
  venueId: "venue-a", venueName: "Example Hall", opportunityId: "deal-a", doNotContact: false, draft: { status: "none", approvalId: null }, ...patch
});
const view = (patch = {}) => ({
  version: "inbox_reader_v1", status: "ready", source: "gmail", previewReason: null, windowDays: 30, items: [item()],
  skipped: { automated: 1, bulk: 2, not_booking: 0 }, readAt: "2027-03-01T12:00:00.000Z", canConnect: true, canTurnOff: true, error: null, ...patch
});

/** The card with the real API client over a mocked fetch, so requests are checked as they leave the browser. */
function load(fetchCalls, respond = async () => ({ status: 200, body: {} })) {
  let component;
  const fetch = async (url, init) => {
    fetchCalls.push({ url, method: init.method, headers: Object.fromEntries(init.headers.entries()), body: init.body ?? null, credentials: init.credentials });
    const { status, body } = await respond(url, init);
    return { ok: status < 400, status, statusText: String(status), json: async () => body, text: async () => JSON.stringify(body) };
  };
  const api = loadWebModule("../src/lib/api.ts", {
    globals: { fetch, Headers, process: { env: { NEXT_PUBLIC_API_URL: "https://api.example.test" } }, window: {} }
  });
  const refreshes = [];
  const { InboxReaderCard } = loadWebModule("../src/app/(app)/booking-inbox/inbox-reader-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "badge" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": api,
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(InboxReaderCard);
  component.refreshes = refreshes;
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const byType = (tree, type) => elements(tree).filter((node) => node.type === type);
const buttonNamed = (tree, name) => byType(tree, "button").find((node) => text(node).includes(name));

test("not connected: the owner gets one Connect inbox reading link that asks for read access", () => {
  const tree = load([]).render({ artistId: "band-a", isOwner: true, view: view({ status: "not_connected", source: "none", items: [], canTurnOff: false }), loadError: false });
  const links = byType(tree, "a");
  assert.equal(links.length, 1);
  assert.equal(text(links[0]), "Connect inbox reading");
  assert.equal(links[0].props.href, "https://api.example.test/integrations/google/authorize?artistId=band-a&access=inbox_read");
  assert.match(links[0].props.className, /min-h-11/);
  assert.match(text(tree), /never sends, marks mail read or changes labels/);
  assert.match(text(tree), /asks Google only for permission to read mail/);
  assert.match(text(tree), /Nothing is sent/);
  assert.equal(byType(tree, "button").length, 0);
  assert.deepEqual(bookingCopyLintViolations(text(tree)), []);

  const member = load([]).render({ artistId: "band-a", isOwner: false, view: view({ status: "not_connected", source: "none", items: [], canConnect: false, canTurnOff: false }), loadError: false });
  assert.equal(byType(member, "a").length, 0);
  assert.match(text(member), /Ask a band owner to connect inbox reading/);
});

test("connected and empty: says there is no booking mail, never a fake list", () => {
  const tree = load([]).render({ artistId: "band-a", isOwner: true, view: view({ items: [], skipped: { automated: 0, bulk: 0, not_booking: 0 } }), loadError: false });
  assert.match(text(tree), /No booking mail in the last\s*30\s*days/);
  assert.equal(elements(tree).filter(({ props }) => props?.["data-testid"] === "inbox-item").length, 0);
  assert.ok(buttonNamed(tree, "Turn off inbox reading"));
});

test("populated: each email shows its category, one-line summary and next action", () => {
  const tree = load([]).render({ artistId: "band-a", isOwner: true, view: view(), loadError: false });
  const rows = elements(tree).filter(({ props }) => props?.["data-testid"] === "inbox-item");
  assert.equal(rows.length, 1);
  const row = text(rows[0]);
  assert.match(row, /Offer/);
  assert.match(row, /Offer from Example Hall for Sun, Apr 11/);
  assert.match(row, /Next:\s+Check the offer/);
  assert.match(text(tree), /3 other emails were\s*left out/);
  const draft = buttonNamed(rows[0], "Draft reply");
  assert.match(draft.props.className, /min-h-11/);
  assert.deepEqual(bookingCopyLintViolations(text(tree)), []);
});

test("Draft reply posts once, lands in Approvals, and says nothing was sent", async () => {
  const calls = [];
  const component = load(calls, async () => ({ status: 201, body: { mode: "approval", approval: { id: "approval-1", status: "pending" }, preview: { subject: "Re: Offer for Example Hall", body: "Hi Riley,\n\nThanks for the offer.\n\nThanks,\nSam" } } }));
  const props = { artistId: "band-a", isOwner: true, view: view(), loadError: false };
  buttonNamed(component.render(props), "Draft reply").props.onClick();
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.example.test/inbox-reader/messages/msg-offer-1/draft-reply");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers["x-artist-id"], "band-a");
  assert.equal(calls[0].credentials, "include");
  assert.equal(calls[0].body, "{}");
  assert.equal(component.refreshes.length, 1);
  const after = component.render(props);
  assert.match(text(after), /Waiting in Approvals\. Nothing was sent\./);
  assert.equal(buttonNamed(after, "Draft reply"), undefined);
  assert.ok(elements(after).some(({ props: p }) => p?.children === "Hi Riley,\n\nThanks for the offer.\n\nThanks,\nSam"));
});

test("a refused draft shows the API reason; nothing is retried", async () => {
  const calls = [];
  const component = load(calls, async () => ({ status: 409, body: { message: "A reply to this email is already in Approvals. Nothing new was prepared." } }));
  const props = { artistId: "band-a", isOwner: true, view: view(), loadError: false };
  buttonNamed(component.render(props), "Draft reply").props.onClick();
  await new Promise(setImmediate);
  const alert = elements(component.render(props)).find(({ props: p }) => p?.role === "alert");
  assert.match(text(alert), /already in Approvals/);
  assert.equal(calls.length, 1);
});

test("Dev login and the demo band show the Preview badge, made-up mail, and no Gmail controls", async () => {
  for (const previewReason of ["dev_login", "demo_band"]) {
    const calls = [];
    const component = load(calls, async () => ({ status: 201, body: { mode: "preview", approval: null, preview: { subject: "Re: Offer", body: "Hi Riley,\n\nThanks for the offer." } } }));
    const props = { artistId: "band-a", isOwner: true, view: view({ status: "demo", source: "fixtures", previewReason, canConnect: false, canTurnOff: false, items: [item({ messageId: "demo-offer" })] }), loadError: false };
    const tree = component.render(props);
    assert.equal(text(byType(tree, "badge")[0]), "Preview");
    assert.match(text(tree), /made-up emails/);
    assert.equal(byType(tree, "a").length, 0, "no connect link");
    assert.equal(buttonNamed(tree, "Turn off inbox reading"), undefined);
    buttonNamed(tree, "Draft reply").props.onClick();
    await new Promise(setImmediate);
    assert.match(text(component.render(props)), /Preview only\. Nothing was saved or sent\./);
    assert.equal(component.refreshes.length, 0);
  }
});

test("a do-not-contact venue cannot be drafted to; an existing draft links to Approvals", () => {
  const tree = load([]).render({
    artistId: "band-a", isOwner: true, loadError: false,
    view: view({ items: [item({ doNotContact: true }), item({ messageId: "msg-2", draft: { status: "waiting", approvalId: "approval-9" } })] })
  });
  assert.equal(buttonNamed(tree, "Draft reply").props.disabled, true);
  assert.match(text(tree), /marked do not contact/);
  assert.match(text(tree), /A reply is waiting in Approvals\. Nothing was sent\./);
  assert.ok(byType(tree, "a").some((link) => link.props.href === "/approvals"));
});

test("turning inbox reading off asks first, then posts once and explains the reconnect", async () => {
  const calls = [];
  const component = load(calls, async () => ({ status: 200, body: { ok: true, revoked: true, wasOn: true } }));
  const props = { artistId: "band-a", isOwner: true, view: view(), loadError: false };
  buttonNamed(component.render(props), "Turn off inbox reading").props.onClick();
  assert.equal(calls.length, 0);
  const confirm = component.render(props);
  assert.match(text(confirm), /attempts to revoke StoryBoard’s Google access/);
  assert.match(text(confirm), /Other personal or band connections using the same Google account may also need to reconnect/);
  assert.ok(buttonNamed(confirm, "Keep it on"));
  buttonNamed(confirm, "Turn off inbox reading").props.onClick();
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.example.test/inbox-reader/turn-off");
  assert.match(text(component.render(props)), /Inbox reading is off.*Reconnect Gmail/);
});

test("load failures and read failures never look like an empty inbox", () => {
  const failed = load([]).render({ artistId: "band-a", isOwner: true, view: null, loadError: true });
  assert.match(text(failed), /could not be loaded\. A missing list is not an empty inbox/);
  const readFailed = load([]).render({ artistId: "band-a", isOwner: true, view: view({ items: [], error: "read_failed" }), loadError: false });
  assert.match(text(readFailed), /Gmail could not be read just now/);
  assert.doesNotMatch(text(readFailed), /No booking mail/);
  assert.equal(load([]).render({ artistId: "band-a", isOwner: true, view: null, loadError: false }), null);
});

test("the booking inbox page loads the Inbox card with its own load-error flag", () => {
  const page = readFileSync(join(root, "src/app/(app)/booking-inbox/page.tsx"), "utf8");
  assert.match(page, /serverApiFetch<InboxReaderView>\("\/inbox-reader"/);
  assert.match(page, /inboxLoadError = true/);
  assert.match(page, /<InboxReaderCard key=\{`inbox-\$\{artistId \?\? "unverified"\}`\} artistId=\{artistId\} isOwner=\{isOwner\} view=\{inbox\} loadError=\{inboxLoadError\} \/>/);
});

test("an unconfirmed Google revocation remains visible after turning reading off", async () => {
  const component = load([], async () => ({ status: 200, body: { ok: true, revoked: false, wasOn: true } }));
  const props = { artistId: "band-a", isOwner: true, view: view(), loadError: false };
  buttonNamed(component.render(props), "Turn off inbox reading").props.onClick();
  buttonNamed(component.render(props), "Turn off inbox reading").props.onClick();
  await new Promise(setImmediate);
  const tree = component.render(props);
  assert.match(text(tree), /Google revocation could not be confirmed/);
  assert.equal(component.refreshes.length, 0, "keep the revocation notice visible");
  assert.ok(byType(tree, "a").some((link) => link.props.href.endsWith("/integrations/google/authorize?artistId=band-a")));
  assert.match(text(component.render({ ...props, loadError: true })), /Google revocation could not be confirmed/);
});

test("an already-off response does not claim a failed Google revocation", async () => {
  const component = load([], async () => ({ status: 200, body: { ok: true, revoked: false, wasOn: false } }));
  const props = { artistId: "band-a", isOwner: true, view: view(), loadError: false };
  buttonNamed(component.render(props), "Turn off inbox reading").props.onClick();
  buttonNamed(component.render(props), "Turn off inbox reading").props.onClick();
  await new Promise(setImmediate);
  assert.match(text(component.render(props)), /already off/);
  assert.doesNotMatch(text(component.render(props)), /revocation could not be confirmed/);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const list = {
  version: "social_inbox_v1",
  artistId: "band-a",
  voiceKey: "stalemate",
  voiceLabel: "Stalemate",
  voiceNote: "Dry and direct. No hype.",
  category: null,
  autoRulesEnabled: false,
  publishes: false,
  externalWrites: false,
  sends: false,
  truncated: false,
  notice: "Approving a reply stays in BandDuder. Nothing is sent. Standing auto-rules are off.",
  emptyDetail: null,
  items: [
    {
      id: "item-booking",
      artistId: "band-a",
      platform: "instagram",
      platformLabel: "Instagram",
      kind: "dm",
      kindLabel: "DM",
      authorLabel: "Example Hall",
      body: "Can you play our venue on June 12?",
      triage: "booking",
      triageLabel: "Booking",
      priority: 105,
      needsReply: true,
      manualReminder: false,
      receivedAt: "2026-12-17T18:00:00.000Z",
      redacted: false,
      publishes: false,
      externalWrites: false,
      sends: false,
      draft: {
        id: "draft-booking",
        body: "Date, room, and the offer.\nNeeds Jeff: June 12\nThis reply does not name them.",
        status: "drafted",
        statusLabel: "Draft",
        needsJeff: true,
        unknownFacts: ["June 12"],
        willReply: true,
        approvalRequestId: null,
        publishes: false,
        externalWrites: false,
        sends: false
      }
    },
    {
      id: "item-thanks",
      artistId: "band-a",
      platform: "facebook",
      platformLabel: "Facebook",
      kind: "comment",
      kindLabel: "Comment",
      authorLabel: "Fan",
      body: "Loved the set",
      triage: "thanks",
      triageLabel: "Thanks",
      priority: 30,
      needsReply: true,
      manualReminder: false,
      receivedAt: "2026-12-17T17:00:00.000Z",
      redacted: false,
      publishes: false,
      externalWrites: false,
      sends: false,
      draft: {
        id: "draft-thanks",
        body: "Thanks for the note.",
        status: "drafted",
        statusLabel: "Draft",
        needsJeff: false,
        unknownFacts: [],
        willReply: true,
        approvalRequestId: null,
        publishes: false,
        externalWrites: false,
        sends: false
      }
    }
  ]
};

const radList = {
  ...list,
  artistId: "band-b",
  voiceKey: "rad_dad",
  voiceLabel: "Rad Dad",
  voiceNote: "Crowd-first and energetic.",
  items: [{
    ...list.items[1],
    id: "item-rad",
    artistId: "band-b",
    authorLabel: "Singalong fan",
    draft: {
      ...list.items[1].draft,
      id: "draft-rad",
      body: "Thanks for the note."
    }
  }]
};

const paste = { platform: "tiktok", kind: "comment", authorLabel: "Fan", body: "Loved the clip" };

function view(props) {
  const { SocialInboxView } = loadWebModule("../src/app/(app)/manager/social-inbox-card.tsx", {
    imports: {
      "@/lib/api": { scopedApiFetch: () => { throw new Error("the view does not fetch"); } },
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" }
    }
  });
  return SocialInboxView({
    list,
    error: null,
    canManage: true,
    category: "",
    onCategory() {},
    selected: [],
    onToggle() {},
    paste,
    onPaste() {},
    saving: false,
    saveError: null,
    onRecord() {},
    draftingId: null,
    draftError: null,
    possibleEdit: false,
    onDraft() {},
    approving: false,
    approveError: null,
    onApprove() {},
    ...props
  });
}

const text = (tree) => elements(tree).flatMap(({ props: nodeProps }) => [nodeProps?.children].flat().filter((child) => typeof child === "string")).join(" ");

test("Stalemate and Rad Dad digests stay distinct and booking is first", () => {
  const stale = view();
  const rad = view({ list: radList });
  assert.equal(elements(stale).find((node) => node.props?.["data-testid"] === "social-inbox").props["data-voice"], "stalemate");
  assert.equal(elements(rad).find((node) => node.props?.["data-testid"] === "social-inbox").props["data-voice"], "rad_dad");
  const items = elements(stale).filter((node) => node.props?.["data-testid"] === "social-inbox-item");
  assert.deepEqual(items.map((node) => node.props["data-triage"]), ["booking", "thanks"]);
  assert.match(text(stale), /Dry and direct/);
  assert.match(text(stale), /Date, room, and the offer/);
  assert.doesNotMatch(text(stale), /We'll look/);
  assert.match(text(stale), /Needs Jeff/);
  assert.match(text(stale), /June 12/);
  assert.match(text(rad), /Crowd-first and energetic/);
  assert.match(text(rad), /Thanks for the note/);
  assert.doesNotMatch(text(stale), /singalong|Rad Dad|Crowd-first/);
  assert.doesNotMatch(text(rad), /We'll look|Stalemate|Example Hall/);
  assert.match(text(stale), /Nothing is sent/);
  assert.match(text(stale), /Standing auto-rules are off/);
  assert.doesNotMatch(text(stale), /Approve & post|Send reply|access_token/);
  const approve = elements(stale).find((node) => node.props?.["data-testid"] === "approve-social-replies");
  assert.equal(approve.props.disabled, true);
  let toggled = null;
  let approved = 0;
  assert.equal(elements(stale).some((node) => node.props?.["data-testid"] === "select-social-reply-draft-booking"), false);
  assert.equal(elements(stale).some((node) => node.props?.["data-testid"] === "draft-social-reply-item-booking"), true);
  const heldSelected = view({ selected: ["draft-booking"] });
  assert.equal(elements(heldSelected).find((node) => node.props?.["data-testid"] === "approve-social-replies").props.disabled, true);
  assert.doesNotMatch(text(heldSelected), /reply selected|replies selected/);
  const readyBooking = {
    ...list.items[0],
    draft: { ...list.items[0].draft, body: "Date, room, and the offer.", needsJeff: false, unknownFacts: [] }
  };
  const armed = view({
    list: { ...list, items: [readyBooking, list.items[1]] },
    selected: ["draft-booking"],
    onToggle(id) { toggled = id; },
    onApprove() { approved += 1; }
  });
  assert.equal(elements(armed).some((node) => node.props?.["data-testid"] === "select-social-reply-draft-thanks"), false);
  elements(armed).find((node) => node.props?.["data-testid"] === "select-social-reply-draft-booking").props.onChange();
  assert.equal(toggled, "draft-booking");
  const button = elements(armed).find((node) => node.props?.["data-testid"] === "approve-social-replies");
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  assert.equal(approved, 1);
  assert.doesNotMatch(text(button), /post|send/i);
});

test("a redacted DM draft stays off bulk approval", () => {
  const redacted = {
    ...list.items[0],
    redacted: true,
    body: "secret [hidden]",
    draft: { ...list.items[0].draft, body: "Date, room, and the offer.", needsJeff: false, unknownFacts: [] }
  };
  const shown = view({ list: { ...list, items: [redacted, list.items[1]] } });
  assert.equal(elements(shown).some((node) => node.props?.["data-testid"] === "select-social-reply-draft-booking"), false);
  assert.match(text(shown), /Some stored text was hidden/);
  const heldSelected = view({ list: { ...list, items: [redacted, list.items[1]] }, selected: ["draft-booking"] });
  assert.equal(elements(heldSelected).find((node) => node.props?.["data-testid"] === "approve-social-replies").props.disabled, true);
  assert.doesNotMatch(text(heldSelected), /reply selected|replies selected/);
});

test("a TikTok DM draft stays off bulk approval", () => {
  const tiktok = {
    ...list.items[0],
    id: "item-tiktok",
    platform: "tiktok",
    platformLabel: "TikTok",
    authorLabel: "Clip Guest",
    body: "Great show, thanks!",
    triage: "thanks",
    triageLabel: "Thanks",
    manualReminder: true,
    draft: {
      ...list.items[0].draft,
      id: "draft-tiktok",
      body: "Thanks for the note.\nManual reminder. BandDuder does not reply on TikTok.",
      needsJeff: false,
      unknownFacts: []
    }
  };
  const shown = view({ list: { ...list, items: [tiktok, list.items[1]] } });
  assert.equal(elements(shown).some((node) => node.props?.["data-testid"] === "select-social-reply-draft-tiktok"), false);
  assert.match(text(shown), /does not reply on TikTok/);
  const heldSelected = view({ list: { ...list, items: [tiktok, list.items[1]] }, selected: ["draft-tiktok"] });
  assert.equal(elements(heldSelected).find((node) => node.props?.["data-testid"] === "approve-social-replies").props.disabled, true);
  assert.doesNotMatch(text(heldSelected), /reply selected|replies selected/);
});

test("a viewer can read and cannot record, draft, or approve", () => {
  const reader = view({
    canManage: false,
    list: { ...list, items: [], emptyDetail: "No inbox items are recorded for this band." }
  });
  assert.equal(elements(reader).find((node) => node.type === "button"), undefined);
  assert.equal(elements(reader).find((node) => node.props?.["data-testid"] === "approve-social-replies"), undefined);
  assert.equal(elements(reader).find((node) => node.props?.["data-testid"] === "record-social-inbox-form"), undefined);
  assert.match(text(reader), /Comment replies need the owner/);
  assert.match(text(reader), /No inbox items are recorded/);
  const loading = view({ list: null });
  assert.match(text(loading), /Checking the social inbox/);
  const failed = view({ list: null, error: "The social inbox did not load. Reload to try again." });
  assert.equal(text(elements(failed).find((node) => node.props?.role === "alert")), "The social inbox did not load. Reload to try again.");
  let recorded = 0;
  const form = view({ onRecord() { recorded += 1; } });
  elements(form).find((node) => node.props?.["data-testid"] === "record-social-inbox-form").props.onSubmit({ preventDefault() {} });
  assert.equal(recorded, 1);
  assert.doesNotMatch(text(form), /TikTok/);
  assert.match(text(form), /does not call Facebook/);
  assert.match(text(form), /drafts a local reply for review/);
  const card = readFileSync(new URL("../src/app/(app)/manager/social-inbox-card.tsx", import.meta.url), "utf8");
  assert.match(card, /kind: "comment"/);
  assert.match(card, /\["unknown", "Unclear"\]/);
  assert.match(text(form), /Choose Comment for a public comment/);
  assert.match(text(form), /Unclear/);
});

test("recording a changed comment from the same author warns that the earlier comment was kept", () => {
  const tree = view({ possibleEdit: true });
  assert.match(text(tree), /already has an open comment with different wording/);
  assert.match(text(tree), /earlier comment was kept/);
  assert.match(text(tree), /Nothing was sent/);
  const card = readFileSync(new URL("../src/app/(app)/manager/social-inbox-card.tsx", import.meta.url), "utf8");
  assert.match(card, /saved\.possibleEdit === true/);
});

test("recording an inbox item drafts a local reply without sending", () => {
  const card = readFileSync(new URL("../src/app/(app)/manager/social-inbox-card.tsx", import.meta.url), "utf8");
  const recordFn = card.slice(card.indexOf("async function record()"), card.indexOf("async function draft("));
  assert.match(recordFn, /\/manager\/social-inbox"/);
  assert.match(recordFn, /draft-reply/);
  assert.match(recordFn, /!recorded\?\.draft/);
  assert.match(recordFn, /Nothing was sent/);
  assert.match(recordFn, /!value\.items\.some\(\(item\) => item\.id === saved\.recordedId\)/);
  assert.match(recordFn, /await load\(""\)/);
  assert.match(recordFn, /The item was saved\. Reload to see the inbox/);
  const draftFn = card.slice(card.indexOf("async function draft("), card.indexOf("async function approve("));
  assert.match(draftFn, /The reply was drafted\. Reload to see the inbox/);
  const approveStart = card.indexOf("async function approve(");
  const approveFn = card.slice(approveStart, card.indexOf("\n  return (", approveStart));
  assert.match(approveFn, /Those replies were approved\. Reload to see the inbox/);
  assert.match(approveFn, /Those replies were not approved\. Nothing was sent/);
});

test("Social hub renders the inbox and Manager keeps one status link", () => {
  const manager = readFileSync(new URL("../src/app/(app)/duder/page.tsx", import.meta.url), "utf8");
  const hub = readFileSync(new URL("../src/app/(app)/social/social-hub.tsx", import.meta.url), "utf8");
  assert.match(manager, /SocialStatusLinkCard/);
  assert.doesNotMatch(manager, /SocialInboxCard/);
  assert.match(hub, /SocialInboxCard artistId=\{artistId\} canManage=\{canManage\}/);
});
test("the phone offers no approval or redraft for a reviewed reply or uncertain delivery", () => {
  const item = list.items[1];
  for (const status of ["sent", "failed", "pending_approval", "approved", "drafted"]) {
    const draft = { ...item.draft, status, statusLabel: status, approvalRequestId: status === "failed" ? null : "reviewed" };
    const tree = view({ isOwner: true, list: { ...list, items: [{ ...item, draft }] }, selected: [draft.id] });
    const ids = elements(tree).map(node => node.props?.["data-testid"]);
    assert.ok(!ids.includes(`select-social-reply-${draft.id}`), status);
    assert.ok(!ids.includes(`draft-social-reply-${item.id}`), status);
    assert.equal(elements(tree).some(node => node.props?.href === "/social/review/" + draft.id), false, status);
    assert.equal(elements(tree).find(node => node.props?.["data-testid"] === "approve-social-replies").props.disabled, true);
    if (status === "failed") assert.match(text(tree), /Check the original conversation/);
  }
});

test("only an owner can reopen a hand-edited comment and bulk selection stays disabled", () => {
  const item = list.items[1];
  const draft = { ...item.draft, status: "pending_approval", ownerReviewOnly: true };
  for (const isOwner of [false, true]) {
    const nodes = elements(view({ isOwner, list: { ...list, items: [{ ...item, draft }] } }));
    assert.equal(nodes.some(node => node.props?.href === "/social/review/" + draft.id), isOwner);
    assert.equal(nodes.some(node => node.props?.["data-testid"] === "select-social-reply-" + draft.id), false);
  }
});

test("social inbox groups comment replies separately from DMs", () => {
  const card = readFileSync(new URL("../src/app/(app)/manager/social-inbox-card.tsx", import.meta.url), "utf8");
  assert.match(card, /\["Comment replies", list\.items\.filter\(\(item\) => item\.kind === "comment"\)\]/);
  assert.match(card, /\["DMs", list\.items\.filter\(\(item\) => item\.kind === "dm"\)\]/);
});

test("a drafted comment can still be redrafted without offering bulk Select", () => {
  const item = { ...list.items[1], kind: "comment", kindLabel: "Comment" };
  const draft = { ...item.draft, status: "drafted", approvalRequestId: null };
  const nodes = elements(view({ list: { ...list, items: [{ ...item, draft }] } }));
  assert.equal(nodes.some(node => node.props?.["data-testid"] === "draft-social-reply-" + item.id), true);
  assert.equal(nodes.some(node => node.props?.["data-testid"] === "select-social-reply-" + draft.id), false);
});

test("an owner-skipped comment does not offer a redraft the API will refuse", () => {
  const item = { ...list.items[1], kind: "comment", kindLabel: "Comment", needsReply: false };
  const draft = {
    ...item.draft, status: "skipped", statusLabel: "No reply", ownerReviewOnly: true,
    approvalRequestId: null, willReply: false, body: "No reply. Skipped by the band owner."
  };
  const nodes = elements(view({ isOwner: true, list: { ...list, items: [{ ...item, draft }] } }));
  assert.equal(nodes.some(node => node.props?.["data-testid"] === "draft-social-reply-" + item.id), false);
  const optedOut = {
    ...item, id: "item-opt-out",
    draft: { ...draft, id: "draft-opt-out", ownerReviewOnly: undefined, body: "No reply. This person asked for no more replies." }
  };
  const open = elements(view({ list: { ...list, items: [optedOut] } }));
  assert.equal(open.some(node => node.props?.["data-testid"] === "draft-social-reply-" + optedOut.id), true);
});

test("an owner can open one recorded comment from Social inbox without using bulk approval", () => {
  const item = { ...list.items[1], kind: "comment", kindLabel: "Comment" };
  const draft = { ...item.draft, status: "drafted", approvalRequestId: null };
  const owner = elements(view({ isOwner: true, list: { ...list, items: [{ ...item, draft }] } }));
  const member = elements(view({ isOwner: false, list: { ...list, items: [{ ...item, draft }] } }));
  assert.equal(owner.some(node => node.props?.href === "/social/review/" + draft.id), true);
  assert.equal(member.some(node => node.props?.href === "/social/review/" + draft.id), false);
  const booking = elements(view({ isOwner: true }));
  assert.equal(booking.some(node => node.props?.href === "/social/review/draft-thanks"), true);
  assert.equal(booking.some(node => String(node.props?.href ?? "").includes("/social/review/draft-booking")), false);
  const bookingComment = elements(view({
    isOwner: true,
    list: { ...list, items: [{ ...list.items[0], kind: "comment", kindLabel: "Comment" }] }
  }));
  assert.equal(bookingComment.some(node => node.props?.href === "/social/review/draft-booking"), true);
  const reviewPage = readFileSync(new URL("../src/app/(app)/social/review/[draftId]/page.tsx", import.meta.url), "utf8");
  assert.match(reviewPage, /provider account and original post have not been verified/);
  assert.match(reviewPage, /does not identify the provider account or prove delivery/);
});

test("a hidden reply draft stays off owner review", () => {
  const item = {
    ...list.items[1],
    id: "item-hidden-reply",
    draft: {
      ...list.items[1].draft,
      id: "draft-hidden-reply",
      body: "[hidden]"
    }
  };
  const owner = elements(view({ isOwner: true, list: { ...list, items: [item] } }));
  assert.equal(owner.some(node => node.props?.href === "/social/review/draft-hidden-reply"), false);
  assert.equal(owner.some(node => node.props?.["data-testid"] === "draft-social-reply-" + item.id), true);
});

test("an owner can review a complaint comment and bulk approval stays off that path", () => {
  const item = {
    ...list.items[1],
    id: "item-complaint",
    body: "Paid $25 and couldn't hear the vocals. I want my money back.",
    triage: "unknown",
    triageLabel: "Unclear",
    draft: {
      ...list.items[1].draft,
      id: "draft-complaint",
      body: "Thanks for telling us. We do not have a confirmed answer on file.\nNeeds Jeff: $25\nThis reply does not name them.",
      needsJeff: true,
      unknownFacts: ["$25"]
    }
  };
  const owner = elements(view({ isOwner: true, list: { ...list, items: [item] } }));
  const member = elements(view({ isOwner: false, list: { ...list, items: [item] } }));
  assert.equal(owner.some(node => node.props?.href === "/social/review/draft-complaint"), true);
  assert.equal(member.some(node => node.props?.href === "/social/review/draft-complaint"), false);
  const decide = readFileSync(new URL("../src/app/(app)/social/review/[draftId]/reply-decision.tsx", import.meta.url), "utf8");
  assert.match(decide, /Edit the reply to remove missing-fact notes before approving/);
  assert.match(decide, /Edit the reply so it does not claim attendance or watching unless the comment says so/);
});

test("an owner can review a negative comment and bulk approval stays off that path", () => {
  const item = {
    ...list.items[1],
    id: "item-negative",
    body: "This was terrible.",
    triage: "unknown",
    triageLabel: "Unclear",
    draft: {
      ...list.items[1].draft,
      id: "draft-negative",
      body: "Thanks for telling us. We do not have a confirmed answer on file.",
      needsJeff: false,
      unknownFacts: []
    }
  };
  const owner = elements(view({ isOwner: true, list: { ...list, items: [item] } }));
  const member = elements(view({ isOwner: false, list: { ...list, items: [item] } }));
  assert.equal(owner.some(node => node.props?.href === "/social/review/draft-negative"), true);
  assert.equal(member.some(node => node.props?.href === "/social/review/draft-negative"), false);
});

test("an owner can review a financial comment and bulk approval stays off that path", () => {
  const item = {
    ...list.items[1],
    id: "item-financial",
    body: "Thanks, please send payment",
    draft: {
      ...list.items[1].draft,
      id: "draft-financial",
      body: "Thanks for the note.\nNeeds Jeff: payment\nThis reply does not name them.",
      needsJeff: true,
      unknownFacts: ["payment"]
    }
  };
  const owner = elements(view({ isOwner: true, list: { ...list, items: [item] } }));
  const member = elements(view({ isOwner: false, list: { ...list, items: [item] } }));
  assert.equal(owner.some(node => node.props?.href === "/social/review/draft-financial"), true);
  assert.equal(member.some(node => node.props?.href === "/social/review/draft-financial"), false);
});

test("check-required and pending delivery records cannot be reopened or claimed as local approvals", () => {
  for (const status of ["needs_check", "pending_approval", "sent", "failed"]) {
    for (const kind of ["comment", "dm"]) {
      const draft = { ...list.items[1].draft, status, statusLabel: status, approvalRequestId: null };
      const item = { ...list.items[1], kind, draft };
      const tree = view({ isOwner: true, list: { ...list, items: [item] }, selected: [draft.id] });
      const nodes = elements(tree);
      assert.doesNotMatch(text(tree), /Approved in BandDuder|Review reply|Draft reply again/);
      if (status === "needs_check") assert.match(text(tree), /approval record needs checking/);
      assert.equal(nodes.find(node => node.props?.["data-testid"] === "approve-social-replies").props.disabled, true);
      assert.equal(nodes.some(node => node.props?.["data-testid"] === "select-social-reply-" + draft.id), false);
    }
  }
});

function decisionView(reply, response) {
  const review = { artistId: "band-a", operatorId: "owner", itemId: "item", draftId: "draft",
    platform: "Instagram", author: "Casey", comment: "Great show!", reply };
  let component;
  const { ReplyDecision } = loadWebModule("../src/app/(app)/social/review/[draftId]/reply-decision.tsx", {
    imports: {
      react: { useState: value => component.useState(value) },
      "@/lib/api": { scopedApiFetch: () => async () => response }
    }
  });
  component = mountComponent(ReplyDecision);
  return () => component.render({ review });
}

test("the phone confirms an exact replay and refuses a wrong draft, count or delivery receipt", async () => {
  const receipt = { artistId: "band-a", draftId: "draft", createdCount: 0, sends: false, externalWrites: false };
  for (const [change, confirmed] of [
    [{}, true], [{ createdCount: 1 }, true], [{ createdCount: 2 }, false], [{ createdCount: null }, false],
    [{ artistId: "band-b" }, false], [{ draftId: "different" }, false], [{ sends: true }, false], [{ externalWrites: true }, false]
  ]) {
    const render = decisionView("Thanks!", { ...receipt, ...change });
    const approve = elements(render()).find(node => node.type === "button" && text(node) === "Approve this reply");
    approve.props.onClick();
    await new Promise(setImmediate);
    const after = text(render());
    assert.equal(after.includes("Approved in BandDuder. Nothing was posted."), confirmed);
    assert.equal(after.includes("Couldn’t confirm this decision"), !confirmed);
    assert.doesNotMatch(after, /Approve this reply/);
  }
});

test("the phone offers edit and skip but no approval for indented internal notes", () => {
  const tree = decisionView("Check back.\n  Needs Jeff: doors")();
  assert.match(text(tree), /Edit the reply to remove missing-fact notes/);
  assert.match(text(tree), /Edit reply/);
  assert.match(text(tree), /Skip reply/);
  assert.doesNotMatch(text(tree), /Approve this reply/);
});

test("the phone offers edit and skip but no approval for a same-line internal note", () => {
  const tree = decisionView("That is not on file. Needs Jeff: doors")();
  assert.match(text(tree), /Edit the reply to remove missing-fact notes/);
  assert.match(text(tree), /Edit reply/);
  assert.match(text(tree), /Skip reply/);
  assert.doesNotMatch(text(tree), /Approve this reply/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { loadWebModule } from "./component-harness.mjs";

const bandId = "example-band";
const triageReply = (id, source, from, nextStep) => ({
  id, source, from, nextStep, state: "needs_you"
});
const triage = {
  needsYou: [
    triageReply("campaign-1", "campaign", "Example Hall", "Check the offer terms and decide."),
    triageReply("agent-1", "agent", "Example Room", "Check the calendar, then answer the date."),
    triageReply("campaign-2", "campaign", "Example Pavilion", "Read it and decide what it is.")
  ],
  waiting: [{ state: "waiting", from: "Reply with a draft waiting" }],
  hiddenCount: 4
};
const approvals = {
  counts: { pendingDecision: 4 },
  pendingDecision: [
    { id: "pitch-1", title: "First pitch for Example Hall" },
    { id: "answer-1", title: "Draft answer for Example Room" },
    { id: "pitch-2", title: "First pitch for Example Pavilion" }
  ],
  readyToExecute: [{ id: "approved-1", title: "Already approved" }]
};
const holds = {
  today: "2030-04-19",
  timeZone: "America/Chicago",
  holds: [
    { id: "expired-1", title: "Expired hold", state: "expired", expiresOn: "2030-04-18" },
    { id: "hold-1", title: "Example Hall hold", state: "expiring", expiresOn: "2030-04-19" },
    { id: "hold-2", title: "Example Room hold", state: "expiring", expiresOn: "2030-04-21" },
    { id: "hold-3", title: "Example Pavilion hold", state: "expiring", expiresOn: "2030-04-22" },
    { id: "active-1", title: "Later hold", state: "active", expiresOn: "2030-04-25" },
    { id: "undated-1", title: "Hold without a deadline", state: "no_expiry", expiresOn: null }
  ]
};

const fixture = {
  "/reply-triage": triage,
  "/approvals/work-queue": approvals,
  "/booking/holds": holds
};

async function renderInbox({ responses = {}, accessFails = false } = {}) {
  const requests = [];
  const { default: InboxPage } = loadWebModule("../src/app/(app)/booking-inbox/page.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: () => null },
      "@/lib/api-server": {
        serverBandAccess: async () => {
          if (accessFails) throw new Error("Band unavailable");
          return { artistId: bandId, canManage: false, isOwner: false };
        },
        serverApiFetch: async (path, options) => {
          requests.push({ path, options });
          const response = (path in responses ? responses[path] : fixture[path]);
          if (response instanceof Error) throw response;
          return response ?? (path === "/booking-replies/settings" ? {} : []);
        }
      },
      "./morning-booking-inbox": {
        MorningBookingInbox: (props) => loadWebModule("../src/app/(app)/booking-inbox/morning-booking-inbox.tsx", {
          imports: {
            "@storyboard/ui": { SurfaceCard: ({ children }) => children },
            "next/link": { default: ({ prefetch, ...props }) => {
              assert.equal(prefetch, false);
              return createElement("a", props);
            } }
          }
        }).MorningBookingInbox(props)
      },
      "./booking-inbox-client": { BookingInboxClient: () => null },
      "./booking-next-actions-card": { BookingNextActionsCard: () => null },
      "./deal-flow-panel": { DealFlowPanel: () => null },
      "./inbox-reader-card": { InboxReaderCard: () => null },
      "./log-reply-card": { LogReplyCard: () => null },
      "./quiet-venues-card": { QuietVenuesCard: () => null },
      "./reply-triage-panel": { ReplyTriagePanel: () => null },
      "./reply-voice-card": { ReplyVoiceCard: () => null }
    }
  });
  return { markup: renderToStaticMarkup(await InboxPage()), requests };
}

test("the inbox previews replies, pending decisions and expiring holds for the verified band", async () => {
  const { markup, requests } = await renderInbox();
  for (const path of Object.keys(fixture)) {
    assert.equal(requests.filter((request) => request.path === path).length, 1, path);
  }
  assert.ok(requests.every(({ options }) => (
    options.artistId === bandId && options.cache === "no-store" && (options.method ?? "GET") === "GET"
  )));
  assert.match(markup, /Morning booking inbox/);
  assert.match(markup, /Replies needing you[^]*Approvals waiting[^]*Expiring holds/);

  for (const [title, href] of [
    ["Example Hall", "#triage-campaign-campaign-1"],
    ["Example Room", "#triage-agent-agent-1"],
    ["First pitch for Example Hall", "/approvals#approval-pitch-1"],
    ["Draft answer for Example Room", "/approvals#approval-answer-1"],
    ["Example Hall hold", "/booking#hold-hold-1"],
    ["Example Room hold", "/booking#hold-hold-2"]
  ]) {
    const row = (markup.match(/<li\b[^>]*>[^]*?<\/li>/g) ?? [])
      .find((candidate) => candidate.includes(`href="${href}"`));
    assert.ok(row?.includes(title), href);
    assert.equal((row.match(/<a\b/g) ?? []).length, 1);
  }
  assert.match(markup, /Check the offer terms and decide\./);
  assert.match(markup, /Review approval/);
  assert.match(markup, /Ends today/);
  assert.match(markup, /<time dateTime="2030-04-21">2030-04-21<\/time>/i);
  assert.match(markup, /href="#needs-you"[^>]*>5 more replies/);
  assert.match(markup, /href="\/approvals#pending-decisions"[^>]*>2 more approvals/);
  assert.match(markup, /href="\/booking#holds"[^>]*>1 more hold/);
  const morning = markup.slice(0, markup.indexOf('data-testid="booking-inbox-reader"'));
  assert.doesNotMatch(morning, /<button|<form|Already approved|Reply with a draft waiting|Pavilion|Later hold|Expired hold|Hold without a deadline/);
  assert.match(markup, /aria-expanded="false"[^>]*>Inbox reader/);
  assert.match(markup, /aria-expanded="false"[^>]*>Reply voice/);
  assert.match(markup, /aria-expanded="false"[^>]*>Quiet venues/);
  assert.deepEqual(bookingCopyLintViolations(markup), []);
});

test("an unavailable source has its own alert and the other morning rows still load", async () => {
  const { markup } = await renderInbox({
    responses: {
      "/booking/holds": new Error("Holds are unavailable"),
      "/booking-replies/settings": new Error("Settings are unavailable"),
      "/approvals/work-queue": { counts: { pendingDecision: 0 }, pendingDecision: [] }
    }
  });
  assert.match(markup, /role="alert"[^>]*>Expiring holds could not be loaded/);
  assert.match(markup, /No approvals waiting\./);
  assert.match(markup, /Check the offer terms and decide\./);
  assert.doesNotMatch(markup, /No expiring holds\./);
});

test("subjects distinguish replies from the same venue", async () => {
  const { markup } = await renderInbox({
    responses: {
      "/reply-triage": {
        needsYou: ["Friday offer", "Saturday offer"].map((subject, index) => ({
          ...triageReply(`offer-${index}`, "campaign", "Example Hall", "Check the offer terms and decide."),
          subject
        })),
        hiddenCount: 0
      }
    }
  });
  const replyLinks = markup.match(/<a href="#triage-campaign-offer-[^"]+"[^]*?<\/a>/g) ?? [];
  assert.equal(replyLinks.length, 2);
  assert.match(replyLinks[0], /offer-0"[^]*Example Hall[^]*Friday offer/);
  assert.match(replyLinks[1], /offer-1"[^]*Example Hall[^]*Saturday offer/);
});

test("verified empty queues have empty states, and missing band access performs no queue reads", async () => {
  const { markup } = await renderInbox({
    responses: {
      "/reply-triage": { needsYou: [], hiddenCount: 0 },
      "/approvals/work-queue": { counts: { pendingDecision: 0 }, pendingDecision: [] },
      "/booking/holds": { today: holds.today, holds: [holds.holds.at(-1)] }
    }
  });
  assert.match(markup, /No replies need you\./);
  assert.match(markup, /No approvals waiting\./);
  assert.match(markup, /No expiring holds\./);
  assert.doesNotMatch(markup, /role="alert"/);

  const unverified = await renderInbox({ accessFails: true });
  assert.equal(unverified.requests.length, 0);
  assert.match(unverified.markup, /role="alert"/);
  assert.doesNotMatch(unverified.markup, /Morning booking inbox/);
});

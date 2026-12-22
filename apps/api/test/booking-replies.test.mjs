import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { google } from "googleapis";
import gmailMod from "../dist/integrations/adapters/gmail/real-gmail.adapter.js";

const dir = dirname(fileURLToPath(import.meta.url));
const repliesImport = await import(
  pathToFileURL(join(dir, "..", "dist", "booking", "booking-replies.service.js")).href
);
const constantsImport = await import(
  pathToFileURL(join(dir, "..", "dist", "integrations", "google-oauth.constants.js")).href
);
const repliesMod = repliesImport.default ?? repliesImport;
const constants = constantsImport.default ?? constantsImport;

function serviceFixture({
  scopeReady = true,
  threadMessages = [],
  getTrackedThread = async () => threadMessages,
  existingOpportunity = null,
  createApproval,
  profile = null,
  settings = null,
  openAiEnabled = false,
  campaign = null,
  heldDates = [],
  knownContact = null,
  recipientOpportunityId = "opp-a",
  recipientOpportunityArtistId = "artist-a",
  prospectOpportunityId = null,
  prospectOpportunityArtistId = "artist-a",
  contactEmail = "buyer@example.test",
  sentTo = "buyer@example.test",
  deliveries = null
} = {}) {
  const state = {
    replies: [],
    recipientStatus: "sent",
    audits: [],
    completedTasks: [],
    settings,
    opportunities: existingOpportunity
      ? [existingOpportunity]
      : [{ id: "opp-a", artistId: "artist-a", stage: "scoped" }],
    approvals: [],
    optOuts: [],
    capturedOffers: []
  };

  const client = {
    artistBookingReplySettings: {
      findUnique: async () => state.settings,
      upsert: async ({ create, update }) => {
        state.settings = {
          id: "settings-a",
          ...(state.settings ?? create),
          ...update
        };
        return state.settings;
      }
    },
    integrationConnection: {
      findUnique: async () => ({
        status: "active",
        scopes: scopeReady ? [constants.GMAIL_READONLY_SCOPE] : []
      })
    },
    bookingCampaignDelivery: {
      findMany: async (args = {}) => {
        const rows = deliveries ?? [defaultDelivery()];
        const where = args.where ?? {};
        return rows.filter((row) => {
          if (typeof where.artistId === "string" && row.artistId !== where.artistId) return false;
          if (typeof where.providerThreadId === "string" && row.providerThreadId !== where.providerThreadId) return false;
          if (where.providerThreadId?.not === null && !row.providerThreadId) return false;
          return true;
        });
      }
    },
    bookingReply: {
      findMany: async ({ where }) => state.replies.filter((row) => row.artistId === where.artistId && row.opportunityId === where.opportunityId),
      findUnique: async ({ where }) =>
        state.replies.find(
          (row) =>
            row.providerMessageId ===
            where.artistId_providerMessageId.providerMessageId
        ) ?? null,
      findFirst: async ({ where }) => {
        if (where?.intent?.in) {
          return state.replies.find(row => row.artistId === where.artistId && row.opportunityId === where.opportunityId &&
            row.id !== where.id.not && row.receivedAt >= where.receivedAt.gte && where.intent.in.includes(row.intent)) ?? null;
        }
        if (where?.receivedAt) {
          return state.replies.find((row) => row.artistId === where.artistId &&
            row.id !== where.id.not && row.receivedAt >= where.receivedAt.gte &&
            where.OR.some((source) => Object.entries(source).every(([key, value]) => row[key] === value))) ?? null;
        }
        if (where?.id) {
          return (
            state.replies.find(
              (row) => row.id === where.id && row.artistId === where.artistId
            ) ?? null
          );
        }
        if (where?.artistId_providerMessageId) {
          return (
            state.replies.find(
              (row) =>
                row.artistId === where.artistId_providerMessageId.artistId &&
                row.providerMessageId ===
                  where.artistId_providerMessageId.providerMessageId
            ) ?? null
          );
        }
        return null;
      },
      create: async ({ data }) => {
        const row = { id: `reply-${state.replies.length + 1}`, ...data };
        state.replies.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const reply = state.replies.find((row) => row.id === where.id);
        if (!reply) throw new Error("not found");
        Object.assign(reply, data);
        return reply;
      },
      updateMany: async ({ where, data }) => {
        const reply = state.replies.find(
          (row) => row.id === where.id && row.artistId === where.artistId
        );
        if (!reply) return { count: 0 };
        if (Object.hasOwn(where, "termsAppliedAt") && where.termsAppliedAt === null && reply.termsAppliedAt) {
          return { count: 0 };
        }
        Object.assign(reply, data);
        return { count: 1 };
      }
    },
    bookingCampaignRecipient: {
      updateMany: async ({ where, data }) => {
        if (where.status?.in && !where.status.in.includes(state.recipientStatus)) return { count: 0 };
        if (typeof where.status === "string" && where.status !== state.recipientStatus) return { count: 0 };
        state.recipientStatus = data.status;
        return { count: 1 };
      },
      findMany: async () => []
    },
    artistMembership: { findMany: async () => [], findFirst: async () => null },
    artistBookingProfile: { findUnique: async () => profile },
    bandReplyVoice: { findUnique: async () => null },
    bandVoicePreferences: { findUnique: async () => null },
    bandMemoryRule: { findMany: async () => [] },
    bandBookingRules: { findUnique: async () => null },
    bookingCampaign: { findFirst: async () => campaign },
    memberUnavailability: { findMany: async () => [] },
    memberUnavailabilityRule: { findMany: async () => [] },
    managerSettings: { findUnique: async () => ({ timezone: "America/Chicago" }) },
    contact: { findFirst: async () => knownContact },
    bookingProspect: { findFirst: async () => ({ id: "prospect-a", name: "A Buyer", venueId: "venue-a" }) },
    bookingOptOut: {
      findMany: async () => state.optOuts.map(({ kind, value }) => ({ kind, value })),
      upsert: async ({ where, create }) => {
        const key = where.artistId_kind_value;
        const found = state.optOuts.find((row) => row.artistId === key.artistId && row.kind === key.kind && row.value === key.value);
        if (found) return found;
        const row = { id: `optout-${state.optOuts.length + 1}`, ...create };
        state.optOuts.push(row);
        return row;
      }
    },
    artist: { findUnique: async () => ({ name: "Example Band" }) },
    workflowNotification: { createMany: async () => ({ count: 0 }) },
    bookingOpportunity: {
      findMany: async () => heldDates.map((date) => ({ targetDate: new Date(`${date}T00:00:00Z`) })),
      findFirst: async ({ where }) =>
        state.opportunities.find(
          (row) => row.id === where.id && row.artistId === where.artistId
        ) ?? null,
      updateMany: async ({ where, data }) => {
        const row = state.opportunities.find(
          (item) => item.id === where.id && item.artistId === where.artistId
        );
        if (!row) return { count: 0 };
        if (where.stage?.not && row.stage === where.stage.not) return { count: 0 };
        if (typeof where.stage === "string" && row.stage !== where.stage) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }
    },
    task: {
      updateMany: async ({ where }) => { state.completedTasks.push(where); return { count: 1 }; }
    },
    bandEvent: {
      findMany: async () => [],
      findUnique: async () => null
    },
    auditEvent: {
      findFirst: async ({ where }) => state.audits.findLast((row) =>
        Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
      create: async ({ data }) => {
        state.audits.push(data);
      }
    },
    artistPlan: { findUnique: async () => null },
    $queryRaw: async (query, opportunityId, artistId) => {
      if (query.join("").includes("ArtistAiUsageDaily")) return [{ id: "usage-1", calls: 1 }];
      assert.match(query.join(""), /FOR NO KEY UPDATE/);
      return state.opportunities.filter((row) => row.id === opportunityId && row.artistId === artistId);
    },
    $transaction: async (fn) => typeof fn === "function" ? fn(client) : Promise.all(fn)
  };

  function defaultDelivery() {
    return {
      id: "delivery-a",
      artistId: "artist-a",
      recipientId: "recipient-a",
      status: "sent",
      sentAt: new Date("2026-12-01T12:00:00Z"),
      providerMessageId: "sent-a",
      providerThreadId: "thread-a",
      approval: {
        artistId: "artist-a",
        actionType: "outbound_email_send_batch",
        status: "executed",
        payload: {
          drafts: [{ message: { to: sentTo, subject: "Inquiry", body: "Hi" } }],
          campaign: {
            campaignId: "campaign-a",
            deliveryMode: "send_on_execution",
            recipients: [{ recipientId: "recipient-a", followUpDueAt: "2027-01-10T12:00:00Z" }]
          }
        }
      },
      recipient: {
        id: "recipient-a",
        campaignId: "campaign-a",
        campaign: { id: "campaign-a", artistId: "artist-a" },
        prospectId: "prospect-a",
        opportunityId: recipientOpportunityId,
        opportunity: recipientOpportunityId ? { id: recipientOpportunityId, artistId: recipientOpportunityArtistId } : null,
        contact: { email: contactEmail },
        prospect: { id: "prospect-a", name: "A Buyer", opportunityId: prospectOpportunityId, opportunity: prospectOpportunityId ? { id: prospectOpportunityId, artistId: prospectOpportunityArtistId } : null }
      }
    };
  }

  const approvalStore = {
    create: async (_artistId, spec) => {
      if (spec.sourceKey) {
        const existing = state.approvals.find(
          (row) =>
            row.artistId === _artistId &&
            row.sourceKey === spec.sourceKey &&
            row.actionType === spec.actionType
        );
        if (existing) return existing;
      }
      const row = {
        id: `approval-${state.approvals.length + 1}`,
        artistId: _artistId,
        status: spec.status ?? "pending",
        actorOperatorId: spec.actorOperatorId ?? null,
        ...spec
      };
      state.approvals.push(row);
      return row;
    }
  };

  const service = new repliesMod.BookingRepliesService(
    { client },
    { get: (key) => (key === "GMAIL_REPLY_SYNC_ENABLED" ? true : key === "OPENAI_ENABLED" ? openAiEnabled : undefined) },
    {
      resolveForArtist: async () => ({
        gmail: {
          mode: "real",
          getTrackedThread
        }
      }),
      artistHasGoogleConnection: async () => true
    },
    { log: async () => undefined },
    createApproval ? { create: createApproval } : approvalStore,
    undefined,
    { captureTrackedOffer: async (tx, artistId, reply, read) => {
      assert.equal(tx, client);
      state.capturedOffers.push({ artistId, reply, read });
    } }
  );

  return { service, state, client };
}

test("reply settings require a connected Google account with Gmail read access", async () => {
  const { service } = serviceFixture({ scopeReady: false });
  await assert.rejects(
    () => service.updateSettings("artist-a", { syncEnabled: true }, "owner", "operator-a"),
    /Reconnect Google/
  );
});

test("tracked-thread sync stores only external replies and is idempotent", async () => {
  const messages = [
    {
      messageId: "sent-a",
      threadId: "thread-a",
      fromEmail: "band@example.test",
      receivedAt: new Date().toISOString(),
      isFromUser: true
    },
    {
      messageId: "reply-a",
      threadId: "thread-a",
      fromEmail: "buyer@example.test",
      subject: "Re: show",
      snippet: "What is your fee?",
      bodyText: "What is your fee?",
      receivedAt: new Date().toISOString(),
      isFromUser: false
    }
  ];
  const { service, state } = serviceFixture({ threadMessages: messages });
  assert.deepEqual(await service.sync("artist-a", "owner", "operator-a"), {
    checkedThreads: 1,
    created: 1,
    failed: 0
  });
  assert.equal(state.replies[0].snippet, "What is your fee?");
  assert.equal(state.replies[0].bodyText, undefined);
  assert.equal(state.recipientStatus, "replied");
  assert.equal(state.audits[0].action, "booking_reply.detected");
  assert.equal((await service.sync("artist-a")).created, 0);
});

test("tracked-thread sync skips Gmail messages sent or drafted from the band's alias", async (t) => {
  const message = (id, from, labelIds) => ({
    id, threadId: "thread-a", labelIds, snippet: "June 12 is open.",
    payload: { headers: [{ name: "From", value: from }] }
  });
  t.mock.method(google, "gmail", () => ({ users: {
    getProfile: async () => ({ data: { emailAddress: "band@example.test" } }),
    threads: { get: async () => ({ data: { messages: [
      message("alias-sent", "Band Booking <booking@example.test>", ["SENT"]),
      message("alias-draft", "Band Booking <booking@example.test>", ["DRAFT"]),
      message("primary", "band@example.test", []),
      message("venue", "buyer@example.test", ["INBOX"])
    ] } }) }
  } }));
  const adapter = new gmailMod.RealGmailAdapter("example-client", "example-secret", "example-refresh");
  const { service, state } = serviceFixture({ getTrackedThread: adapter.getTrackedThread.bind(adapter) });

  await service.sync("artist-a");
  assert.deepEqual(state.replies.map(({ providerMessageId }) => providerMessageId), ["venue"]);
});

test("tracked-thread sync falls back to the prospect's opportunity when the recipient was queued without one", async () => {
  // Legacy first-pitch recipients were queued before opportunityId was wired in,
  // so delivery.recipient.opportunityId is null even when the prospect is linked
  // to an opportunity. The reply must still own that opportunity so Jeff can
  // one-tap a hold / apply terms without being told to "link an opportunity".
  const messages = [
    {
      messageId: "reply-legacy",
      threadId: "thread-a",
      fromEmail: "buyer@example.test",
      subject: "Re: show",
      snippet: "How about June 8? We have that night open.",
      bodyText: "How about June 8? We have that night open.",
      receivedAt: new Date().toISOString(),
      isFromUser: false
    }
  ];
  const { service, state } = serviceFixture({
    threadMessages: messages,
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    recipientOpportunityId: null,
    prospectOpportunityId: "opp-a"
  });
  const result = await service.sync("artist-a", "owner", "operator-a");
  assert.equal(result.created, 1);
  assert.equal(state.replies[0].opportunityId, "opp-a");
  // The stage signal must use the resolved opportunity, so the reply moves the
  // opportunity forward instead of being dropped for a null id.
  const stage = state.audits.find((row) => row.action === "booking.stage_changed");
  assert.ok(stage, "stage signal fired");
  assert.equal(stage.aggregateId, "opp-a");
});

test("tracked-thread sync never links a prospect's opportunity that belongs to another band", async () => {
  // The prospect points at artist-b's booking. The reply is artist-a's, so it
  // must stay unlinked: no hold, terms or confirmation can ever run against
  // another band's booking, and its stage must not move.
  const messages = [
    {
      messageId: "reply-crossband",
      threadId: "thread-a",
      fromEmail: "buyer@example.test",
      subject: "Re: show",
      snippet: "How about June 8? We have that night open.",
      bodyText: "How about June 8? We have that night open.",
      receivedAt: new Date().toISOString(),
      isFromUser: false
    }
  ];
  const { service, state } = serviceFixture({
    threadMessages: messages,
    existingOpportunity: { id: "opp-b", artistId: "artist-b", stage: "outreach" },
    recipientOpportunityId: null,
    prospectOpportunityId: "opp-b",
    prospectOpportunityArtistId: "artist-b"
  });
  const result = await service.sync("artist-a", "owner", "operator-a");
  assert.equal(result.created, 1);
  assert.equal(state.replies[0].artistId, "artist-a");
  assert.equal(state.replies[0].opportunityId, null, "another band's booking is never linked");
  assert.equal(state.audits.find((row) => row.action === "booking.stage_changed"), undefined, "no stage signal reaches the other band's booking");
  assert.equal(state.opportunities[0].stage, "outreach", "the other band's booking stays where it was");
});

test("tracked-thread sync never links a recipient's opportunity that belongs to another band", async () => {
  // The campaign recipient itself points at artist-b's booking. Same rule as the
  // prospect fallback: artist-a's reply must stay unlinked so a hold, terms or
  // confirmation cannot run against the other band, and its stage must not move.
  const messages = [
    {
      messageId: "reply-recipient-crossband",
      threadId: "thread-a",
      fromEmail: "buyer@example.test",
      subject: "Re: show",
      snippet: "How about June 8? We have that night open.",
      bodyText: "How about June 8? We have that night open.",
      receivedAt: new Date().toISOString(),
      isFromUser: false
    }
  ];
  const { service, state } = serviceFixture({
    threadMessages: messages,
    existingOpportunity: { id: "opp-b", artistId: "artist-b", stage: "outreach" },
    recipientOpportunityId: "opp-b",
    recipientOpportunityArtistId: "artist-b",
    prospectOpportunityId: null
  });
  const result = await service.sync("artist-a", "owner", "operator-a");
  assert.equal(result.created, 1);
  assert.equal(state.replies[0].artistId, "artist-a");
  assert.equal(state.replies[0].opportunityId, null, "another band's booking is never linked");
  assert.equal(state.audits.find((row) => row.action === "booking.stage_changed"), undefined, "no stage signal reaches the other band's booking");
  assert.equal(state.opportunities[0].stage, "outreach", "the other band's booking stays where it was");
});

test("tracked-thread sync leaves the reply's opportunity null when neither the recipient nor the prospect is linked", async () => {
  const messages = [
    {
      messageId: "reply-nolink",
      threadId: "thread-a",
      fromEmail: "buyer@example.test",
      snippet: "Thanks.",
      bodyText: "Thanks.",
      receivedAt: new Date().toISOString(),
      isFromUser: false
    }
  ];
  const { service, state } = serviceFixture({
    threadMessages: messages,
    recipientOpportunityId: null,
    prospectOpportunityId: null
  });
  const result = await service.sync("artist-a", "owner", "operator-a");
  assert.equal(result.created, 1);
  assert.equal(state.replies[0].opportunityId, null);
});

test("tracked-thread sync isolates provider failures", async () => {
  const fixture = serviceFixture();
  fixture.service.registry = {
    resolveForArtist: async () => ({
      gmail: {
        mode: "real",
        getTrackedThread: async () => {
          throw new Error("provider down");
        }
      }
    }),
    artistHasGoogleConnection: async () => true
  };
  const result = await fixture.service.sync("artist-a");
  assert.equal(result.created, 0);
  assert.equal(result.failed, 1);
});

test("tracked-thread sync never reads a deployment-wide Gmail mailbox", async () => {
  // resolveForArtist falls back to GOOGLE_OAUTH_REFRESH_TOKEN when this band's
  // secrets do not decrypt. That mailbox is shared; a reply must never be stored
  // from it. Fail closed with a reconnect message instead.
  const messages = [
    {
      messageId: "reply-env",
      threadId: "thread-a",
      fromEmail: "other-band@example.test",
      subject: "Re: show",
      snippet: "We can do Friday.",
      bodyText: "We can do Friday.",
      receivedAt: new Date().toISOString(),
      isFromUser: false
    }
  ];
  const { service, state } = serviceFixture({ threadMessages: messages });
  service.registry = {
    resolveForArtist: async () => ({
      gmail: {
        mode: "real",
        getTrackedThread: async () => messages
      }
    }),
    artistHasGoogleConnection: async () => false
  };
  await assert.rejects(
    () => service.sync("artist-a", "owner", "operator-a"),
    (error) => error?.getStatus?.() === 503 && /Gmail reply synchronization/.test(error.message)
  );
  assert.equal(state.replies.length, 0, "another mailbox's reply is never stored");
});

test("apply terms refuses closed opportunities and is idempotent after the first write", async () => {
  const closed = serviceFixture({
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "closed" }
  });
  closed.state.replies.push({
    id: "reply-a",
    artistId: "artist-a",
    recipientId: "recipient-a",
    opportunityId: "opp-a",
    analyzedAt: new Date().toISOString(),
    intent: "offer", receivedAt: new Date(),
    termsAppliedAt: null,
    proposedFeeMinor: 100000,
    proposedCurrency: "USD",
    proposedDate: "2026-09-18T00:00:00.000Z",
    materialConditions: "Deposit due 14 days out",
    recipient: {
      prospect: { id: "prospect-a", name: "A Buyer" },
      campaign: { id: "campaign-a", name: "Show campaign" },
      contact: { id: "contact-a", fullName: "A Buyer", email: "buyer@example.test" }
    }
  });
  await assert.rejects(
    () => closed.service.applyTerms("artist-a", "reply-a", "owner@test.invalid", "operator-a"),
    /closed opportunity/i
  );

  const open = serviceFixture({
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "offer", targetDate: null }
  });
  open.state.replies.push({
    id: "reply-a",
    artistId: "artist-a",
    recipientId: "recipient-a",
    opportunityId: "opp-a",
    analyzedAt: new Date().toISOString(),
    intent: "offer", receivedAt: new Date(),
    termsAppliedAt: null,
    proposedFeeMinor: 100000,
    proposedCurrency: "USD",
    proposedDate: "2026-09-18T00:00:00.000Z",
    materialConditions: "Deposit due 14 days out",
    recipient: {
      prospect: { id: "prospect-a", name: "A Buyer" },
      campaign: { id: "campaign-a", name: "Show campaign" },
      contact: { id: "contact-a", fullName: "A Buyer", email: "buyer@example.test" }
    }
  });
  const first = await open.service.applyTerms("artist-a", "reply-a", "owner@test.invalid", "operator-a");
  assert.ok(first.termsAppliedAt);
  assert.equal(open.state.opportunities[0].proposedFeeMinor, 100000);
  const second = await open.service.applyTerms("artist-a", "reply-a", "owner@test.invalid", "operator-a");
  assert.equal(second.termsAppliedAt, first.termsAppliedAt);
  assert.equal(open.state.opportunities[0].proposedFeeMinor, 100000);
});

test("apply terms keeps recorded fee and conditions when analysis fields are null", async () => {
  const fixture = serviceFixture({
    existingOpportunity: {
      id: "opp-a",
      artistId: "artist-a",
      stage: "offer",
      targetDate: "2026-10-01T00:00:00.000Z",
      proposedFeeMinor: 75000,
      proposedCurrency: "USD",
      negotiationConditions: "Deposit due 14 days out"
    }
  });
  fixture.state.replies.push({
    id: "reply-a",
    artistId: "artist-a",
    recipientId: "recipient-a",
    opportunityId: "opp-a",
    analyzedAt: new Date().toISOString(),
    intent: "offer", receivedAt: new Date(),
    termsAppliedAt: null,
    proposedFeeMinor: null,
    proposedCurrency: null,
    proposedDate: null,
    materialConditions: null,
    recipient: {
      prospect: { id: "prospect-a", name: "A Buyer" },
      campaign: { id: "campaign-a", name: "Show campaign" },
      contact: { id: "contact-a", fullName: "A Buyer", email: "buyer@example.test" }
    }
  });
  const applied = await fixture.service.applyTerms("artist-a", "reply-a", "owner@test.invalid", "operator-a");
  assert.ok(applied.termsAppliedAt);
  assert.equal(fixture.state.opportunities[0].proposedFeeMinor, 75000);
  assert.equal(fixture.state.opportunities[0].proposedCurrency, "USD");
  assert.equal(fixture.state.opportunities[0].negotiationConditions, "Deposit due 14 days out");
  assert.equal(fixture.state.opportunities[0].targetDate, "2026-10-01T00:00:00.000Z");
});

test("applying reply terms keeps the held night or asks the operator to move the hold", async () => {
  const heldDate = new Date("2027-01-22T12:00:00.000Z");
  const holdExpiresOn = new Date("2027-01-08T00:00:00.000Z");
  const fixture = serviceFixture({
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "hold", targetDate: heldDate, holdExpiresOn }
  });
  const offeredFirst = new Date("2027-01-15T12:00:00.000Z");
  const reply = {
    id: "reply-a", artistId: "artist-a", recipientId: "recipient-a", opportunityId: "opp-a",
    intent: "offer", receivedAt: new Date(), analyzedAt: new Date(), termsAppliedAt: null,
    proposedDate: offeredFirst, proposedDates: ["2027-01-15", "2027-01-22"],
    proposedFeeMinor: 50000, proposedCurrency: "USD"
  };
  fixture.state.replies.push(reply);
  const apply = (id) => fixture.service.applyTerms("artist-a", id, "owner@example.test", "operator-a");

  const result = await apply(reply.id);
  assert.ok(result.termsAppliedAt);
  const [opportunity] = fixture.state.opportunities;
  assert.equal(opportunity.targetDate, heldDate);
  assert.equal(opportunity.holdExpiresOn, holdExpiresOn);
  assert.equal(opportunity.proposedFeeMinor, 50000);

  const differentNight = { ...reply, id: "reply-b", termsAppliedAt: null, proposedDates: ["2027-01-15"], proposedFeeMinor: 80000 };
  fixture.state.replies.push(differentNight);
  await assert.rejects(apply(differentNight.id), /move or release the hold/i);
  assert.equal(differentNight.termsAppliedAt, null);
  assert.equal(opportunity.targetDate, heldDate);
  assert.equal(opportunity.proposedFeeMinor, 50000);
});

test("prepare confirmation requires reply linked to an opportunity", async () => {
  const fixture = serviceFixture({ existingOpportunity: null });
  fixture.service.approvals = {
    create: async () => {
      throw new Error("should not be called");
    }
  };
  const { service, state } = fixture;
  state.opportunities = [];
  const reply = {
    id: "reply-a",
    artistId: "artist-a",
    recipientId: "recipient-a",
    opportunityId: null,
    providerThreadId: "thread-a",
    fromEmail: "buyer@example.test",
    recipient: {
      prospect: { id: "prospect-a", name: "A Buyer" },
      campaign: { id: "campaign-a", name: "Show campaign" },
      contact: { id: "contact-a", fullName: "A Buyer", email: "buyer@example.test" }
    }
  };
  state.replies.push(reply);
  await assert.rejects(
    () => service.prepareConfirmation("artist-a", "reply-a", "owner@test.invalid", "operator-a"),
    /Link an opportunity/i
  );
});

test("prepare confirmation requires applied terms", async () => {
  const fixture = serviceFixture();
  fixture.service.approvals = {
    create: async () => {
      throw new Error("should not be called");
    }
  };
  const { service, state } = fixture;
  state.replies.push({
    id: "reply-a",
    artistId: "artist-a",
    recipientId: "recipient-a",
    opportunityId: "opp-a",
    providerThreadId: "thread-a",
    fromEmail: "buyer@example.test",
    intent: "offer", receivedAt: new Date(),
    termsAppliedAt: null,
    recipient: {
      prospect: { id: "prospect-a", name: "A Buyer" },
      campaign: { id: "campaign-a", name: "Show campaign" },
      opportunity: { id: "opp-a", name: "Venue Show", artistId: "artist-a" },
      contact: { id: "contact-a", fullName: "A Buyer", email: "buyer@example.test" }
    }
  });
  await assert.rejects(
    () => service.prepareConfirmation("artist-a", "reply-a", "owner@test.invalid", "operator-a"),
    /Apply terms/i
  );
});

test("prepare confirmation rejects closed opportunities", async () => {
  const fixture = serviceFixture({
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "closed" }
  });
  fixture.service.approvals = {
    create: async () => {
      throw new Error("should not be called");
    }
  };
  const { service, state } = fixture;
  state.replies.push({
    id: "reply-a",
    artistId: "artist-a",
    recipientId: "recipient-a",
    opportunityId: "opp-a",
    providerThreadId: "thread-a",
    fromEmail: "buyer@example.test",
    intent: "offer", receivedAt: new Date(),
    termsAppliedAt: new Date().toISOString(),
    recipient: {
      prospect: { id: "prospect-a", name: "A Buyer" },
      campaign: { id: "campaign-a", name: "Show campaign" },
      opportunity: { id: "opp-a", name: "Venue Show", artistId: "artist-a", stage: "closed" },
      contact: { id: "contact-a", fullName: "A Buyer", email: "buyer@example.test" }
    }
  });
  await assert.rejects(
    () => service.prepareConfirmation("artist-a", "reply-a", "owner@test.invalid", "operator-a"),
    /closed opportunity/i
  );
});

test("prepare confirmation creates idempotent approval payload", async () => {
  const fixture = serviceFixture({
    existingOpportunity: {
      id: "opp-a",
      artistId: "artist-a",
      stage: "offer",
      targetDate: null,
      venueId: null
    }
  });
  const { service, state } = fixture;

  state.replies.push({
    id: "reply-a",
    artistId: "artist-a",
    recipientId: "recipient-a",
    opportunityId: "opp-a",
    providerThreadId: "thread-a",
    fromEmail: "buyer@example.test",
    intent: "offer", receivedAt: new Date(),
    termsAppliedAt: new Date().toISOString(),
    recipient: {
      prospect: { id: "prospect-a", name: "A Buyer" },
      campaign: { id: "campaign-a", name: "Show campaign" },
      opportunity: { id: "opp-a", name: "Venue Show", artistId: "artist-a" },
      contact: { id: "contact-a", fullName: "A Buyer", email: "buyer@example.test" }
    }
  });

  const first = await service.prepareConfirmation(
    "artist-a",
    "reply-a",
    "owner@test.invalid",
    "operator-a"
  );
  const second = await service.prepareConfirmation(
    "artist-a",
    "reply-a",
    "owner@test.invalid",
    "operator-a"
  );

  assert.equal(first.approval.id, second.approval.id);
  assert.equal(first.approval.actionType, "booking_reply_confirm");
  assert.equal(first.approval.payload.replyId, "reply-a");
  assert.equal(first.approval.payload.opportunityId, "opp-a");
  assert.equal(first.preview.opportunityStage, "offer");
  assert.equal(first.preview.opportunityId, "opp-a");
  assert.deepEqual(first.preview.readinessNotes, [
    "No target date is stored yet; the confirmed show will stay un-dated.",
    "No linked venue is stored; the confirmed show will remain location-neutral."
  ]);
  assert.equal(state.approvals.length, 1);
});

function venueReply(body, extra = {}) {
  return [{
    messageId: "reply-rules", threadId: "thread-a", fromEmail: "buyer@example.test", fromName: "Dana Example",
    subject: "Re: Booking inquiry", snippet: body.slice(0, 120), bodyText: body,
    receivedAt: "2026-12-05T18:00:00.000Z", isFromUser: false, ...extra
  }];
}

test("with the model off, sync reads each reply by rules on arrival", async () => {
  const { service, state } = serviceFixture({ threadMessages: venueReply("We have Friday Jan 15 open if that works.\n\nThanks,\nDana") });
  assert.equal((await service.sync("artist-a", "owner", "operator-a")).created, 1);
  const [reply] = state.replies;
  assert.equal(reply.intent, "interested");
  assert.equal(reply.analysisMode, "rules");
  assert.equal(reply.promptVersion, "booking-reply-rules-v2");
  assert.equal(reply.proposedDate.toISOString(), "2027-01-15T12:00:00.000Z");
  assert.ok(reply.confidence >= 0.6);
  assert.match(reply.recommendedNextAction, /both bands/);
  assert.match(reply.summary, /Signed by Dana/);
  assert.ok(reply.analyzedAt instanceof Date);
  const detected = state.audits.find((row) => row.action === "booking_reply.detected");
  assert.equal(detected.metadata.read, "rules");
  assert.equal(detected.metadata.kind, "offered_date");
  // Reading never sends or queues anything.
  assert.equal(state.approvals.length, 0);
});

test("rules read stores only the nights the reader treats as holdable, not every named date", async () => {
  // A taken night plus an offered night: the picker must see only the offered one.
  const mixed = serviceFixture({
    threadMessages: venueReply("Sadly Jan 15 doesn't work, but Jan 22 is open.\n\nThanks,\nDana")
  });
  await mixed.service.sync("artist-a", "owner", "operator-a");
  const [mixedReply] = mixed.state.replies;
  assert.deepEqual(mixedReply.proposedDates, ["2027-01-22"], "only the offered night reaches the picker");
  assert.equal(mixedReply.proposedDate.toISOString(), "2027-01-22T12:00:00.000Z");

  // A maybe night is not holdable either: two named dates, one maybe, one open.
  const maybeMixed = serviceFixture({
    threadMessages: venueReply("Jan 15 might work. Jan 22 is free.\n\nThanks,\nDana")
  });
  await maybeMixed.service.sync("artist-a", "owner", "operator-a");
  const [maybeReply] = maybeMixed.state.replies;
  assert.deepEqual(maybeReply.proposedDates, ["2027-01-22"]);
  assert.equal(maybeReply.proposedDate.toISOString(), "2027-01-22T12:00:00.000Z");

  // All named dates filtered: picker falls back to nothing, not to a taken day.
  const allTaken = serviceFixture({
    threadMessages: venueReply("Sadly Jan 15 is taken and Jan 22 is already booked.\n\nThanks,\nDana")
  });
  await allTaken.service.sync("artist-a", "owner", "operator-a");
  const [takenReply] = allTaken.state.replies;
  assert.equal(takenReply.proposedDate, null, "a reply with no holdable night stores no proposedDate");
  // Prisma.JsonNull serializes to a SQL null; store nothing the picker could render.
  assert.ok(
    !Array.isArray(takenReply.proposedDates) || takenReply.proposedDates.length === 0,
    "a reply with no holdable night stores no offered dates"
  );
});

test("a night already on hold for another band is not stored for the picker and the hold endpoint refuses it", async () => {
  const holdCalls = [];
  const holds = { place: async (artistId, opportunityId, input) => { holdCalls.push({ artistId, opportunityId, input }); return { held: true }; } };
  const hold = (date) => ({ date, expiresOn: "2027-01-01" });

  // Karen's example: a yes whose only named night is held elsewhere.
  const yes = serviceFixture({ threadMessages: venueReply("Sounds great. June 8 is already on hold for another band.\n\nThanks,\nDana") });
  yes.service.holds = holds;
  await yes.service.sync("artist-a", "owner", "operator-a");
  const [yesReply] = yes.state.replies;
  assert.equal(yesReply.proposedDate, null, "no hold night is stored");
  assert.ok(!Array.isArray(yesReply.proposedDates) || yesReply.proposedDates.length === 0, "no offered dates are stored");
  await assert.rejects(
    () => yes.service.placeHold("artist-a", yesReply.id, hold("2027-06-08"), "owner", "operator-a"),
    /didn't offer a date/
  );

  // The held night next to an open one: only the open night is offered and holdable.
  const mixed = serviceFixture({ threadMessages: venueReply("Sounds good. June 8 is on hold for someone else, but June 15 is open.\n\nThanks,\nDana") });
  mixed.service.holds = holds;
  await mixed.service.sync("artist-a", "owner", "operator-a");
  const [mixedReply] = mixed.state.replies;
  assert.deepEqual(mixedReply.proposedDates, ["2027-06-15"]);
  assert.equal(mixedReply.proposedDate.toISOString(), "2027-06-15T12:00:00.000Z");
  await assert.rejects(
    () => mixed.service.placeHold("artist-a", mixedReply.id, hold("2027-06-08"), "owner", "operator-a"),
    /Pick one of the dates the venue offered/
  );
  assert.equal(holdCalls.length, 0, "the holds service is never reached for a held-elsewhere night");
  await mixed.service.placeHold("artist-a", mixedReply.id, hold("2027-06-15"), "owner", "operator-a");
  assert.equal(holdCalls.length, 1);
  assert.equal(holdCalls[0].input.date, "2027-06-15");
});

test("campaign sync keeps the band's hold position and drops the night held for a different act", async () => {
  const { service, state } = serviceFixture({
    threadMessages: venueReply("Jan 15 is being held for the Other Example Act. Example Band has 2nd hold on Jan 22.")
  });
  assert.equal((await service.sync("artist-a")).created, 1);
  const [reply] = state.replies;
  assert.deepEqual(reply.proposedDates, ["2027-01-22"]);
  assert.deepEqual(reply.evidence.at(-1), { venueHolds: [{ date: "2027-01-22", position: 2, challenged: false }] });
  assert.match(reply.summary, /Second hold for you/);
  assert.match(reply.recommendedNextAction, /when the hold expires/);
  assert.equal(state.approvals.length, 0);
});

test("an offer read by rules stores the fee and moves the booking to offer", async () => {
  const { service, state } = serviceFixture({
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    threadMessages: venueReply("We can do Saturday 1/23 with a $250 guarantee. Cover is $10.")
  });
  await service.sync("artist-a", "owner", "operator-a");
  const [reply] = state.replies;
  assert.equal(reply.intent, "offer");
  assert.equal(reply.proposedFeeMinor, 25000);
  assert.equal(reply.proposedCurrency, "USD");
  const stage = state.audits.find((row) => row.action === "booking.stage_changed");
  assert.equal(stage.metadata.signal, "offer_received");
  assert.equal(state.opportunities[0].stage, "offer");
});

test("a tracked campaign offer is captured for deal review inside the reply transaction", async () => {
  const { service, state } = serviceFixture({
    threadMessages: venueReply("Jan 22 is open and pays $500.")
  });
  assert.equal((await service.sync("artist-a")).created, 1);
  assert.equal((await service.sync("artist-a")).created, 0);
  assert.equal(state.capturedOffers.length, 1);
  const [capture] = state.capturedOffers;
  assert.equal(capture.artistId, "artist-a");
  assert.equal(capture.reply.id, state.replies[0].id);
  assert.equal(capture.reply.opportunityId, "opp-a");
  assert.equal(capture.read.proposedFeeMinor, 50000);
  assert.deepEqual(capture.read.offeredDates, ["2027-01-22"]);
  assert.equal(state.approvals.length, 0);
});

test("a links request gets a stored answer from saved links only, never an approval", async () => {
  const profile = { pressKitUrl: "https://example.test/epk", liveVideoUrl: null };
  const withLinks = serviceFixture({ profile, threadMessages: venueReply("Can you send me a link to some music?\n\nThanks,\nDana") });
  await withLinks.service.sync("artist-a");
  const [reply] = withLinks.state.replies;
  assert.equal(reply.intent, "needs_info");
  assert.match(reply.suggestedReplyBody, /https:\/\/example\.test\/epk/);
  assert.match(reply.suggestedReplyBody, /Example Band$/);
  assert.equal(withLinks.state.approvals.length, 0);
  const without = serviceFixture({ threadMessages: venueReply("Can you send me a link to some music?") });
  await without.service.sync("artist-a");
  assert.equal(without.state.replies[0].suggestedReplyBody, null);
  assert.match(without.state.replies[0].recommendedNextAction, /Add the press kit/);
});

test("with the model on, sync leaves the read to the model", async () => {
  const { service, state } = serviceFixture({
    openAiEnabled: true, settings: { id: "settings-a", syncEnabled: true, aiAnalysisEnabled: true },
    threadMessages: venueReply("We have Friday Jan 15 open.")
  });
  await service.sync("artist-a");
  assert.equal(state.replies[0].intent, undefined);
  assert.equal(state.replies[0].analysisMode, undefined);
});

test("a tracked decline closes and releases a held booking once", async () => {
  const { service, state } = serviceFixture({
    threadMessages: venueReply("Thanks for reaching out. We'll pass."),
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "hold", holdExpiresOn: new Date("2027-01-09") }
  });
  assert.equal((await service.sync("artist-a")).created, 1);
  assert.equal((await service.sync("artist-a")).created, 0);
  assert.equal(state.opportunities[0].stage, "closed");
  assert.equal(state.opportunities[0].holdExpiresOn, null);
  assert.equal(state.recipientStatus, "declined");
  assert.deepEqual(state.completedTasks.map(({ artistId, sourceKey }) => [artistId, sourceKey.startsWith]), [
    ["artist-a", "booking-hold:opp-a:"]
  ]);
  const stages = state.audits.filter((row) => row.action === "booking.stage_changed");
  assert.deepEqual(stages.map(({ metadata }) => [metadata.from, metadata.to, metadata.signal]), [
    ["hold", "closed", "decline_received"]
  ]);
});

test("a tracked decline leaves a confirmed show alone", async () => {
  const { service, state } = serviceFixture({
    threadMessages: venueReply("No, thanks."),
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "confirmed" }
  });
  assert.equal((await service.sync("artist-a")).created, 1);
  assert.equal(state.opportunities[0].stage, "confirmed");
  assert.equal(state.audits.some((row) => row.action === "booking.stage_changed"), false);
});

test("a newer offer supersedes an older decline when the same thread is synced", async () => {
  const earlier = venueReply("We will pass.", { messageId: "example-old" });
  const later = venueReply("We can do a $500 guarantee.", {
    messageId: "example-new", receivedAt: "2026-12-06T18:00:00.000Z"
  });
  const { service, state } = serviceFixture({
    threadMessages: [...earlier, ...later],
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" }
  });
  assert.equal((await service.sync("artist-a")).created, 2);
  assert.equal(state.opportunities[0].stage, "offer");
  assert.equal(state.recipientStatus, "replied");
  assert.equal(state.audits.some((row) => row.metadata?.signal === "decline_received"), false);
});

test("the tracked offer stage advances immediately even when the inbox awaits AI analysis", async () => {
  const { service, state } = serviceFixture({
    openAiEnabled: true, settings: { syncEnabled: true, aiAnalysisEnabled: true },
    threadMessages: venueReply("We can do a $500 guarantee."),
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" }
  });
  assert.equal((await service.sync("artist-a")).created, 1);
  assert.equal(state.replies[0].analysisMode, undefined);
  assert.equal(state.opportunities[0].stage, "offer");
});

for (const [source, message, value] of [
  ["reply", venueReply("Please remove us from your list.", { fromEmail: "owner@example.test" }), "owner@example.test"],
  ["bounce", venueReply("Address not found. 550 5.1.1 user unknown", {
    fromEmail: "mailer-daemon@example.test", subject: "Delivery Status Notification (Failure)"
  }), "buyer@example.test"]
]) {
  test(`sync records an address block from ${source} even when AI analysis is enabled`, async () => {
    const { service, state } = serviceFixture({
      openAiEnabled: true, settings: { id: "settings-a", syncEnabled: true, aiAnalysisEnabled: true },
      existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
      threadMessages: message
    });
    assert.equal((await service.sync("artist-a")).created, 1);
    assert.deepEqual(state.optOuts.map(({ kind, value, source }) => ({ kind, value, source })), [{ kind: "email", value, source }]);
    assert.ok(state.audits.some((row) => row.action === "booking_reply.address_blocked" && row.metadata.source === source));
    assert.equal(state.replies[0].analysisMode, undefined);
    if (source === "bounce") assert.equal(state.opportunities[0].stage, "outreach");
  });
}

test("Analyze fails closed to the rules when the model errors", async () => {
  const messages = venueReply("We can pay $350 flat on March 19.");
  const { service, state } = serviceFixture({
    openAiEnabled: true, settings: { id: "settings-a", syncEnabled: true, aiAnalysisEnabled: true }, threadMessages: messages
  });
  state.replies.push({ id: "reply-x", artistId: "artist-a", providerMessageId: "reply-rules", providerThreadId: "thread-a", analysisMode: null, opportunityId: null, recipient: { prospect: { name: "A Buyer" } } });
  // The fixture config has no API key reader, so the model call throws before any network use.
  const row = await service.analyze("artist-a", "reply-x", "owner", "operator-a");
  assert.equal(row.intent, "offer");
  assert.equal(row.analysisMode, "rules");
  assert.equal(row.proposedFeeMinor, 35000);
  assert.equal(state.replies.find((entry) => entry.id === "reply-x").promptVersion, "booking-reply-rules-v2");
});

test("a hard bounce blocks the pitched address and leaves the booking where it is", async () => {
  const { service, state } = serviceFixture({
    contactEmail: "replacement@example.test",
    sentTo: "buyer@example.test",
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    threadMessages: venueReply("Address not found. 550 5.1.1 user unknown", { fromEmail: "mailer-daemon@example.test", fromName: "Mail Delivery Subsystem", subject: "Delivery Status Notification (Failure)" })
  });
  await service.sync("artist-a", "owner", "operator-a");
  assert.equal(state.replies[0].analysisMode, "rules");
  assert.deepEqual(state.optOuts.map(({ kind, value, source }) => ({ kind, value, source })), [{ kind: "email", value: "buyer@example.test", source: "bounce" }]);
  assert.equal(state.optOuts.some(({ value }) => value === "replacement@example.test"), false);
  assert.ok(state.audits.some((row) => row.action === "booking_reply.address_blocked" && row.metadata.source === "bounce"));
  assert.equal(state.opportunities[0].stage, "outreach");
  assert.equal(state.approvals.length, 0);
});

test("a soft bounce or an out-of-office blocks nothing and does not move the booking", async () => {
  for (const [body, extra] of [
    ["Delivery incomplete. 421 4.4.2 temporary failure, will retry", { fromEmail: "mailer-daemon@example.test", subject: "Delivery Status Notification (Delay)" }],
    ["I am out of the office until January 4.", {}]
  ]) {
    const { service, state } = serviceFixture({ existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" }, threadMessages: venueReply(body, extra) });
    await service.sync("artist-a");
    assert.deepEqual(state.optOuts, [], body);
    assert.equal(state.opportunities[0].stage, "outreach", body);
  }
});

test("a reply asking not to be contacted blocks the address it came from", async () => {
  const { service, state } = serviceFixture({ threadMessages: venueReply("Please remove us from your list.", { fromEmail: "Owner@Example.test" }) });
  await service.sync("artist-a");
  assert.equal(state.replies[0].intent, "decline");
  assert.deepEqual(state.optOuts.map(({ value, source }) => ({ value, source })), [{ value: "owner@example.test", source: "reply" }]);
});

test("a trailing dot on an opt-out address is stored without the dot", async () => {
  const { service, state } = serviceFixture({ threadMessages: venueReply("Take us off.", { fromEmail: "Booker@Example.com." }) });
  await service.sync("artist-a");
  assert.deepEqual(state.optOuts.map(({ value }) => value), ["booker@example.com"]);
});

test("a mailing-list opt-out still blocks when future shows follow", async () => {
  const phrases = [
    "Take us off your mailing list, we no longer host shows",
    "take us off the list for Saturday, we closed permanently",
    "take us off the list for Friday - the bar is closing permanently",
    "take us off the list for the 18th; we're closing for good",
    "Take us off the list for Friday. Actually take us off for good.",
    "I don't care, just take us off the list",
    "Not sure about the fee, but please take us off your list",
    "take us off the list for good, thanks",
    "we're closed, take us off the list",
    "Keep us on the list. On second thought, take us off for good.",
    "Don't not take us off the list",
    "STOP",
    "Remove us permanently",
    "We're closing for good, please take us off your list",
    "Never mind the booking, take us off for good",
    "take us off the list for good - we are done",
    "On Friday we wrote: please take us off your list. We meant it.",
    "On Monday we wrote: take us off the list for good",
    "From: our booking team: please remove us",
    "Please take us off the list for all future shows",
    "Please take us off your list for future bookings",
    "Take us off the list for Friday as well as all future dates",
    "Please take us off any future shows",
    "take us off all future shows",
    "take us off the list for Friday and forever",
    "take us off the list for Friday, and every other night too",
    "take us off the list for the rest of the year",
    "Thanks,\nPlease remove me.",
    "On Dec 1 we wrote: please take us off your list",
    "On Dec 1, 2026 we wrote: please take us off your list",
    "the venue is closed permanently",
    "Thanks,\nPlease take us off your list",
    "On Dec 1 we wrote:\n> please take us off your list",
    "take us off the list for Friday, the venue is closed permanently",
    "Never mind the Friday slot, take us off the list",
    "Take us off all future shows, we are moving to Austin next month.",
    "Remove us from your list. We close for the season on December 20."
  ];
  for (const body of phrases) {
    const { service, state } = serviceFixture({
      existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "hold", holdExpiresOn: new Date("2027-01-09") },
      threadMessages: venueReply(body, { fromEmail: "Booker@Example.test", messageId: `list-${body.length}` })
    });
    await service.sync("artist-a");
    assert.equal(state.replies[0].intent, "decline", body);
    assert.deepEqual(state.optOuts.map(({ value }) => value), ["booker@example.test"], body);
    assert.equal(state.opportunities[0].stage, "closed", body);
  }
});

test("a reschedule or an unclear take-off does not block the sender or close the hold", async () => {
  const phrases = [
    "can you take us off the 12th and move us to the 19th?",
    "take us off the hold list for the 18th",
    "Please take us off Friday, we double booked",
    "Take me off the guest list",
    "take us off the list for the loading dock",
    "Can you take us off the list for the dates we discussed? We'll circle back in spring",
    "take us off the list for the shows, March is full",
    "Please don't take us off your list, we just can't do Friday",
    "Do not take us off your list",
    "don't remove us from your list",
    "We will never unsubscribe",
    "take us off the list for Friday's show",
    "take us off the list for this Friday's show",
    "take us off the list for Friday night, we double booked",
    "take us off the list for the weekend of the 18th",
    "we're closed Mondays, take us off the list for Monday",
    "take us off the list for Friday, the kitchen is closed that night",
    "take us off the roster",
    "take us off for a while",
    "TAKE US OFF THE 12TH",
    "take us off Monday",
    "please take me off Dec 12",
    "take us off the calendar for Saturday",
    "take us off the show on the 19th",
    "take us off the booking",
    "can you take us off 12/19?",
    "take us off next Friday",
    "Take us off the bill",
    "please take me off June 8",
    "take us off the list for Friday, and for good measure move us to the 19th",
    "take us off the list for Friday for good measure",
    "We're all for good vibes, take us off the list for the 18th",
    "We're all for good music, take us off the list for Friday",
    "Thanks for good communication, take us off the list for Friday",
    "we're closed every Monday, take us off the list for Monday",
    "take us off the list for Friday, we shut down early that night",
    "take us off the list for good vibes night",
    "Take us off the list. Actually, keep us on for Friday.",
    "Please take us off your list. Just kidding, we'd love to play!",
    "Take us off the list for good. Actually just for Friday.",
    "Take us off the list for Friday. Never mind, keep us on.",
    "It's not that we don't want off your list",
    "We can't say we don't want to be removed from your list",
    "We're closed Sundays, take us off the list for Sunday night",
    "We are not booking right now, take us off the list for Friday",
    "take us off the list for shows on Friday",
    "take us off the list for Friday or Saturday",
    "Sounds good.\n\nOn Tue, Dec 1, 2026 The Band <band@example.com> wrote:\n> Reply unsubscribe and we will take you off our list.",
    "take us off the list for good?\nNo, just Friday.",
    "From: The Band\nSent: Tuesday\nSubject: Booking\n\nPlease take us off your list.",
    "Thanks for reaching out.\n--\nDana\nBooking Manager\nPlease take us off your list",
    "Sure.\n\nDana\nOwner\nRemove me from list? No longer needed",
    "take us off the list for good. No, just Friday and Saturday.",
    "take us off the list for good. Only the 18th and 19th.",
    "Take us off the list. I meant just this weekend.",
    "take us off for good. Actually only Friday, Saturday, and Sunday.",
    "Friday is fine.\n\nFrom: Dana <dana@venue.example>\nSent: Monday\nSubject: Re: Booking\n\nPlease take us off your list.",
    "Sounds good.\n\nFrom: The Band\nSent: Monday\n\nReply STOP to unsubscribe and we will take you off our list.",
    "don't hesitate to take us off the list",
    "If it's not too much trouble, take us off the list",
    "Why not take us off the list?",
    "Can we get off your mailing list?",
    "take us off the list for Friday, we'd love future dates though",
    "take us off the list for the 18th, every other date works",
    "take us off the list for the 18th, the room is no longer available that night",
    "Please take us off the list for Friday. We hope to work with you in the future!",
    "Take us off the list for Saturday. We shut down the patio for a private event.",
    "Can you take us off the list for the dates we discussed? We'd love future shows in spring",
    "I don't think you should take us off the list",
    "we're not asking you to remove us",
    "Take us off your list. Well, just for March.",
    "Thanks,\nDana\nPlease take us off your list",
    "don't hesitate to remove us from the list if you prefer",
    "Sent from my iPhone\nPlease take us off your list",
    "Please take me off your list. How about June 8?",
    "take us off the list for Friday, the kitchen is closed permanently but the stage is open",
    "Maybe take us off the list",
    "take us off all shows this weekend",
    "take us off all shows on Saturday",
    "remove us from all shows this Friday",
    "take us off all the shows we discussed for March",
    "take us off all future shows for the 18th",
    "take us off all future dates this month",
    "take us off the list for all future dates this month",
    "remove us from all future shows in December",
    "remove us from every future booking except the 18th",
    "take us off all nights except Friday",
    "take us off the list for all shows next week",
    "take us off the list forever, but not for Friday",
    "take us off your list, just kidding",
    "take us off all future shows, just kidding",
    "take us off the list for Friday, the upstairs bar is closed permanently",
    "take us off the list for Friday, the patio is closed for good",
    "take us off the list for Friday, we shut down the kitchen permanently",
    "take us off the list for Friday, we closed the upstairs bar permanently",
    "On Dec 1 you wrote:\n> please take us off your list",
    "take us off all shows this coming weekend",
    "take us off all shows for the weekend of the 18th",
    "take us off all shows next weekend",
    "take us off all shows that weekend",
    "take us off all shows over the holidays",
    "take us off all shows during the 18th-20th",
    "remove us from all future bookings apart from the 18th",
    "take us off all future shows. Ha, kidding."
  ];
  for (const body of phrases) {
    const { service, state } = serviceFixture({
      existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "hold", holdExpiresOn: new Date("2027-01-09") },
      threadMessages: venueReply(body, { fromEmail: "Booker@Example.test", messageId: `reply-${body.length}` })
    });
    await service.sync("artist-a");
    assert.deepEqual(state.optOuts, [], body);
    assert.equal(state.opportunities[0].stage, "hold", body);
    assert.equal(state.replies[0].intent === "decline" && /opt/.test(state.replies[0].recommendedNextAction ?? ""), false, body);
  }
  const guest = serviceFixture({
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "hold" },
    threadMessages: venueReply("Take me off the guest list", { fromEmail: "Booker@Example.test" })
  });
  await guest.service.sync("artist-a");
  assert.match(guest.state.replies[0].recommendedNextAction, /Read it yourself/);
  assert.deepEqual(guest.state.optOuts, []);
  assert.equal(guest.state.opportunities[0].stage, "hold");
  const unparsed = serviceFixture({
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "hold" },
    threadMessages: venueReply("take us off the list for the loading dock", { fromEmail: "Booker@Example.test" })
  });
  await unparsed.service.sync("artist-a");
  assert.equal(unparsed.state.replies[0].intent, "unknown");
  assert.match(unparsed.state.replies[0].recommendedNextAction, /Read it yourself/);
  assert.deepEqual(unparsed.state.optOuts, []);
  assert.equal(unparsed.state.opportunities[0].stage, "hold");
});

const isoDay = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const fridaysBetween = (start, end) => {
  const out = [];
  for (let day = new Date(`${start}T00:00:00Z`); day <= new Date(`${end}T00:00:00Z`); day.setUTCDate(day.getUTCDate() + 1)) {
    if (day.getUTCDay() === 5) out.push(day.toISOString().slice(0, 10));
  }
  return out;
};

test("a venue asking for dates gets a stored answer with real open nights, never an approval", async () => {
  const window = { dateWindowStart: new Date(`${isoDay(20)}T00:00:00Z`), dateWindowEnd: new Date(`${isoDay(48)}T00:00:00Z`) };
  const fridays = fridaysBetween(isoDay(20), isoDay(48));
  const { service, state } = serviceFixture({
    profile: { pressKitUrl: null, liveVideoUrl: null, preferredShowDays: [5] }, campaign: window, heldDates: [fridays[0]],
    threadMessages: venueReply("Sounds fun. What dates are you looking at?\n\nThanks,\nDana")
  });
  await service.sync("artist-a");
  const [reply] = state.replies;
  assert.equal(reply.intent, "interested");
  const body = reply.suggestedReplyBody;
  assert.match(body, /^Hi Dana,/);
  assert.match(body, /We could do .+ or .+\. Would any of those work\?/);
  assert.match(body, /Example Band$/);
  const offered = fridays.slice(1, 4);
  for (const day of offered) {
    const label = new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
    assert.ok(body.includes(label), `offers ${label}`);
  }
  const held = new Date(`${fridays[0]}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  assert.ok(!body.includes(`${held}.`) && !body.includes(`${held},`) && !body.includes(`${held} or`), "a held night is not offered");
  assert.match(reply.recommendedNextAction, /open nights/);
  assert.equal(state.approvals.length, 0);
});

test("with fewer than two open nights, no dates answer is drafted", async () => {
  const window = { dateWindowStart: new Date(`${isoDay(20)}T00:00:00Z`), dateWindowEnd: new Date(`${isoDay(27)}T00:00:00Z`) };
  const fridays = fridaysBetween(isoDay(20), isoDay(27));
  const { service, state } = serviceFixture({
    profile: { preferredShowDays: [5] }, campaign: window, heldDates: fridays.slice(0, 1),
    threadMessages: venueReply("What dates are you looking at?")
  });
  await service.sync("artist-a");
  assert.equal(state.replies[0].suggestedReplyBody, null);
  assert.match(state.replies[0].recommendedNextAction, /two or three open nights/);
});

test("a reply pointing to another address proposes that contact as a pending approval and adds nothing", async () => {
  const { service, state } = serviceFixture({ threadMessages: venueReply("I don't handle booking anymore, please reach out to Talent@Example-Hall.test.") });
  await service.sync("artist-a", "owner", "operator-a");
  assert.equal(state.replies[0].intent, "unknown");
  assert.equal(state.approvals.length, 1);
  const [approval] = state.approvals;
  assert.equal(approval.actionType, "venue_contact_add");
  assert.equal(approval.status, "pending");
  assert.equal(approval.sourceKey, `venue_contact_add:${state.replies[0].id}`);
  assert.deepEqual(approval.payload, {
    bookingReplyId: state.replies[0].id, prospectId: "prospect-a", venueId: "venue-a", email: "talent@example-hall.test", fullName: null,
    reason: "Their reply said this address handles booking."
  });
  assert.match(approval.title, /Add talent@example-hall\.test as the booking contact for A Buyer/);
});

test("a redirect to a blocked or already-known address proposes nothing", async () => {
  const blocked = serviceFixture({ threadMessages: venueReply("Wrong person, please email talent@example-hall.test") });
  blocked.state.optOuts.push({ artistId: "artist-a", kind: "domain", value: "example-hall.test", source: "manual" });
  await blocked.service.sync("artist-a");
  assert.equal(blocked.state.approvals.length, 0);
  const known = serviceFixture({ knownContact: { id: "contact-x" }, threadMessages: venueReply("Wrong person, please email talent@example-hall.test") });
  await known.service.sync("artist-a");
  assert.equal(known.state.approvals.length, 0);
});

test("a newer offer in another tracked thread reopens a rules-closed hold for review", async () => {
  const inbound = new Map([["thread-a", venueReply("Thanks, but we'll pass.", { messageId: "example-decline" })]]);
  const { service, state, client } = serviceFixture({
    getTrackedThread: async (threadId) => inbound.get(threadId) ?? [],
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "hold", holdExpiresOn: new Date("2027-01-09") }
  });
  const [firstDelivery] = await client.bookingCampaignDelivery.findMany();
  client.bookingCampaignDelivery.findMany = async () => [
    firstDelivery, { ...firstDelivery, id: "delivery-b", providerThreadId: "thread-b", providerMessageId: "sent-b" }
  ];
  assert.deepEqual(await service.sync("artist-a"), { checkedThreads: 2, created: 1, failed: 0 });
  assert.equal(state.opportunities[0].stage, "closed");
  assert.equal(state.recipientStatus, "declined");

  inbound.set("thread-b", venueReply("We can do a $500 guarantee.", {
    messageId: "example-older-offer", threadId: "thread-b", receivedAt: "2026-12-04T18:00:00.000Z"
  }));
  assert.equal((await service.sync("artist-a")).created, 1);
  assert.equal(state.opportunities[0].stage, "closed");
  assert.equal(state.recipientStatus, "declined");

  inbound.get("thread-b").push(...venueReply("We can do a $500 guarantee.", {
    messageId: "example-new-offer", threadId: "thread-b", receivedAt: "2026-12-06T18:00:00.000Z"
  }));
  assert.deepEqual(await service.sync("artist-a"), { checkedThreads: 2, created: 1, failed: 0 });
  assert.equal(state.opportunities[0].stage, "offer");
  assert.equal(state.opportunities[0].holdExpiresOn, null);
  assert.equal(state.recipientStatus, "replied");
  assert.equal(state.completedTasks.length, 1);
  assert.equal(state.approvals.length, 0);
  assert.equal((await service.sync("artist-a")).created, 0);
  assert.equal(state.audits.filter(({ action }) => action === "booking.stage_changed").length, 2);
});

test("an offer leaves a human-reviewed closure closed", async () => {
  const { service, state } = serviceFixture({
    threadMessages: venueReply("We can do a $500 guarantee."),
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "closed" }
  });
  state.audits.push({ artistId: "artist-a", aggregateType: "BookingOpportunity", aggregateId: "opp-a",
    action: "booking.stage_changed", metadata: { from: "hold", to: "closed" } });
  assert.equal((await service.sync("artist-a")).created, 1);
  assert.equal(state.opportunities[0].stage, "closed");
  assert.equal(state.audits.filter(({ action }) => action === "booking.stage_changed").length, 1);
});

test("a new offer leaves an explicit opt-out closed and blocked", async () => {
  const threadMessages = venueReply("Please remove us from your list.", { messageId: "example-optout" });
  const { service, state } = serviceFixture({
    threadMessages,
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "hold" }
  });
  assert.equal((await service.sync("artist-a")).created, 1);
  threadMessages.push(...venueReply("We can do a $500 guarantee.", {
    messageId: "example-offer-after-optout", receivedAt: "2026-12-06T18:00:00.000Z"
  }));
  assert.equal((await service.sync("artist-a")).created, 1);
  assert.equal(state.opportunities[0].stage, "closed");
  assert.equal(state.recipientStatus, "declined");
  assert.deepEqual(state.optOuts.map(({ value }) => value), ["buyer@example.test"]);
  assert.equal(state.approvals.length, 0);
});

function hardBounceMessage(extra = {}) {
  return venueReply("Address not found. 550 5.1.1 user unknown", {
    fromEmail: "mailer-daemon@example.test",
    fromName: "Mail Delivery Subsystem",
    subject: "Delivery Status Notification (Failure)",
    ...extra
  });
}

function campaignSendDelivery(overrides = {}) {
  const recipientId = overrides.recipientId ?? "recipient-a";
  const threadId = overrides.providerThreadId ?? "thread-a";
  const to = overrides.to ?? "buyer@example.test";
  return {
    id: overrides.id ?? "delivery-a",
    artistId: overrides.artistId ?? "artist-a",
    recipientId,
    status: overrides.status ?? "sent",
    sentAt: overrides.sentAt === undefined ? new Date("2026-12-01T12:00:00Z") : overrides.sentAt,
    providerMessageId: overrides.providerMessageId ?? "sent-a",
    providerThreadId: threadId,
    approval: overrides.approval ?? {
      artistId: overrides.approvalArtistId ?? "artist-a",
      actionType: "outbound_email_send_batch",
      status: "executed",
      payload: {
        drafts: [{ message: { to, subject: "Inquiry", body: "Hi" } }],
        campaign: {
          campaignId: "campaign-a",
          deliveryMode: "send_on_execution",
          recipients: [{ recipientId, followUpDueAt: "2027-01-10T12:00:00Z" }]
        }
      }
    },
    recipient: {
      id: recipientId,
      campaignId: "campaign-a",
      campaign: { id: "campaign-a", artistId: overrides.campaignArtistId ?? "artist-a" },
      prospectId: "prospect-a",
      opportunityId: "opp-a",
      opportunity: { id: "opp-a", artistId: "artist-a" },
      contact: { email: overrides.contactEmail ?? "replacement@example.test" },
      prospect: { id: "prospect-a", name: "A Buyer", opportunityId: null, opportunity: null }
    }
  };
}

function assertBounceHold(state, reason) {
  assert.deepEqual(state.optOuts, []);
  assert.equal(state.opportunities[0].stage, "outreach");
  assert.equal(state.approvals.length, 0);
  const hold = state.audits.find((row) => row.action === "booking_reply.bounce_held");
  assert.ok(hold, "unproven bounce evidence leaves an auditable hold");
  assert.equal(hold.metadata.reason, reason);
  assert.equal(hold.metadata.source, "bounce");
  assert.equal(JSON.stringify(hold.metadata).includes("@"), false);
  assert.equal(state.audits.some((row) => row.action === "booking_reply.address_blocked"), false);
}

for (const aiAnalysisEnabled of [false, true]) {
  test(`a hard bounce after a contact correction blocks only the sent destination with AI ${aiAnalysisEnabled ? "on" : "off"}`, async () => {
    const { service, state } = serviceFixture({
      contactEmail: "replacement@example.test",
      sentTo: "buyer@example.test",
      openAiEnabled: aiAnalysisEnabled,
      settings: { id: "settings-a", syncEnabled: true, aiAnalysisEnabled },
      existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
      threadMessages: hardBounceMessage()
    });
    await service.sync("artist-a", "owner", "operator-a");
    assert.deepEqual(state.optOuts.map(({ kind, value, source }) => ({ kind, value, source })), [{ kind: "email", value: "buyer@example.test", source: "bounce" }]);
    assert.equal(state.optOuts.some(({ value }) => value === "replacement@example.test"), false);
    assert.equal(state.opportunities[0].stage, "outreach");
    assert.equal(state.approvals.length, 0);
  });
}

test("a hard bounce on a follow-up batch blocks the follow-up destination", async () => {
  const { service, state } = serviceFixture({
    contactEmail: "replacement@example.test",
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    threadMessages: hardBounceMessage(),
    deliveries: [campaignSendDelivery({
      approval: {
        artistId: "artist-a",
        actionType: "outbound_email_send_batch",
        status: "executed",
        payload: {
          drafts: [{ message: { to: "buyer@example.test", subject: "Re: Inquiry", body: "Checking in", threadId: "thread-a" } }],
          followUp: { campaignId: "campaign-a", step: 1, deliveryMode: "send_on_execution", recipients: [{ recipientId: "recipient-a" }] }
        }
      }
    })]
  });
  await service.sync("artist-a", "owner", "operator-a");
  assert.deepEqual(state.optOuts.map(({ value, source }) => ({ value, source })), [{ value: "buyer@example.test", source: "bounce" }]);
  assert.equal(state.optOuts.some(({ value }) => value === "replacement@example.test"), false);
  assert.equal(state.opportunities[0].stage, "outreach");
});

test("a hard bounce in a multi-recipient batch blocks only that recipient slot", async () => {
  const deliveries = [
    campaignSendDelivery({ id: "delivery-a", recipientId: "recipient-a", providerThreadId: "thread-a", to: "buyer@example.test" }),
    campaignSendDelivery({ id: "delivery-b", recipientId: "recipient-b", providerThreadId: "thread-b", providerMessageId: "sent-b", to: "other@example.test" })
  ];
  const { service, state } = serviceFixture({
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    deliveries,
    getTrackedThread: async (threadId) => threadId === "thread-a" ? hardBounceMessage() : []
  });
  await service.sync("artist-a", "owner", "operator-a");
  assert.deepEqual(state.optOuts.map(({ value }) => value), ["buyer@example.test"]);
  assert.equal(state.optOuts.some(({ value }) => value === "other@example.test" || value === "replacement@example.test"), false);
  assert.equal(state.opportunities[0].stage, "outreach");
  assert.equal(state.approvals.length, 0);
});

test("a duplicate recipient slot on a hard bounce holds without blocking", async () => {
  const { service, state } = serviceFixture({
    contactEmail: "replacement@example.test",
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    threadMessages: hardBounceMessage(),
    deliveries: [campaignSendDelivery({
      approval: {
        artistId: "artist-a",
        actionType: "outbound_email_send_batch",
        status: "executed",
        payload: {
          drafts: [
            { message: { to: "buyer@example.test", subject: "Inquiry", body: "Hi" } },
            { message: { to: "other@example.test", subject: "Inquiry", body: "Hi" } }
          ],
          campaign: {
            campaignId: "campaign-a",
            deliveryMode: "send_on_execution",
            recipients: [
              { recipientId: "recipient-a", followUpDueAt: "2027-01-10T12:00:00Z" },
              { recipientId: "recipient-a", followUpDueAt: "2027-01-10T12:00:00Z" }
            ]
          }
        }
      }
    })]
  });
  await service.sync("artist-a", "owner", "operator-a");
  assertBounceHold(state, "ambiguous");
  assert.match(state.replies[0].recommendedNextAction, /could not be proven/);
});

test("corrupted or cross-artist bounce evidence holds without blocking", async () => {
  const corrupted = serviceFixture({
    contactEmail: "replacement@example.test",
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    threadMessages: hardBounceMessage(),
    deliveries: [campaignSendDelivery({
      approval: { artistId: "artist-a", actionType: "outbound_email_send_batch", status: "executed", payload: { drafts: "nope" } }
    })]
  });
  await corrupted.service.sync("artist-a", "owner", "operator-a");
  assertBounceHold(corrupted.state, "malformed");

  const foreign = serviceFixture({
    contactEmail: "replacement@example.test",
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    threadMessages: hardBounceMessage(),
    deliveries: [campaignSendDelivery({ approvalArtistId: "artist-b" })]
  });
  await foreign.service.sync("artist-a", "owner", "operator-a");
  assertBounceHold(foreign.state, "foreign");
});

test("a hard bounce with no reliable target holds for review and invents no destination", async () => {
  const missing = serviceFixture({
    contactEmail: "replacement@example.test",
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    threadMessages: hardBounceMessage({
      bodyText: "Address not found for guessed@example.test. 550 5.1.1 user unknown",
      snippet: "Address not found for guessed@example.test."
    }),
    deliveries: [campaignSendDelivery({
      approval: {
        artistId: "artist-a",
        actionType: "outbound_email_send_batch",
        status: "executed",
        payload: { drafts: [{ message: { to: "buyer@example.test", subject: "Inquiry", body: "Hi" } }] }
      }
    })]
  });
  await missing.service.sync("artist-a", "owner", "operator-a");
  assertBounceHold(missing.state, "missing");
  assert.equal(missing.state.optOuts.some(({ value }) => value === "guessed@example.test" || value === "replacement@example.test"), false);
  assert.match(missing.state.replies[0].recommendedNextAction, /Review this reply yourself/);

  const ambiguous = serviceFixture({
    contactEmail: "replacement@example.test",
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    threadMessages: hardBounceMessage(),
    deliveries: [
      campaignSendDelivery({ id: "delivery-a", to: "buyer@example.test" }),
      campaignSendDelivery({ id: "delivery-b", providerMessageId: "sent-b", to: "other@example.test" })
    ]
  });
  await ambiguous.service.sync("artist-a", "owner", "operator-a");
  assertBounceHold(ambiguous.state, "ambiguous");

  const stale = serviceFixture({
    contactEmail: "replacement@example.test",
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    threadMessages: hardBounceMessage(),
    deliveries: [campaignSendDelivery({ status: "failed", sentAt: null })]
  });
  await stale.service.sync("artist-a", "owner", "operator-a");
  assertBounceHold(stale.state, "stale");
});

test("draft-only evidence or an unconfirmed delivery cannot prove the recipient of a hard bounce", async () => {
  for (const variant of ["draft", "missingMessageId", "draftMode", "missingCampaign"]) {
    const delivery = campaignSendDelivery();
    if (variant === "draft") {
      delivery.status = "drafted";
      delivery.sentAt = null;
      delivery.approval.actionType = "outbound_email_batch";
      delivery.approval.payload.campaign.deliveryMode = "draft_only";
    }
    if (variant === "missingMessageId") delivery.providerMessageId = null;
    if (variant === "draftMode") delivery.approval.payload.campaign.deliveryMode = "draft_only";
    if (variant === "missingCampaign") delivery.recipient.campaign = null;
    const {service,state} = serviceFixture({
      existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
      deliveries: [delivery], threadMessages: hardBounceMessage()
    });
    await service.sync("artist-a");
    assertBounceHold(state, variant === "missingCampaign" ? "foreign" : "stale");
  }
});

test("a mismatched Gmail thread cannot select a different delivery for suppression", async () => {
  const {service,state} = serviceFixture({
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    deliveries: [campaignSendDelivery(),campaignSendDelivery({id:"delivery-b",providerThreadId:"thread-b",to:"other@example.test"})],
    getTrackedThread: async threadId => threadId === "thread-a" ? hardBounceMessage({threadId:"thread-b"}) : []
  });
  await service.sync("artist-a");
  assert.deepEqual(state.optOuts, []);
  assert.equal(state.replies.length,0);
});

test("a mixed mailbox thread holds even when both approvals name the same address", async () => {
  const manual = campaignSendDelivery({id:"personal",providerMessageId:"sent-b"});
  manual.approval.payload.executionResult = {gmailReplyTracking:{kind:"manual"}};
  const {service,state} = serviceFixture({
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    deliveries: [campaignSendDelivery(),manual], threadMessages: hardBounceMessage()
  });
  await service.sync("artist-a");
  assertBounceHold(state,"stale");
});

test("the second recipient in one approved batch maps to its own draft on a hard bounce", async () => {
  const delivery = campaignSendDelivery();
  const {campaign,drafts} = delivery.approval.payload;
  campaign.recipients.unshift({...campaign.recipients[0],recipientId:"other"});
  drafts.unshift({message:{to:"other@example.test",subject:"Inquiry",body:"Hi"}});
  const {service,state} = serviceFixture({
    existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "outreach" },
    deliveries:[delivery], threadMessages:hardBounceMessage()
  });
  await service.sync("artist-a");
  assert.deepEqual(state.optOuts.map(row => row.value),["buyer@example.test"]);
});

test("AI-enabled sync explains a held bounce immediately and keeps manual review on analysis", async () => {
  const {service,state} = serviceFixture({
    openAiEnabled:true,settings:{id:"settings-a",syncEnabled:true,aiAnalysisEnabled:true},
    existingOpportunity: {id:"opp-a",artistId:"artist-a",stage:"outreach"},
    deliveries:[campaignSendDelivery({sentAt:null})],threadMessages:hardBounceMessage()
  });
  await service.sync("artist-a");
  assertBounceHold(state,"stale");
  const reply = state.replies[0];
  assert.match(reply.recommendedNextAction,/could not be proven/);
  const analyzed = await service.analyze("artist-a",reply.id,"owner","operator-a");
  assert.equal(analyzed.recommendedNextAction,reply.recommendedNextAction);
  assert.match(analyzed.recommendedNextAction,/Review this reply yourself/);
  assert.equal(analyzed.suggestedReplyBody,null);
  assertBounceHold(state,"stale");
});

test("analyzing an already suppressed hard bounce cannot advance a booking or draft to the mail daemon", async () => {
  const {service,state} = serviceFixture({
    openAiEnabled:true,settings:{id:"settings-a",syncEnabled:true,aiAnalysisEnabled:true},
    existingOpportunity:{id:"opp-a",artistId:"artist-a",stage:"outreach"},
    threadMessages:hardBounceMessage()
  });
  await service.sync("artist-a");
  assert.equal(state.optOuts.length,1);
  const analyzed = await service.analyze("artist-a",state.replies[0].id,"owner","operator-a");
  assert.equal(state.opportunities[0].stage,"outreach");
  assert.equal(analyzed.suggestedReplyBody,null);
  assert.equal(analyzed.suggestedReplySubject,null);
  assert.doesNotMatch(analyzed.recommendedNextAction,/Nothing was blocked/);
  assert.equal(state.approvals.length,0);
});

test("sync and re-analysis never release a live hold for a schedule change or inferred pass", async () => {
  for (const body of [
    "We are canceling your March 19 set. We can pay a $300 cancellation fee.",
    "Your March 19 set moves from 8 to 9.",
    "We haven't canceled the March 19 show.",
    "We're passing this time.\n\nOn Monday, Example wrote:\n> Can you open March 19?"
  ]) {
    const { service, state } = serviceFixture({
      openAiEnabled: true, settings: { id: "settings-a", syncEnabled: true, aiAnalysisEnabled: true },
      existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "hold", holdExpiresOn: new Date("2027-01-09") },
      threadMessages: venueReply(body)
    });
    assert.equal((await service.sync("artist-a")).created, 1, body);
    const [reply] = state.replies;
    const check = (row) => {
      assert.equal(row.analysisMode, "rules", body);
      assert.equal(row.proposedDate, null, body);
      assert.ok(!Array.isArray(row.proposedDates) || !row.proposedDates.length, body);
      assert.equal(row.proposedFeeMinor, null, body);
      assert.equal(row.suggestedReplyBody, null, body);
      assert.ok(row.evidence.every(e => !e?.venueHolds && !e?.confirmedVenueDates), body);
      assert.equal(state.opportunities[0].stage, "hold", body);
      assert.equal(state.opportunities[0].holdExpiresOn.toISOString().slice(0, 10), "2027-01-09", body);
      assert.equal(state.capturedOffers.length, 0, body);
      assert.equal(state.approvals.length, 0, body);
      assert.equal(state.optOuts.length, 0, body);
    };
    check(reply);
    await assert.rejects(() => service.placeHold("artist-a", reply.id,
      { date: "2027-03-19", expiresOn: "2027-03-01" }, "owner", "operator-a"), /didn't offer a date/);
    check(await service.analyze("artist-a", reply.id, "owner", "operator-a"));
  }
});

test("historical money on a refusal or redirect stays out of booking terms", async () => {
  for (const body of [
    "We're not booking this season. If you insisted we could do $200 for June 12, but we won't.",
    "I don't handle booking anymore, please reach out to talent@example.test. The old hold was $400 for March 20."
  ]) {
    const { service, state } = serviceFixture({ threadMessages: venueReply(body) });
    await service.sync("artist-a");
    const [reply] = state.replies;
    assert.equal(reply.proposedFeeMinor, null, body);
    assert.equal(reply.proposedCurrency, null, body);
    assert.equal(reply.proposedDate, null, body);
    assert.equal(state.capturedOffers.length, 0);
  }
});

test("terms and confirmation reject non-offers even when a previous read saved terms", async () => {
  for (const intent of ["decline", "unknown", "needs_info", "out_of_office", null]) {
    const { state, service } = serviceFixture({
      existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "hold" }
    });
    const reply = { id: "reply-a", artistId: "artist-a", recipientId: "recipient-a", opportunityId: "opp-a",
      analyzedAt: new Date(), termsAppliedAt: null, intent, proposedFeeMinor: 45000, proposedCurrency: "USD",
      recipient: { prospect: { name: "Example Room" } } };
    state.replies.push(reply);
    const args = ["artist-a", reply.id, "owner", "operator-a"];
    await assert.rejects(service.applyTerms(...args), /Review this reply/);
    assert.equal(reply.termsAppliedAt, null);
    reply.termsAppliedAt = new Date();
    await assert.rejects(service.prepareConfirmation(...args), /Review this reply/);
    assert.equal(state.approvals.length, 0);
    assert.equal(state.opportunities[0].stage, "hold");
    assert.notEqual(state.opportunities[0].proposedFeeMinor, 45000);
  }
});


test("a newer review or pass for this opportunity blocks actions on the old offer only", async () => {
  for (const intent of ["unknown", "decline"]) {
    const { state, service } = serviceFixture({ existingOpportunity: { id: "opp-a", artistId: "artist-a", stage: "hold" } });
    const offer = { id: "reply-a", artistId: "artist-a", recipientId: "recipient-a", opportunityId: "opp-a",
      receivedAt: new Date("2027-01-04"), analyzedAt: new Date(), termsAppliedAt: null, intent: "offer",
      proposedDate: new Date("2027-03-19T12:00:00Z"), recipient: { prospect: { name: "Example Room" } } };
    const later = { ...offer, id: "reply-b", intent, receivedAt: new Date("2027-01-06") };
    state.replies.push(offer, later);
    const args = ["artist-a", offer.id, "owner", "operator-a"];
    await assert.rejects(service.applyTerms(...args), /latest replies/);
    await assert.rejects(service.placeHold("artist-a", offer.id, { date: "2027-03-19", expiresOn: "2027-03-05" }, "owner", "operator-a"), /latest replies/);
    offer.termsAppliedAt = new Date();
    await assert.rejects(service.prepareConfirmation(...args), /latest replies/);
    assert.equal(state.approvals.length, 0);
    offer.termsAppliedAt = null;
    later.artistId = "another-artist";
    state.replies.push({ ...later, artistId: "artist-a", opportunityId: "another-opportunity" });
    assert.ok((await service.applyTerms(...args)).termsAppliedAt);
  }
});

test("new-act passes and withdrawn or unaccepted holds cannot populate actionable booking facts", () => {
  for (const [text, intent, reason] of [
    ["We are not booking any new acts this year.", "decline", /passed/i],
    ["Sorry, we aren't booking new artists this season.", "decline", /passed/i],
    ["We're not booking new acts. You still have the March 19 hold.", "unknown", /before closing/i],
    ["We aren't taking new bands, but could offer you $500 on March 19.", "unknown", /before closing/i],
    ["We can no longer offer you a hold on March 12.", "unknown", /hold/i],
    ["We have withdrawn your first hold on March 12.", "unknown", /hold/i],
    ["We can give you a first hold on March 12.", "unknown", /proposed first hold/i],
    ["We could offer you second hold on March 12 if interested.", "unknown", /proposed second hold/i],
    ["We can offer you first hold on March 12 at $400.", "unknown", /check.*terms/i]
  ]) {
    const { data } = repliesMod.rulesReplyAnalysis({ bodyText: text, fromEmail: "buyer@example.test",
      subject: "Opening slot", receivedAt: "2027-01-11T16:00:00Z" }, { bandName: "Example Band" });
    assert.equal(data.intent, intent, text);
    assert.match(data.recommendedNextAction, reason, text);
    assert.deepEqual(repliesMod.replyOfferedDates(data), [], text);
    assert.equal(data.proposedFeeMinor, null, text);
    assert.equal(data.suggestedReplyBody, null, text);
    assert.equal(data.evidence.some(f => f?.venueHolds || f?.confirmedVenueDates), false, text);
  }
});

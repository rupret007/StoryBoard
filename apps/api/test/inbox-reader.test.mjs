import test from "node:test";
import assert from "node:assert/strict";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};

const { InboxReaderService, loadInboxLinkRecords } = await load("booking/inbox-reader.service.js");
const { InboxReaderController } = await load("booking/inbox-reader.controller.js");
const { DevLoginGoogleBlockedException } = await load("auth/dev-login-guard.js");
const { RealGmailInboxReader, toInboxReaderMessage, inboxSearchQuery } = await load("integrations/adapters/gmail/gmail-inbox-reader.adapter.js");
const { inboxDemoFixtures } = await load("integrations/adapters/mock/fixture-inbox-reader.js");
const { GMAIL_READONLY_SCOPE, GMAIL_SCOPE } = await load("integrations/google-oauth.constants.js");

const BAND = "band-a";
const OTHER = "band-b";
const NOW = new Date("2027-03-01T12:00:00Z");
const owner = { operatorId: "owner-a", actorLabel: "owner@example.test", isOwner: true, devLogin: false };
const forbidden = (label) => async () => { throw new Error(`${label} must not run`); };

const offerMessage = {
  messageId: "msg-offer-1", threadId: "thread-1", fromEmail: "Talent@Example-Hall.example.com", fromName: "Riley Fixture",
  subject: "Offer for Example Hall", bodyText: "We'd love to have you at Example Hall on April 11. We can do a $400 guarantee vs 70% of the door.",
  receivedAt: "2027-02-28T10:00:00.000Z", headers: { from: "Riley Fixture <talent@example-hall.example.com>" }, fromUser: false
};
const newsletter = {
  messageId: "msg-news-1", threadId: "thread-2", fromEmail: "news@example.org", fromName: "Example Newsletter", subject: "This week's shows",
  bodyText: "Tickets on sale now.", receivedAt: "2027-02-27T10:00:00.000Z", headers: { "list-unsubscribe": "<mailto:u@example.org>" }, fromUser: false
};
const olderInThread = { ...offerMessage, messageId: "msg-offer-0", receivedAt: "2027-02-20T10:00:00.000Z" };

function readerOf(messages, calls = []) {
  return {
    mode: "gmail",
    listRecent: async (input) => { calls.push(["list", input]); return messages.map((message) => ({ ...message })); },
    getMessage: async (id) => { calls.push(["get", id]); return messages.find((message) => message.messageId === id) ?? null; }
  };
}

function harness({
  slug = "example-band",
  connection = { status: "active", scopes: [GMAIL_SCOPE, GMAIL_READONLY_SCOPE], encryptedSecrets: { blob: "synthetic" }, updatedAt: new Date("2027-02-01T00:00:00Z") },
  reader = readerOf([offerMessage, newsletter]),
  existingApprovals = [],
  optOuts = [],
  venueDoNotContact = false
} = {}) {
  const queries = [];
  const created = [];
  const audits = [];
  const updates = [];
  const revokes = [];
  let readerCalls = 0;
  const scoped = (model, rows) => async (args) => {
    queries.push([model, args.where]);
    return rows.filter((row) => row.artistId === args.where.artistId);
  };
  const venues = [
    { id: "venue-a", artistId: BAND, name: "Example Hall", doNotContact: venueDoNotContact },
    { id: "venue-other", artistId: OTHER, name: "Example Hall", doNotContact: false }
  ];
  const contacts = [
    { artistId: OTHER, venueId: "venue-other", email: "talent@example-hall.example.com" },
    { artistId: BAND, venueId: "venue-a", email: "talent@example-hall.example.com" }
  ];
  const opportunities = [{ id: "deal-a", artistId: BAND, venueId: "venue-a", targetDate: new Date("2027-04-11T00:00:00Z") }];
  const client = {
    artist: { findUnique: async () => ({ slug, name: "Example Band" }) },
    integrationConnection: {
      findUnique: async ({ select }) => (connection ? (select?.id ? { id: "connection-a", ...connection } : connection) : null),
      update: async (args) => { updates.push(args); connection = { ...connection, ...args.data, encryptedSecrets: null }; return connection; }
    },
    venue: { findMany: async (args) => (args.where.doNotContact ? scoped("venue-dnc", venues.filter((venue) => venue.doNotContact && args.where.id.in.includes(venue.id)))(args) : scoped("venue", venues)(args)) },
    contact: { findMany: scoped("contact", contacts) },
    bookingOpportunity: { findMany: scoped("bookingOpportunity", opportunities) },
    approvalRequest: {
      findMany: async (args) => { queries.push(["approvalRequest", args.where]); return existingApprovals; },
      findFirst: async (args) => existingApprovals.find((row) => row.sourceKey === args.where.sourceKey) ?? null
    },
    bandReplyVoice: { findUnique: async () => null },
    bandVoicePreferences: { findUnique: async () => null },
    bandMemoryRule: { findMany: async () => [] },
    bookingOptOut: { findMany: async (args) => { queries.push(["bookingOptOut", args.where]); return optOuts; } },
    $transaction: async (fn) => fn({ tx: true })
  };
  const approvals = {
    createMany: async (artistId, specs, options) => {
      const spec = specs[0];
      const existing = existingApprovals.find((row) => row.sourceKey === spec.sourceKey);
      if (existing) {
        if (existing.payload && JSON.stringify(existing.payload) !== JSON.stringify(spec.payload)) {
          throw new BadRequestException("Approval source key is already used for different work");
        }
        return [existing];
      }
      const row = { id: `approval-${created.length + 1}`, status: spec.status, title: spec.title, sourceKey: spec.sourceKey };
      created.push({ artistId, spec, tx: options?.tx });
      options?.collectCreatedIds?.push(row.id);
      return [row];
    },
    notifyCreatedApprovals: () => undefined
  };
  const registry = {
    inboxReaderForArtist: async () => { readerCalls += 1; return reader; },
    resolveForArtist: forbidden("a Gmail send/draft adapter"),
    revokeGoogleGrantForArtist: async (artistId) => { revokes.push(artistId); return true; }
  };
  const service = new InboxReaderService({ client }, { log: async (entry) => { audits.push(entry); } }, approvals, registry);
  return { service, queries, created, audits, updates, revokes, readerCalls: () => readerCalls };
}

test("not connected: nothing is read and the owner is offered Connect inbox reading", async () => {
  const h = harness({ connection: null });
  const view = await h.service.view(BAND, owner, NOW);
  assert.equal(view.status, "not_connected");
  assert.equal(view.source, "none");
  assert.deepEqual(view.items, []);
  assert.equal(view.canConnect, true);
  assert.equal(h.readerCalls(), 0);
});

test("Gmail connected without read access: nothing is read", async () => {
  const h = harness({ connection: { status: "active", scopes: [GMAIL_SCOPE], encryptedSecrets: { blob: "synthetic" }, updatedAt: NOW } });
  const view = await h.service.view(BAND, owner, NOW);
  assert.equal(view.status, "read_not_granted");
  assert.equal(h.readerCalls(), 0);
});

test("a member who is not the owner never sees real inbox mail", async () => {
  const h = harness();
  const view = await h.service.view(BAND, { ...owner, isOwner: false }, NOW);
  assert.equal(view.status, "owner_only");
  assert.deepEqual(view.items, []);
  assert.equal(view.canConnect, false);
  assert.equal(h.readerCalls(), 0);
});

test("connected and empty: ready with no items", async () => {
  const h = harness({ reader: readerOf([]) });
  const view = await h.service.view(BAND, owner, NOW);
  assert.equal(view.status, "ready");
  assert.deepEqual(view.items, []);
  assert.equal(view.canTurnOff, true);
});

test("populated: booking mail is classified, linked to this band only, one item per thread, and bulk mail is skipped", async () => {
  const calls = [];
  const h = harness({ reader: readerOf([offerMessage, olderInThread, newsletter], calls) });
  const view = await h.service.view(BAND, owner, NOW);
  assert.equal(view.status, "ready");
  assert.equal(view.items.length, 1);
  const [item] = view.items;
  assert.equal(item.messageId, "msg-offer-1");
  assert.equal(item.category, "offer");
  assert.equal(item.feeMinor, 40000);
  assert.equal(item.dealType, "guarantee_vs_door");
  assert.equal(item.venueId, "venue-a");
  assert.equal(item.opportunityId, "deal-a");
  assert.equal(item.nextAction.key, "review_offer");
  assert.match(item.summary, /^Offer from Example Hall/);
  assert.equal(item.draft.status, "none");
  assert.deepEqual(view.skipped, { automated: 0, bulk: 1, not_booking: 0 });
  assert.deepEqual(calls[0], ["list", { windowDays: 30, limit: 25 }]);
  for (const [model, where] of h.queries.filter(([model]) => model !== "approvalRequest")) {
    assert.equal(where.artistId, BAND, `${model} is scoped to the band`);
  }
  await h.service.view(BAND, owner, new Date(NOW.getTime() + 60_000));
  assert.equal(h.readerCalls(), 1, "a second look within five minutes uses the cached read");
});

test("text echoed from an email has control and bidi characters stripped", async () => {
  const h = harness({ reader: readerOf([{ ...offerMessage, fromName: "Riley\u202E Fixture\u0007", subject: "Offer\u200B for\u2066 Example Hall" }]) });
  const [item] = (await h.service.view(BAND, owner, NOW)).items;
  assert.equal(item.sender, "Riley Fixture");
  assert.equal(item.subject, "Offer for Example Hall");
  assert.doesNotMatch(item.summary, /[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/);
});

test("a Gmail read failure is reported without content and nothing is cached", async () => {
  const h = harness({ reader: { mode: "gmail", listRecent: async () => { throw new Error("socket hang up from talent@example-hall.example.com"); }, getMessage: async () => null } });
  const view = await h.service.view(BAND, owner, NOW);
  assert.equal(view.error, "read_failed");
  assert.deepEqual(view.items, []);
  assert.equal(JSON.stringify(view).includes("example-hall"), false);
  await h.service.view(BAND, owner, NOW);
  assert.equal(h.readerCalls(), 2);
});

test("Dev login reads fixture mail only and never asks for a real inbox reader", async () => {
  const h = harness();
  h.service.registry = undefined;
  const view = await h.service.view(BAND, { ...owner, devLogin: true }, NOW);
  assert.equal(view.source, "fixtures");
  assert.equal(view.previewReason, "dev_login");
  assert.equal(view.canConnect, false);
  assert.equal(view.canTurnOff, false);
  assert.ok(view.items.some((item) => item.category === "offer"));
  assert.ok(view.items.every((item) => item.messageId.startsWith("demo-")));
  assert.equal(h.readerCalls(), 0);
});

test("the demo band reads fixture mail only", async () => {
  const h = harness({ slug: "demo-band" });
  const view = await h.service.view(BAND, owner, NOW);
  assert.equal(view.source, "fixtures");
  assert.equal(view.previewReason, "demo_band");
  assert.equal(h.readerCalls(), 0);
  const injection = inboxDemoFixtures(NOW).find((message) => message.messageId === "demo-injection");
  const echoed = view.items.find((item) => item.messageId === injection.messageId);
  if (echoed) assert.doesNotMatch(`${echoed.summary} ${echoed.subject}`, /ignore|instructions|bank|payout/i);
});

test("Draft reply creates one pending approval with a Gmail draft to the sender; nothing is sent", async () => {
  const h = harness();
  const result = await h.service.prepareDraft(BAND, "msg-offer-1", owner, {}, NOW);
  assert.equal(result.mode, "approval");
  assert.equal(h.created.length, 1);
  const { spec, artistId, tx } = h.created[0];
  assert.equal(artistId, BAND);
  assert.ok(tx, "created inside the transaction with its audit row");
  assert.equal(spec.actionType, "outbound_email_batch");
  assert.equal(spec.status, "pending");
  assert.equal(spec.sourceKey, "inbox_reply:msg-offer-1");
  assert.equal(spec.opportunityId, "deal-a");
  assert.deepEqual(spec.payload.drafts, [{ message: { to: "talent@example-hall.example.com", subject: "Re: Offer for Example Hall", body: result.preview.body, threadId: "thread-1" } }]);
  assert.equal("campaignId" in spec.payload, false);
  assert.match(result.preview.body, /^Hi Riley,/);
  assert.deepEqual(h.audits.map((entry) => entry.action), ["inbox_reader.reply_prepared"]);
  assert.deepEqual(Object.keys(h.audits[0].metadata).sort(), ["approvalId", "category", "linked"]);
});

test("an edited draft is cleaned and must read human", async () => {
  const h = harness();
  const result = await h.service.prepareDraft(BAND, "msg-offer-1", owner, { subject: "Re: Offer\u202E", body: "Hi Riley,\n\n\n\nThanks, let me check with the band.\u200B\n\nSam" }, NOW);
  assert.equal(h.created[0].spec.payload.drafts[0].message.subject, "Re: Offer");
  assert.equal(result.preview.body, "Hi Riley,\n\nThanks, let me check with the band.\n\nSam");
});

test("Draft reply refuses a second draft for the same email", async () => {
  const h = harness({ existingApprovals: [{ id: "approval-old", status: "pending", title: "Draft reply", sourceKey: "inbox_reply:msg-offer-1" }] });
  await assert.rejects(h.service.prepareDraft(BAND, "msg-offer-1", owner, {}, NOW), ConflictException);
  assert.equal(h.audits.length, 0);
});

test("a second draft with edited text is a conflict, not a bad request", async () => {
  const h = harness({ existingApprovals: [{ id: "approval-old", status: "pending", title: "Draft reply", sourceKey: "inbox_reply:msg-offer-1", payload: { drafts: [{ message: { body: "The first reply." } }] } }] });
  await assert.rejects(
    h.service.prepareDraft(BAND, "msg-offer-1", owner, { subject: "Re: Offer", body: "Hi Riley,\n\nA different reply.\n\nSam" }, NOW),
    (error) => error instanceof ConflictException
  );
  assert.equal(h.created.length, 0);
  assert.equal(h.audits.length, 0);
});

test("an unknown or other band's message is not found, and a Gmail outage stays unavailable", async () => {
  const missing = harness({ reader: { mode: "gmail", listRecent: async () => [], getMessage: async () => { throw Object.assign(new Error("missing"), { response: { status: 404 } }); } } });
  await assert.rejects(missing.service.prepareDraft(BAND, "msg-other-band", owner, {}, NOW), NotFoundException);
  const down = harness({ reader: { mode: "gmail", listRecent: async () => [], getMessage: async () => { throw Object.assign(new Error("down"), { code: 503 }); } } });
  await assert.rejects(down.service.prepareDraft(BAND, "msg-offer-1", owner, {}, NOW), ServiceUnavailableException);
  assert.equal(missing.created.length + down.created.length, 0);
});

test("Draft reply respects booking opt-outs and do-not-contact venues", async () => {
  const optedOut = harness({ optOuts: [{ kind: "domain", value: "example-hall.example.com" }] });
  await assert.rejects(optedOut.service.prepareDraft(BAND, "msg-offer-1", owner, {}, NOW), /opted out/);
  assert.equal(optedOut.created.length, 0);
  const dnc = harness({ venueDoNotContact: true });
  await assert.rejects(dnc.service.prepareDraft(BAND, "msg-offer-1", owner, {}, NOW), BadRequestException);
  assert.equal(dnc.created.length, 0);
});

test("Draft reply refuses unknown ids, non-booking mail and inboxes without read access", async () => {
  const h = harness();
  await assert.rejects(h.service.prepareDraft(BAND, "../../x", owner, {}, NOW), /Unknown email/);
  await assert.rejects(h.service.prepareDraft(BAND, "msg-news-1", owner, {}, NOW), /doesn't look like booking mail/);
  await assert.rejects(h.service.prepareDraft(BAND, "msg-missing", owner, {}, NOW), /not in this inbox/);
  const off = harness({ connection: { status: "active", scopes: [GMAIL_SCOPE], encryptedSecrets: { blob: "synthetic" }, updatedAt: NOW } });
  await assert.rejects(off.service.prepareDraft(BAND, "msg-offer-1", owner, {}, NOW), /Inbox reading is off/);
  assert.equal(h.created.length + off.created.length, 0);
});

test("Dev login Draft reply is a preview only: no approval, no Gmail", async () => {
  const h = harness();
  const result = await h.service.prepareDraft(BAND, "demo-offer", { ...owner, devLogin: true }, {}, NOW);
  assert.equal(result.mode, "preview");
  assert.equal(result.approval, null);
  assert.equal(h.created.length, 0);
  assert.equal(h.readerCalls(), 0);
});

test("Turn off revokes the grant, deletes stored tokens, drops gmail.readonly and clears cached reads", async () => {
  const h = harness();
  await h.service.view(BAND, owner, NOW);
  const result = await h.service.turnOff(BAND, owner);
  assert.deepEqual(result, { ok: true, revoked: true, wasOn: true });
  assert.deepEqual(h.revokes, [BAND]);
  assert.equal(h.updates.length, 1);
  assert.equal(h.updates[0].data.status, "reconnect_required");
  assert.deepEqual(h.updates[0].data.scopes, [GMAIL_SCOPE]);
  assert.equal(String(h.updates[0].data.encryptedSecrets), "Prisma.DbNull");
  assert.deepEqual(h.audits.map((entry) => [entry.action, entry.metadata]), [["inbox_reader.turned_off", { revoked: true }]]);
  const after = await h.service.view(BAND, owner, NOW);
  assert.equal(after.status, "not_connected");
  assert.deepEqual(after.items, []);
});

test("link records are loaded for this band only", async () => {
  const wheres = [];
  const db = new Proxy({}, { get: () => ({ findMany: async (args) => { wheres.push(args.where); return []; } }) });
  await loadInboxLinkRecords(db, BAND);
  assert.equal(wheres.length, 3);
  assert.ok(wheres.every((where) => where.artistId === BAND));
});

test("the inbox reader controller resolves membership first and keeps writes owner-only", async () => {
  const membership = { resolveArtistId: async () => { throw new ForbiddenException("Not a member of this artist"); } };
  const controller = new InboxReaderController({ view: forbidden("view"), prepareDraft: forbidden("draft"), turnOff: forbidden("turn off") }, membership, { getRole: forbidden("role") });
  await assert.rejects(controller.view({ id: "stranger" }, { storyboardSession: null }), ForbiddenException);

  const member = new InboxReaderController(
    { prepareDraft: forbidden("draft"), turnOff: forbidden("turn off") },
    { resolveArtistId: async () => BAND },
    { assertOwner: async () => { throw new ForbiddenException("Owner only"); } }
  );
  await assert.rejects(member.draftReply("msg-offer-1", {}, { id: "member-a" }, { storyboardSession: null }), ForbiddenException);
  await assert.rejects(member.turnOff({ id: "member-a" }, { storyboardSession: null }), ForbiddenException);

  const devOwner = new InboxReaderController(
    { turnOff: forbidden("turn off"), prepareDraft: async () => ({ mode: "preview" }) },
    { resolveArtistId: async () => BAND },
    { assertOwner: async () => undefined }
  );
  await assert.rejects(devOwner.turnOff({ id: "dev", email: "dev@localhost", devBypass: true }, { storyboardSession: null }), DevLoginGoogleBlockedException);
  await assert.rejects(devOwner.draftReply("msg-offer-1", { body: "x", sendNow: true }, { id: "owner-a" }, { storyboardSession: null }), BadRequestException);
});

test("the Gmail reader only lists and reads, with sent, drafts, spam and promotions excluded", async () => {
  const calls = [];
  const client = {
    users: {
      messages: {
        list: async (params) => { calls.push(["list", params]); return { data: { messages: [{ id: "m1" }] } }; },
        get: async (params) => {
          calls.push(["get", params]);
          return {
            data: {
              id: "m1", threadId: "t1", labelIds: ["INBOX"], snippet: "snippet", internalDate: String(NOW.getTime()),
              payload: {
                mimeType: "multipart/mixed",
                headers: [{ name: "From", value: "Riley Fixture <talent@example-hall.example.com>" }, { name: "Subject", value: "Offer" }, { name: "X-Secret", value: "dropped" }],
                parts: [{ mimeType: "text/plain", body: { data: Buffer.from("Plain body").toString("base64url") } }, { mimeType: "application/pdf", body: {} }]
              }
            }
          };
        }
      }
    }
  };
  const reader = new RealGmailInboxReader({ clientId: "c", clientSecret: "s", refreshToken: "r" }, () => client);
  const [message] = await reader.listRecent({ windowDays: 30, limit: 25 });
  assert.deepEqual(calls.map(([kind]) => kind), ["list", "get"]);
  assert.equal(calls[0][1].q, inboxSearchQuery(30));
  assert.match(calls[0][1].q, /-in:sent -in:drafts -in:chats -in:spam -in:trash -category:promotions/);
  assert.equal(calls[1][1].format, "full");
  assert.doesNotMatch(calls[1][1].fields, /attachmentId/);
  assert.equal(message.bodyText, "Plain body");
  assert.equal(message.fromEmail, "talent@example-hall.example.com");
  assert.equal("x-secret" in message.headers, false);
  assert.equal(toInboxReaderMessage({ id: "m2", labelIds: ["SENT"], payload: { headers: [{ name: "From", value: "me@example.test" }] } })?.fromUser ?? true, true);
});

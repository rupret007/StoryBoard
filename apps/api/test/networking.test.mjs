import { isolatedGuardrails } from "./guardrail-store.mjs";
import { boundFixture, decisionFixture, reviewed } from "./helpers/approval-review.mjs";
import "reflect-metadata";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";

const require = createRequire(import.meta.url);
const { AuthService } = require("../dist/auth/auth.service.js");
const { SignupPolicyService } = require("../dist/auth/signup-policy.service.js");
const { MembershipService } = require("../dist/auth/membership.service.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
const { SessionAuthGuard } = require("../dist/auth/session-auth.guard.js");
const { signSessionPayload } = require("../dist/auth/session-cookie.js");
const { NetworkingController } = require("../dist/networking/networking.controller.js");
const { NetworkingService } = require("../dist/networking/networking.service.js");
const { PrismaService } = require("../dist/prisma/prisma.service.js");

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

test("booking pitches still apply the compliance footer on their own path", () => {
  const agent = readFileSync(join(root, "apps/api/src/booking-agent/booking-agent.service.ts"), "utf8");
  const first = readFileSync(join(root, "apps/api/src/booking-agent/first-pitch-approval.ts"), "utf8");
  assert.match(agent, /withComplianceHooks/);
  assert.doesNotMatch(agent, /networkDraftNeedsComplianceFooter/);
  assert.doesNotMatch(first, /networkDraftNeedsComplianceFooter/);
});

test("same-band migration installs before-write triggers and the send snapshot", () => {
  const sql = readFileSync(join(root, "prisma/migrations/20261214190000_networking_same_band/migration.sql"), "utf8");
  for (const name of ["network_connection_same_band", "network_connection_venue_same_band", "network_touch_same_band", "network_ledger_same_band"]) {
    assert.match(sql, new RegExp(`CREATE TRIGGER ${name}`));
  }
  assert.match(sql, /BEFORE INSERT OR UPDATE/);
  assert.match(sql, /RAISE EXCEPTION/);
  assert.match(sql, /"sentAt"/);
  assert.match(sql, /"sentTo"/);
  assert.doesNotMatch(sql, /20261214180000/);
});

test("parent-side migration refuses a band change under linked networking rows", () => {
  const sql = readFileSync(join(root, "prisma/migrations/20261214200000_networking_parent_same_band/migration.sql"), "utf8");
  for (const name of ["network_connection_artist_immutable", "network_contact_artist_guard", "network_venue_artist_guard", "network_approval_artist_guard"]) {
    assert.match(sql, new RegExp(`CREATE TRIGGER ${name}`));
  }
  assert.match(sql, /BEFORE UPDATE OF "artistId"/);
  assert.match(sql, /RAISE EXCEPTION/);
});

const active = "band-a";
const other = "band-b";
const operatorId = "operator-1";

function memory() {
  let n = 0;
  const id = () => `id-${++n}`;
  const connections = [];
  const links = [];
  const touches = [];
  const ledger = [];
  const contacts = [
    { id: "contact-a", artistId: active, fullName: "Booker", email: "booker@example.com" },
    { id: "contact-b", artistId: other, fullName: "Other", email: "other@example.com" },
    { id: "contact-out", artistId: active, fullName: "Opt Out", email: "optout@example.com" }
  ];
  const venues = [
    { id: "venue-a", artistId: active, name: "Tower Theatre", city: "Oklahoma City", doNotContact: false, relationshipTier: null },
    { id: "venue-dnc", artistId: active, name: "Closed Room", city: "Oklahoma City", doNotContact: true, relationshipTier: null },
    { id: "venue-b", artistId: other, name: "Other Room", city: "Dallas", doNotContact: false, relationshipTier: null }
  ];
  const optOuts = [{ id: "opt-1", artistId: active, kind: "email", value: "optout@example.com", source: "manual" }];
  const audits = [];
  const approvals = [];
  const deliveries = [];
  const manualReports = [];
  const pitches = [];
  const prospects = [];
  const artist = { id: active, name: "Rad Dad" };
  const profile = { artistId: active, genres: ["punk"] };

  const match = (row, where) => {
    if (!where) return true;
    if (where.NOT && match(row, where.NOT)) return false;
    for (const [key, expected] of Object.entries(where)) {
      if (key === "NOT") continue;
      if (expected && typeof expected === "object" && !(expected instanceof Date)) {
        if ("in" in expected && !expected.in.includes(row[key])) return false;
        else if ("not" in expected && row[key] === expected.not) return false;
        else if ("gt" in expected && !(row[key] > expected.gt)) return false;
        else if ("gte" in expected && !(row[key] >= expected.gte)) return false;
        else if ("lte" in expected && !(row[key] <= expected.lte)) return false;
        else if (!("in" in expected) && !("not" in expected) && !("gt" in expected) && !("gte" in expected) && !("lte" in expected)) {
          if (row[key] == null || !match(row[key], expected)) return false;
        }
      } else if (row[key] !== expected) return false;
    }
    return true;
  };

  const presentConnection = (row) => ({
    ...row,
    contact: contacts.find((contact) => contact.id === row.contactId) ?? null,
    venues: links.filter((link) => link.connectionId === row.id).map((link) => ({
      ...link, venue: venues.find((venue) => venue.id === link.venueId) ?? null
    })),
    introducedBy: (() => {
      const intro = connections.find((item) => item.id === row.introducedById);
      return intro ? { id: intro.id, name: intro.name, artistId: intro.artistId } : null;
    })(),
    introduced: connections.filter((item) => item.introducedById === row.id).map((item) => ({ id: item.id, name: item.name, kind: item.kind }))
  });
  const presentTouch = (row) => ({
    ...row,
    approvalRequest: approvals.find((approval) => approval.id === row.approvalRequestId) ?? null
  });

  const client = {
    networkConnection: {
      count: async ({ where }) => connections.filter((row) => match(row, where)).length,
      findMany: async ({ where }) => connections.filter((row) => match(row, where)).map(presentConnection),
      findFirst: async ({ where }) => {
        const row = connections.find((item) => match(item, where));
        return row ? presentConnection(row) : null;
      },
      findUnique: async ({ where }) => {
        const key = where.artistId_kind_nameKey;
        const row = key
          ? connections.find((item) => item.artistId === key.artistId && item.kind === key.kind && item.nameKey === key.nameKey)
          : connections.find((item) => item.id === where.id);
        return row ? { id: row.id, status: row.status, nameKey: row.nameKey } : null;
      },
      create: async ({ data }) => {
        const row = { id: id(), createdAt: new Date(), updatedAt: new Date(), doNotContact: false, doNotContactReason: null, doNotContactAt: null, sceneRole: null, contactId: null, homeCity: null, genres: [], reach: null, link: null, introducedById: null, introducedByNote: null, notes: null, sourceMetadata: null, ...data };
        connections.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = connections.find((item) => item.id === where.id);
        if (data.contact?.connect) row.contactId = data.contact.connect.id;
        if (data.contact?.disconnect) row.contactId = null;
        if (data.introducedBy?.connect) row.introducedById = data.introducedBy.connect.id;
        if (data.introducedBy?.disconnect) row.introducedById = null;
        const { contact, introducedBy, ...rest } = data;
        void contact; void introducedBy;
        Object.assign(row, rest, { updatedAt: new Date() });
        return row;
      }
    },
    networkConnectionVenue: {
      deleteMany: async ({ where }) => {
        const before = links.length;
        for (let index = links.length - 1; index >= 0; index -= 1) if (links[index].connectionId === where.connectionId) links.splice(index, 1);
        return { count: before - links.length };
      },
      createMany: async ({ data }) => { links.push(...data.map((row) => ({ ...row, lastSeenOn: row.lastSeenOn ?? null, createdAt: new Date() }))); return { count: data.length }; },
      upsert: async ({ where, create, update }) => {
        const key = where.connectionId_venueId;
        let row = links.find((link) => link.connectionId === key.connectionId && link.venueId === key.venueId);
        if (!row) { row = { ...create, createdAt: new Date() }; links.push(row); }
        else Object.assign(row, update);
        return row;
      }
    },
    networkTouch: {
      findMany: async ({ where }) => touches.filter((row) => match(row, where)).map(presentTouch),
      findFirst: async ({ where }) => {
        const row = touches.find((item) => match(item, where));
        if (!row) return null;
        const connection = connections.find((item) => item.id === row.connectionId);
        const contact = contacts.find((item) => item.id === connection?.contactId) ?? null;
        return { ...presentTouch(row), connection: { contact } };
      },
      create: async ({ data }) => {
        const row = { id: id(), createdAt: new Date(), ask: null, approvalRequestId: null, sentAt: null, sentTo: null, outcome: null, reopensSequence: false, ...data };
        touches.push(row);
        return row;
      },
      updateMany: async ({ where, data }) => {
        const row = touches.find((item) => {
          const connection = connections.find(c => c.id === item.connectionId);
          return match({ ...presentTouch(item), connection: connection && presentConnection(connection) }, where);
        });
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      update: async ({ where, data }) => {
        const row = touches.find((item) => item.id === where.id);
        Object.assign(row, data);
        return row;
      }
    },
    networkLedgerEntry: {
      findMany: async ({ where }) => ledger.filter((row) => match(row, where)),
      findFirst: async ({ where }) => ledger.find((row) => match(row, where)) ?? null,
      create: async ({ data }) => { const row = { id: id(), settledOn: null, ...data }; ledger.push(row); return row; },
      update: async ({ where, data }) => { const row = ledger.find((item) => item.id === where.id); Object.assign(row, data); return row; }
    },
    contact: {
      findMany: async ({ where }) => contacts.filter((row) => match(row, where)),
      findFirst: async ({ where }) => contacts.find((row) => match(row, where)) ?? null,
      create: async ({ data }) => { const row = { id: id(), ...data }; contacts.push(row); contactCreates.push(row); return row; }
    },
    venue: {
      findMany: async ({ where }) => venues.filter((row) => match(row, where)),
      findFirst: async ({ where }) => venues.find((row) => match(row, where)) ?? null
    },
    bookingMarketSprint: { findMany: async () => [] },
    bookingOpportunity: { findMany: async () => [] },
    bookingCampaignRecipient: { findMany: async () => manualReports },
    bookingCampaignDelivery: { findMany: async () => deliveries },
    bookingAgentAction: { findMany: async () => pitches },
    approvalRequest: { findMany: async ({ where }) => approvals.filter((row) => match(row, where)) },
    bookingOptOut: {
      findMany: async ({ where }) => optOuts.filter((row) => match(row, where)),
      upsert: async ({ where, create }) => {
        const key = where.artistId_kind_value;
        let row = optOuts.find((item) => item.artistId === key.artistId && item.kind === key.kind && item.value === key.value);
        if (!row) { row = { id: id(), ...create }; optOuts.push(row); }
        return row;
      }
    },
    bookingProspect: {
      findMany: async ({ where }) => prospects.filter((row) => match(row, where))
    },
    artist: { findFirst: async ({ where }) => where.id === artist.id ? artist : null },
    bandReplyVoice: { findUnique: async () => ({ signerName: "Jeff", signerOperatorId: operatorId }) },
    managerSettings: { findUnique: async () => null },
    artistBookingProfile: { findUnique: async () => profile },
    bandEvent: { findMany: async () => [] },
    auditEvent: { create: async ({ data }) => { audits.push(data); return data; } },
    operator: { findUnique: async () => ({ id: operatorId, email: "operator@example.com", name: "Operator" }) },
    artistMembership: {
      findMany: async ({ where }) => where.operatorId === operatorId && where.role === "owner" && role === "owner" ? [{ artistId: active }] : [],
      findFirst: async ({ where }) => where.artistId === active && where.operatorId === operatorId ? { operator: { name: "Jeff Sample" } } : null,
      findUnique: async ({ where }) => where.operatorId_artistId.artistId === active ? { role } : null
    },
    $transaction: async (fn) => fn(client)
  };
  const contactCreates = [];
  let role = "member";
  return { client, connections, touches, links, contacts, optOuts, audits, approvals, deliveries, manualReports, pitches, prospects, contactCreates, setRole: (next) => { role = next; } };
}

test("networking stays a draft, refuses the wrong band, and refreshes suggestions without creating contacts", async (t) => {
  const db = memory();
  const prepared = [];
  const approvals = {
    createMany: async (_artistId, specs, options) => {
      const spec = specs[0];
      const row = { id: `approval-${db.approvals.length + 1}`, status: "pending", ...spec, artistId: _artistId };
      db.approvals.push(row);
      prepared.push(spec);
      options?.collectCreatedIds?.push(row.id);
      return [row];
    },
    notifyCreatedApprovals() {}
  };
  const signingKey = randomBytes(32).toString("hex");
  const module = await Test.createTestingModule({
    controllers: [NetworkingController],
    providers: [
      AuthService, SignupPolicyService, MembershipService, RolePolicyService, SessionAuthGuard, NetworkingService,
      { provide: PrismaService, useValue: { client: db.client } },
      { provide: ConfigService, useValue: new ConfigService({
        SESSION_SECRET: signingKey,
        BOOKING_UNSUBSCRIBE_MAILTO: "unsubscribe@example.com",
        BOOKING_UNSUBSCRIBE_URL: "https://example.com/unsubscribe",
        BOOKING_POSTAL_ADDRESS: "1 Example St, Dallas TX"
      }) },
      { provide: require("../dist/approvals/approvals.service.js").ApprovalsService, useValue: approvals }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  t.after(() => app.close());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const timestamp = Date.now();
  const cookie = `sb_session=${signSessionPayload({
    v: 1, operatorId, currentArtistId: active, iat: timestamp, exp: timestamp + 60_000
  }, signingKey)}`;
  const headers = { cookie, "x-artist-id": active, "content-type": "application/json" };
  const call = (method, url, payload, extra = {}) => app.inject({ method, url, headers: { ...headers, ...extra }, ...(payload === undefined ? {} : { payload }) });

  assert.equal((await app.inject({ method: "GET", url: "/networking/connections" })).statusCode, 401);
  assert.equal((await call("GET", "/networking/connections", undefined, { "x-artist-id": other })).statusCode, 403);

  db.setRole("viewer");
  assert.equal((await call("GET", "/networking/connections")).statusCode, 200);
  assert.equal((await call("POST", "/networking/connections", { kind: "band", name: "Bad Genes" })).statusCode, 403);
  assert.equal((await call("PATCH", "/networking/connections/missing", { notes: "Hi" })).statusCode, 403);
  assert.equal((await call("POST", "/networking/connections/missing/prepare", {})).statusCode, 403);
  assert.equal((await call("POST", "/networking/touches/missing/mark-sent", {})).statusCode, 403);

  db.setRole("member");
  const created = await call("POST", "/networking/connections", { kind: "band", name: "Bad Genes", contactId: "contact-a", homeCity: "Oklahoma City" });
  assert.equal(created.statusCode, 201);
  const connection = created.json();
  assert.equal(connection.email, "booker@example.com");
  assert.equal(connection.nextStep.state, "starter");
  assert.equal((await call("POST", "/networking/connections", { kind: "band", name: "Cross Band", contactId: "contact-b" })).statusCode, 404);
  assert.equal((await call("POST", "/networking/connections", { kind: "band", name: "Other Band", venues: [{ venueId: "venue-b", relation: "played" }] })).statusCode, 404);

  const badAsk = await call("POST", `/networking/connections/${connection.id}/prepare`, { ask: "feature" });
  assert.equal(badAsk.statusCode, 400);
  assert.match(badAsk.body, /does not fit/);

  const before = [db.touches.length, prepared.length, db.audits.length];
  const stale = await call("POST", `/networking/connections/${connection.id}/prepare`, {
    ask: "co_bill", expectedRecipient: "booker+old@example.com"
  });
  assert.equal(stale.statusCode, 409);
  assert.match(stale.body, /recipient changed/i);
  assert.doesNotMatch(stale.body, /@/);
  assert.deepEqual([db.touches.length, prepared.length, db.audits.length], before);

  assert.equal(connection.draftFacts.signerName, "Jeff");
  const expectedIdentityKey = connection.draftFacts.identityKey;
  const previous = db.client.bandReplyVoice.findUnique;
  db.client.bandReplyVoice.findUnique = async () => ({ signerName: "Other", signerOperatorId: "removed" });
  const changedSigner = await call("POST", `/networking/connections/${connection.id}/prepare`, { expectedIdentityKey });
  assert.equal(changedSigner.statusCode, 409);
  db.client.bandReplyVoice.findUnique = previous;
  const unreviewed = await call("POST", `/networking/connections/${connection.id}/prepare`, {
    subject: "Hello", body: "I play in Rad Dad and would love to play a show with your band in the spring sometime.\n\nJeff"
  });
  assert.equal(unreviewed.statusCode, 409);
  const invalidSignature = await call("POST", `/networking/connections/${connection.id}/prepare`, {
    subject: "Hello", body: "I play in Rad Dad and would love to play a show with your band in the spring sometime.\n\nSam", expectedIdentityKey
  });
  assert.equal(invalidSignature.statusCode, 400);
  assert.match(invalidSignature.body, /signature/i);
  assert.deepEqual([db.touches.length, prepared.length, db.audits.length], before);
  const draft = await call("POST", `/networking/connections/${connection.id}/prepare`, {
    ask: "co_bill", expectedRecipient: connection.email
  });
  assert.equal(draft.statusCode, 201);
  const body = draft.json();
  assert.equal(prepared.length, 1);
  assert.deepEqual(Object.keys(prepared[0].payload).sort(), ["drafts", "networkIdentityKey"]);
  assert.equal(prepared[0].payload.networkIdentityKey, expectedIdentityKey);
  assert.equal(prepared[0].payload.campaign, undefined);
  assert.equal(prepared[0].payload.followUp, undefined);
  assert.equal(prepared[0].actionType, "outbound_email_batch");
  assert.equal(prepared[0].sourceKey, `network:${connection.id}:${db.touches.find((touch) => touch.connectionId === connection.id).id}`);
  assert.equal(db.touches.find((touch) => touch.connectionId === connection.id).approvalRequestId, body.approval.id);
  assert.ok(db.audits.some((audit) => audit.action === "network.starter_prepared" && audit.aggregateType === "NetworkConnection"));
  const again = await call("POST", `/networking/connections/${connection.id}/prepare`, {});
  assert.equal(again.statusCode, 409);
  assert.match(again.body, /Nothing was prepared/);
  assert.equal(body.preview.body.includes("Reply 'unsubscribe'"), false);
  assert.equal(body.preview.headers, undefined);
  assert.ok(Array.isArray(body.evidence));
  assert.match(body.preview.body, /into sharing a bill sometime/);
  assert.doesNotMatch(body.preview.body, /want to hop on it/);

  const twin = await call("POST", "/networking/connections", {
    kind: "scene", name: "Same Inbox", sceneRole: "blog", contact: { fullName: "Booker Alias", email: "booker+shows@example.com" }
  });
  assert.equal(twin.statusCode, 201);
  const overlapped = await call("POST", `/networking/connections/${twin.json().id}/prepare`, {});
  assert.equal(overlapped.statusCode, 409);
  assert.match(overlapped.body, /network_booking_overlap/);

  const touchId = db.touches.find((touch) => touch.connectionId === connection.id).id;
  const placeholder = "0".repeat(64);
  const future = await call("POST", `/networking/touches/${touchId}/mark-sent`, { reviewKey: placeholder, sentAt: new Date(Date.now() + 86_400_000).toISOString() });
  assert.equal(future.statusCode, 400);
  assert.equal((await call("POST", `/networking/touches/${touchId}/mark-sent`, { reviewKey: placeholder, sentAt: new Date(Date.now() + 3 * 60_000).toISOString() })).statusCode, 400);
  // Not executed yet: nothing to mark.
  assert.equal((await call("POST", `/networking/touches/${touchId}/mark-sent`, { reviewKey: placeholder })).statusCode, 409);
  db.approvals[0].status = "executed";
  db.touches.find((touch) => touch.id === touchId).createdAt = new Date(Date.now() - 3_600_000);
  db.approvals[0].executionAttemptedAt = new Date(Date.now() - 60_000);
  const path = `/networking/touches/${touchId}/mark-sent`;
  const { reviewKey } = (await call("GET", `/networking/touches/${touchId}/sent-review`)).json();
  for (const invalid of [{}, { sentAt: new Date().toISOString() }, { reviewKey: "invalid" }]) {
    assert.equal((await call("POST", path, invalid)).statusCode, 400);
  }
  assert.equal((await call("POST", path, { reviewKey: placeholder })).statusCode, 409);
  assert.equal(db.audits.some(a => a.action === "network.touch_marked_sent"), false);
  const early = await call("POST", path, { reviewKey, sentAt: new Date(Date.now() - 2 * 3_600_000).toISOString() });
  assert.equal(early.statusCode, 400);
  assert.match(early.body, /before the draft was prepared/);
  const beforeExecute = await call("POST", path, { reviewKey, sentAt: new Date(Date.now() - 30 * 60_000).toISOString() });
  assert.equal(beforeExecute.statusCode, 400);
  assert.match(beforeExecute.body, /before the draft was executed/);
  assert.equal(db.touches.find((touch) => touch.id === touchId).sentAt, null);
  // Executed but not marked sent: no new draft until the person confirms the send.
  const unmarked = await call("POST", `/networking/connections/${connection.id}/prepare`, {});
  assert.equal(unmarked.statusCode, 409);
  assert.match(unmarked.body, /Mark sent first/);
  assert.match(unmarked.body, /Nothing was prepared/);
  assert.equal(prepared.length, 1);
  // The recipient comes from the approved draft, not the contact as it is now.
  const contactA = db.contacts.find((contact) => contact.id === "contact-a");
  contactA.email = "changed@example.com";
  const reviewPath = `/networking/touches/${touchId}/sent-review`;
  const review = await call("GET", reviewPath);
  assert.equal(review.statusCode, 200);
  assert.equal(review.json().recipient, "booker@example.com");
  assert.equal(review.json().subject, body.preview.subject);
  assert.equal(review.json().currentEmail, "changed@example.com");
  assert.deepEqual(Object.keys(review.json()).sort(), ["currentEmail", "recipient", "reviewKey", "subject"]);
  assert.match(review.json().reviewKey, /^[0-9a-f]{64}$/);
  db.setRole("viewer");
  assert.equal((await call("GET", reviewPath)).statusCode, 403);
  db.setRole("member");
  assert.equal((await call("GET", reviewPath, undefined, { "x-artist-id": other })).statusCode, 403);
  contactA.email = "another@example.com";
  const changedAgain = await call("POST", `/networking/touches/${touchId}/mark-sent`, { reviewKey: review.json().reviewKey });
  assert.equal(changedAgain.statusCode, 409);
  contactA.email = "changed@example.com";
  const message = db.approvals[0].payload.drafts[0].message;
  message.subject = "Replaced subject";
  const staleReview = await call("POST", `/networking/touches/${touchId}/mark-sent`, { reviewKey: review.json().reviewKey });
  assert.equal(staleReview.statusCode, 409);
  assert.equal(db.touches.find((touch) => touch.id === touchId).sentAt, null);
  assert.equal(db.audits.some((audit) => audit.action === "network.touch_marked_sent"), false);
  message.subject = review.json().subject;
  // Inside the 2 minute clock tolerance: accepted, stored no later than now.
  const nearFuture = new Date(Date.now() + 60_000).toISOString();
  const marked = await call("POST", `/networking/touches/${touchId}/mark-sent`, { sentAt: nearFuture, reviewKey: review.json().reviewKey });
  contactA.email = "booker@example.com";
  assert.equal(marked.statusCode, 200);
  assert.equal(db.touches.find((touch) => touch.id === touchId).sentTo, "booker@example.com");
  assert.ok(db.touches.find((touch) => touch.id === touchId).sentAt.getTime() <= Date.now());
  assert.ok(db.audits.some((audit) => audit.action === "network.touch_marked_sent" && audit.metadata.sentTo === "booker@example.com"));
  const sentAt = db.touches.find((touch) => touch.id === touchId).sentAt;
  assert.equal((await call("GET", reviewPath)).statusCode, 409);
  const markedAgain = await call("POST", path, { reviewKey: review.json().reviewKey });
  assert.equal(markedAgain.statusCode, 200);
  assert.equal(db.touches.find((touch) => touch.id === touchId).sentAt, sentAt);
  assert.equal(db.audits.filter((audit) => audit.action === "network.touch_marked_sent").length, 1);

  const noted = await call("POST", "/networking/connections", {
    kind: "band", name: "Note Only", introducedByNote: "met at a party that nobody logged",
    contact: { fullName: "Note Only", email: "note@example.com" }
  });
  assert.equal(noted.statusCode, 201);
  const claimBody = "Hey,\n\nI'm Jeff, I play in Rad Dad around DFW. Sam said I should say hi. We've got a show at Tower Theatre soon and I saw you at Tower Theatre a while back, so I figured I'd say hi and see if you want to play together.\n\nJeff";
  const claimed = await call("POST", `/networking/connections/${noted.json().id}/prepare`, { ask: "hello", expectedIdentityKey, subject: "Note Only and Rad Dad", body: claimBody });
  assert.equal(claimed.statusCode, 400);
  assert.match(claimed.body, /claim the record doesn't support/);
  assert.match(claimed.body, /introducer/);
  assert.match(claimed.body, /slot or show/);
  assert.match(claimed.body, /played a room/);
  assert.match(claimed.body, /Nothing was prepared/);
  const notedDraft = await call("POST", `/networking/connections/${noted.json().id}/prepare`, {
    ask: "hello", expectedIdentityKey, subject: "Note Only and Rad Dad",
    body: "Hey,\n\nI'm Jeff, I play in Rad Dad around DFW. Figured I'd say hi since we're both around the local scene and it would be cool to cross paths at a show.\n\nJeff"
  });
  assert.equal(notedDraft.statusCode, 201);
  assert.doesNotMatch(notedDraft.json().preview.body, /met at a party/);
  assert.equal(notedDraft.json().preview.body.includes("Reply 'unsubscribe'"), false);

  const promoter = await call("POST", "/networking/connections", {
    kind: "promoter", name: "Local Promoter", contact: { fullName: "Local Promoter", email: "promo@example.com" }
  });
  assert.equal(promoter.statusCode, 201);
  const promoterDraft = await call("POST", `/networking/connections/${promoter.json().id}/prepare`, { ask: "hello" });
  assert.equal(promoterDraft.statusCode, 201);
  assert.match(promoterDraft.json().preview.body, /Reply 'unsubscribe'/);
  assert.ok(prepared.at(-1).payload.drafts[0].message.headers["List-Unsubscribe"]);

  const opted = await call("POST", "/networking/connections", { kind: "promoter", name: "Opted Promoter", contactId: "contact-out" });
  assert.equal(opted.statusCode, 201);
  const optedDraft = await call("POST", `/networking/connections/${opted.json().id}/prepare`, {});
  assert.equal(optedDraft.statusCode, 409);
  assert.match(optedDraft.body, /Nothing was prepared/);

  const blocked = await call("POST", "/networking/connections", { kind: "band", name: "Do Not", contactId: "contact-a" });
  assert.equal((await call("PATCH", `/networking/connections/${blocked.json().id}`, { doNotContact: true })).statusCode, 200);
  const blockedDraft = await call("POST", `/networking/connections/${blocked.json().id}/prepare`, {});
  assert.equal(blockedDraft.statusCode, 409);
  assert.match(blockedDraft.body, /Nothing was prepared/);

  const staff = await call("POST", "/networking/connections", {
    kind: "venue_staff", name: "Room Person", contact: { fullName: "Room Person", email: "room@example.com" },
    venues: [{ venueId: "venue-dnc", relation: "works" }]
  });
  assert.equal(staff.statusCode, 201);
  const staffDraft = await call("POST", `/networking/connections/${staff.json().id}/prepare`, {});
  assert.equal(staffDraft.statusCode, 409);
  assert.match(staffDraft.body, /Nothing was prepared/);

  for (let index = 0; index < 5; index += 1) {
    db.touches.push({ id: `cap-${index}`, artistId: active, connectionId: connection.id, kind: "starter_drafted", occurredAt: new Date(), summary: "cap", approvalRequestId: null, createdAt: new Date(), ask: "hello" });
  }
  const fresh = await call("POST", "/networking/connections", { kind: "scene", name: "Local Hour", sceneRole: "podcast", contact: { fullName: "Local Hour", email: "hour@example.com" } });
  assert.equal(fresh.statusCode, 201);
  const capped = await call("POST", `/networking/connections/${fresh.json().id}/prepare`, {});
  assert.equal(capped.statusCode, 409);
  assert.match(capped.body, /Nothing was prepared/);

  const reply = await call("POST", `/networking/connections/${fresh.json().id}/touches`, {
    kind: "reply_logged", occurredOn: "2026-06-15", summary: "Please stop", optOut: true
  });
  assert.equal(reply.statusCode, 201);
  assert.equal(reply.json().doNotContact, true);
  assert.ok(db.optOuts.some((row) => row.kind === "email" && row.value === "hour@example.com" && row.source === "manual"));
  assert.ok(db.audits.some((audit) => audit.action === "opt_out_added" && audit.aggregateType === "booking_agent" && audit.metadata.kind === "email" && audit.metadata.value === "hour@example.com"));

  const beforeContacts = db.contactCreates.length;
  db.connections.push({
    id: "active-low-fi", artistId: active, kind: "band", status: "active", name: "Low Fi", nameKey: "low fi",
    doNotContact: false, genres: [], contactId: null, introducedById: null, sourceMetadata: null, updatedAt: new Date()
  });
  db.prospects.push(
    { id: "prospect-1", artistId: active, kind: "venue", status: "discovered", name: "Tower Theatre", venueId: "venue-a", sourceMetadata: { discoverySources: { ticketmaster: { recentActs: ["Green Room w/ Rad Dad, Low Fi"], recentShows: ["2026-01-12"] } } } },
    { id: "prospect-2", artistId: active, kind: "venue", status: "discovered", name: "DIY House", venueId: null, sourceMetadata: { discoverySources: { mock_venue_discovery: { recentActs: ["Tribute Night"], recentShows: [] } } } },
    { id: "prospect-3", artistId: active, kind: "venue", status: "disqualified", name: "Skip", venueId: null, sourceMetadata: { discoverySources: { ticketmaster: { recentActs: ["Should Skip"], recentShows: [] } } } }
  );
  const refresh = await call("POST", "/networking/suggestions/refresh", {});
  assert.equal(refresh.statusCode, 201);
  assert.equal(refresh.json().created, 1);
  const suggested = db.connections.filter((row) => row.status === "suggested");
  assert.deepEqual(suggested.map((row) => row.name), ["Green Room"]);
  assert.equal(db.contactCreates.length, beforeContacts);
  assert.ok(db.links.some((link) => link.connectionId === suggested[0].id && link.venueId === "venue-a" && link.relation === "played"));
  assert.equal(db.connections.filter((row) => row.nameKey === "low fi" && row.status === "active").length, 1);
  const againRefresh = await call("POST", "/networking/suggestions/refresh", {});
  assert.equal(againRefresh.json().created, 0);
  assert.equal(db.connections.filter((row) => row.status === "suggested").length, 1);
  assert.ok(db.audits.some((audit) => audit.action === "network.suggestions_refreshed"));
});

async function manualConfirmationFixture() {
  const db = memory();
  const service = new NetworkingService({ client: db.client }, {}, {});
  const connection = await db.client.networkConnection.create({
    data: { artistId: active, status: "active", kind: "band", name: "Example", contactId: "contact-a" }
  });
  const start = new Date("2026-12-14T17:00:00Z");
  const touch = await db.client.networkTouch.create({
    data: { artistId: active, connectionId: connection.id, kind: "starter_drafted", occurredAt: start,
      createdAt: start, approvalRequestId: "approved", summary: "Hello" }
  });
  const approval = {
    id: "approved", artistId: active, status: "executed", executionAttemptedAt: start, updatedAt: start,
    actionType: "outbound_email_batch", sourceKey: `network:${connection.id}:${touch.id}`,
    payload: { drafts: [{ message: { to: "original@example.test", subject: "Hello", body: "Hello" } }] }
  };
  db.approvals.push(approval);
  const { reviewKey } = await service.sentReview(active, touch.id);
  const mark = (at, actor = "first") => service.markSent(active, touch.id, { reviewKey, sentAt: at.toISOString() },
    { actorLabel: actor, actorOperatorId: operatorId }, new Date("2026-12-14T19:00:00Z"));
  return { db, touch, approval, mark };
}

test("simultaneous Mark sent requests preserve the first receipt and audit only once", async () => {
  const { db, touch, mark } = await manualConfirmationFixture();
  const first = new Date("2026-12-14T17:30:00Z");
  const second = new Date("2026-12-14T18:00:00Z");
  // The memory client snapshots the row before yielding, so both reads see null.
  const results = await Promise.all([mark(first), mark(second, "second")]);
  assert.equal(db.audits.length, 1);
  assert.equal(db.audits[0].actorLabel, "first");
  assert.equal(db.audits[0].metadata.sentAt, first.toISOString());
  assert.equal(touch.sentTo, "original@example.test");
  assert.deepEqual(touch.sentAt, first);
  for (const result of results) assert.equal(result.touches[0].sentAt, first.toISOString());
});

test("Mark sent rejects a contact edit between the transaction read and write", async () => {
  const { db, touch, mark } = await manualConfirmationFixture();
  const write = db.client.networkTouch.updateMany;
  db.client.networkTouch.updateMany = async (query) => {
    db.contacts[0].email = "replacement@example.test";
    return write(query);
  };
  await assert.rejects(mark(new Date("2026-12-14T18:00:00Z")), (error) => error.getStatus?.() === 409);
  assert.equal(db.audits.length, 0);
  assert.equal(touch.sentAt, null);
});

test("Mark sent refuses a changed link while the confirmation is pending", async () => {
  const { db, touch, mark } = await manualConfirmationFixture();
  const read = db.client.networkTouch.findFirst;
  db.client.networkTouch.findFirst = async (query) => {
    const snapshot = await read(query);
    touch.approvalRequestId = null;
    return snapshot;
  };
  await assert.rejects(mark(new Date("2026-12-14T18:00:00Z")), (error) => error.getStatus?.() === 409);
  assert.equal(db.audits.length, 0);
  assert.equal(touch.sentAt, null);
});

const guardNetworkDraft = require("../dist/networking/networking-execute-guard.js").assertNetworkDraftStillSendable;
async function executionFixture() {
  const { db, approval, touch } = await manualConfirmationFixture();
  approval.status = "approved";
  approval.executionAttemptedAt = null;
  approval.payload.drafts[0].message.to = "booker@example.com";
  const check = () => guardNetworkDraft(db.client, active, approval, "Owner", operatorId, new Date("2026-12-14T19:00:00Z"));
  return { db, approval, touch, check };
}

test("network execution requires a well-formed key, an unsent outbound touch and the exact approval link", async () => {
  for (const [label, patch] of [
    ["malformed key", ({ approval }) => { approval.sourceKey = "network:missing"; }],
    ["different approval", ({ touch }) => { touch.approvalRequestId = "different"; }],
    ["detached approval", ({ touch }) => { touch.approvalRequestId = null; }],
    ["wrong type", ({ touch }) => { touch.kind = "note"; }],
    ["already sent", ({ touch }) => { touch.sentAt = touch.createdAt; }],
    ["wrong connection", ({ touch }) => { touch.connectionId = "elsewhere"; }],
    ["wrong band", ({ touch }) => { touch.artistId = other; }]
  ]) {
    const f = await executionFixture();
    patch(f);
    await assert.rejects(f.check(), (err) => err.getStatus?.() === 409, label);
    assert.equal(f.db.audits.length, 1);
    assert.equal(f.db.audits[0].action, "network.execution_refused");
    assert.doesNotMatch(JSON.stringify(f.db.audits[0].metadata), /example.com|Hello/);
  }
});

const invalidDrafts = [
  ["send action", (a) => { a.actionType = "outbound_email_send_batch"; }],
  ["second draft", (a) => { a.payload.drafts.push({ message: { to: "other@example.test", subject: "Hi", body: "Other" } }); }],
  ["address list", (a) => { a.payload.drafts[0].message.to = "booker@example.com, other@example.test"; }],
  ["campaign", (a) => { a.payload.campaign = { campaignId: "campaign", recipients: [{ recipientId: "r", followUpDueAt: "2026-12-20T12:00:00Z" }] }; }],
  ["reply", (a) => { a.payload.bookingReplyId = "reply"; }],
  ["thread", (a) => { a.payload.drafts[0].message.threadId = "other"; }]
];

test("a networking key cannot authorize a send, another recipient or a campaign", async () => {
  for (const [label, change] of invalidDrafts) {
    const f = await executionFixture();
    change(f.approval);
    await assert.rejects(f.check(), (err) => err.getStatus?.() === 409, label);
    assert.equal(f.db.audits.length, 1);
  }
});

test("manual confirmation rejects mismatched approvals even if they executed", async () => {
  for (const [label, change] of [
    ["wrong key", (a) => { a.sourceKey = "network:other:touch"; }],
    ["no key", (a) => { a.sourceKey = null; }],
    ["wrong band", (a) => { a.artistId = other; }],
    ["no execution time", (a) => { a.executionAttemptedAt = null; }],
    ...invalidDrafts
  ]) {
    const f = await manualConfirmationFixture();
    change(f.approval);
    await assert.rejects(f.mark(new Date("2026-12-14T18:00:00Z")), (err) => err.getStatus?.() === 409, label);
    assert.equal(f.touch.sentAt, null);
    assert.equal(f.touch.sentTo, null);
    assert.equal(f.db.audits.length, 0);
  }
});

test("a linked hello or nudge passes, an ordinary campaign bypasses networking, and opt-outs still stop execution", async () => {
  const f = await executionFixture();
  for (const kind of ["starter_drafted", "nudge_drafted"]) {
    f.touch.kind = kind;
    await f.check();
  }
  assert.equal(f.db.audits.length, 0);
  f.db.optOuts.push({ artistId: active, kind: "email", value: "booker@example.com" });
  await assert.rejects(f.check(), (err) => err.getStatus?.() === 409);
  assert.equal(f.db.audits[0].metadata.code, "opt_out");
  await guardNetworkDraft({}, active, { ...f.approval, sourceKey: "campaign:1", actionType: "outbound_email_send_batch" },
    "Owner", operatorId, new Date());
});

test("the execution claim rechecks the link and approval version before the adapter can create a draft", async () => {
  const { ApprovalsService } = require("../dist/approvals/approvals.service.js");
  for (const scenario of ["missing key", "link moved", "approval changed", "valid"]) {
    const { db, approval, touch } = await executionFixture();
    if (scenario === "missing key") approval.sourceKey = null;
    const drafts = [];
    const client = db.client;
    Object.assign(client.approvalRequest, {
      findFirst: async () => structuredClone(approval),
      updateMany: async ({ where, data }) => {
        if (scenario === "link moved") touch.approvalRequestId = null;
        if (scenario === "approval changed") approval.updatedAt = new Date(approval.updatedAt.getTime() + 1000);
        const linked = touch.approvalRequestId === approval.id ? touch : null;
        if (where.networkTouch === null && linked) return { count: 0 };
        if (where.networkTouch && (!linked || where.networkTouch.id !== linked.id)) return { count: 0 };
        if (where.updatedAt && where.updatedAt.getTime() !== approval.updatedAt.getTime()) return { count: 0 };
        Object.assign(approval, data);
        return { count: 1 };
      },
      update: async ({ data }) => Object.assign(approval, data)
    });
    const service = new ApprovalsService({ client }, { log: async () => {} }, {
      // An injected simulator: the guard refuses a mock mailbox that is not declared as one.
      resolveForArtist: async () => ({ gmailSimulation: true, gmail: {
        mode: "mock", draftMessage: async (item) => { drafts.push(item.to); return { draftId: "draft", preview: "Hello" }; },
        sendMessage: async () => assert.fail("networking cannot send")
      } })
    }, { enqueueApprovalNotify: async () => {} }, undefined, isolatedGuardrails());
    Object.assign(approval, boundFixture(approval));
    Object.assign(client, decisionFixture(client.approvalRequest.findFirst));
    client.artistMembership = { findUnique: async () => ({ role: "owner" }) };
    const execute = () => reviewed(service, "owner").executeApproved(active, approval.id, "Owner");
    if (scenario === "valid") {
      assert.equal((await execute()).status, "executed");
      assert.deepEqual(drafts, ["booker@example.com"]);
      assert.equal(touch.sentAt, null);
      await assert.rejects(execute(), /already executed/);
      assert.equal(drafts.length, 1);
    } else {
      await assert.rejects(execute(), (err) => err.getStatus?.() === 409, scenario);
      assert.equal(approval.executionAttemptedAt, null);
      assert.equal(approval.status, "approved");
      assert.deepEqual(drafts, []);
    }
  }
});


test("a recent manual send of an old campaign draft blocks networking preparation and execution", async () => {
  const now = new Date();
  const old = new Date(now.getTime() - 30 * 86_400_000);
  const recent = new Date(now.getTime() - 86_400_000);
  const delivery = {
    status: "drafted", sentAt: null, attemptedAt: old,
    approval: { status: "executed", payload: { drafts: [{ message: { to: "booker@example.com" } }] } },
    recipient: { id: "recipient-a", campaignId: "campaign-a", manualSendReportedAt: recent, contact: { artistId: active, email: "booker@example.com" } }
  };
  const db = memory();
  const connection = await db.client.networkConnection.create({
    data: { artistId: active, status: "active", kind: "band", name: "Example", contactId: "contact-a" }
  });
  const service = new NetworkingService({ client: db.client }, {}, {});
  const report = { ...delivery.recipient, deliveries: [{ approval: delivery.approval }] };
  db.manualReports.push(report);
  const row = await service.get(active, connection.id, now);
  assert.equal(row.nextStep.reason, "booking_overlap");

  const f = await executionFixture();
  f.db.manualReports.push(report);
  await assert.rejects(f.check(), (error) => error.getStatus?.() === 409 && /network_booking_overlap/.test(error.message));
  assert.equal(f.db.audits.at(-1).action, "network.execution_refused");

  report.manualSendReportedAt = old;
  const aged = await service.get(active, connection.id, now);
  assert.equal(aged.nextStep.state, "starter");
});


test("manual overlap uses only the reviewed recipient in a batch and a scoped fallback", () => {
  const { manualCampaignOverlap } = require("../dist/networking/manual-campaign-overlap.js");
  const at = new Date("2026-12-15T12:00:00Z");
  const recipient = {
    id: "r2", campaignId: "c1", manualSendReportedAt: at,
    contact: { artistId: active, email: "changed@example.com" }
  };
  const payload = {
    drafts: ["first@example.com", "reviewed@example.com"].map((to) => ({ message: { to, subject: "Hi", body: "Hello" } })),
    campaign: { campaignId: "c1", recipients: ["r1", "r2"].map((recipientId) => ({ recipientId, followUpDueAt: at.toISOString() })) }
  };
  assert.deepEqual(manualCampaignOverlap(active, recipient, [payload]), { emails: ["reviewed@example.com"], at });
  const second = structuredClone(payload);
  second.drafts[1].message.to = "second@example.com";
  delete second.drafts[1].message.subject;
  assert.deepEqual(manualCampaignOverlap(active, recipient, [payload, second]), {
    emails: ["reviewed@example.com", "second@example.com"], at
  });
  assert.deepEqual(manualCampaignOverlap(active, recipient, [{}]), { emails: ["changed@example.com"], at });
  assert.equal(manualCampaignOverlap(other, recipient, [{}]), null);
  assert.equal(manualCampaignOverlap(active, { ...recipient, manualSendReportedAt: null }, [payload]), null);
});

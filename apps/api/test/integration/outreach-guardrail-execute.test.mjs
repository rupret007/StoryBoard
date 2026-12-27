import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const loaded = await import(pathToFileURL(join(dir, "../../dist/lib/prisma.js")).href);
const clientMod = loaded.default ?? loaded;
const client = clientMod.createPrismaClient();
const artists = [];

after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
  if (artists.length) await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.operator.deleteMany({ where: { email: { startsWith: "member-" }, memberships: { none: {} } } });
  await client.$disconnect();
});

async function band(label) {
  const artist = await client.artist.create({
    data: { name: `Example ${label}`, slug: `example-network-${label}-${randomUUID().slice(0, 8)}` }
  });
  artists.push(artist.id);
  return artist;
}

import original from "../../../../packages/shared/test/fixtures/outreach/pet-shop-2026-12-19.json" with { type: "json" };
import fixed from "../../../../packages/shared/test/fixtures/outreach/pet-shop-fixed.json" with { type: "json" };
import approvalsModule from "../../dist/approvals/approvals.service.js";
const { ApprovalsService } = approvalsModule;
import prismaPkg from "../../dist/generated/prisma/client.js"; const { Prisma } = prismaPkg;
import { reviewed } from "../helpers/approval-review.mjs";
import { createRequire } from "node:module";
const { approvalContentHash, freezeApproval } = createRequire(import.meta.url)("../../dist/approvals/approval-content-hash.js");

test("Pet Shop blocks approval and execution before adapters, immutable reports stay band scoped", async () => {
  const { id: artistId } = await band("pitch");
  const other = await band("other");
  let calls = 0;
  const service = new ApprovalsService({ client }, { log: async () => {} },
    { resolveForArtist: async () => ({ gmailSimulation: true, gmail: { mode: "mock",
      draftMessage: async () => { calls++; return { draftId: "draft", preview: "Hello" }; },
      sendMessage: async () => { calls++; throw new Error("unexpected send"); } } }) },
    { enqueueApprovalNotify: async () => {} });
  const review = reviewed(service, "member-operator");
  const member = await client.operator.create({ data: { email: `member-${randomUUID().slice(0, 8)}@example.com` } });
  await client.artistMembership.create({ data: { artistId, operatorId: member.id, role: "owner" } });
  const venue = await client.venue.create({ data: { artistId, name: "The Pet Shop", city: "Oklahoma City" } });
  const to = "buyer@example.test";
  await client.contact.create({ data: { artistId, venueId: venue.id, fullName: "Buyer", email: to, contactKind: "venue_staff" } });
  for (const name of ["Belle Riots", "Veranda Bandits"])
    await client.networkConnection.create({ data: { artistId, kind: "band", name, nameKey: name.toLowerCase() } });
  const payload = ({ intent, body, subject }) => ({ intent, drafts: [{ venueId: venue.id, message: { to, subject, body } }] });
  const { id } = await client.approvalRequest.create({ data: {
    artistId, title: "Pitch", status: "pending", actionType: "outbound_email_batch", payload: payload(original)
  } });
  const blocked = error => error.getStatus() === 400 && error.getResponse().code === "guardrail_blocked" &&
    error.getResponse().findings.length === 5;
  const where = { id };
  const check = async status => {
    const row = await client.approvalRequest.findUniqueOrThrow({ where });
    assert.equal(row.status, status);
    assert.equal(row.executionAttemptedAt, null);
    assert.equal(calls, 0);
  };
  await assert.rejects(review.approve(artistId, id, member.email, member.id), blocked);
  await check("pending");
  const report = await service.guardrailReport(artistId, id);
  assert.equal(report.verdict, "block");
  assert.equal(await client.outreachGuardrailReport.count({ where: { approvalId: id } }), 1);
  await assert.rejects(service.guardrailReport(other.id, id), error => error.getStatus() === 404);
  await assert.rejects(client.outreachGuardrailReport.update({ where: { id: report.id }, data: { revision: 2 } }), /immutable/);
  await assert.rejects(client.outreachGuardrailReport.delete({ where: { id: report.id } }), /immutable/);
  {
    // Simulate a row approved before this guard existed, bound the way PR 22 freezes an approval.
    const legacy = { ...await client.approvalRequest.findUniqueOrThrow({ where }), status: "approved", actionType: "outbound_email_send_batch" };
    await client.approvalRequest.update({ where, data: { status: "approved", actionType: "outbound_email_send_batch",
      approvedSnapshot: freezeApproval(legacy), contentHash: approvalContentHash(legacy) } });
  }
  await assert.rejects(review.executeApproved(artistId, id, member.email, { actorOperatorId: member.id }), blocked);
  await check("approved");
  await client.approvalRequest.update({ where, data: { status: "pending", payload: payload(fixed), approvedSnapshot: Prisma.DbNull, contentHash: null } });
  const clean = await service.guardrailReport(artistId, id);
  assert.equal(clean.verdict, "pass");
  assert.notEqual(clean.contentHash, report.contentHash);
  assert.equal((await review.approve(artistId, id, member.email, member.id)).status, "approved");
  await client.contact.updateMany({ where: { artistId }, data: { contactKind: "fan" } });
  const changed = await service.guardrailReport(artistId, id);
  assert.equal(changed.verdict, "block");
  assert.notEqual(changed.evidenceHash, clean.evidenceHash);
  assert.equal(changed.contentHash, clean.contentHash);
  await assert.rejects(review.executeApproved(artistId, id, member.email, { actorOperatorId: member.id }), error => error.getResponse().code === "guardrail_blocked");
  await check("approved");
});

test("owner requested band deletion removes that band guardrail reports and leaves other bands alone", async () => {
  const { id: artistId } = await band("delete");
  const other = await band("keep");
  const make = async (band) => {
    const approval = await client.approvalRequest.create({ data: {
      artistId: band, title: "Pitch", status: "pending", actionType: "outbound_email_batch",
      payload: { drafts: [{ message: { to: "buyer@example.test", subject: "Opening slot", body: "Hi, we would love to play." } }] }
    } });
    const service = new ApprovalsService({ client }, { log: async () => {} },
      { resolveForArtist: async () => { throw new Error("unexpected adapter"); } }, { enqueueApprovalNotify: async () => {} });
    await service.guardrailReport(band, approval.id);
    return approval.id;
  };
  const mine = await make(artistId);
  const theirs = await make(other.id);
  await assert.rejects(client.outreachGuardrailReport.deleteMany({ where: { approvalId: mine } }), /immutable/);
  await client.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('storyboard.allow_band_delete', 'on', true)`;
    await tx.artist.delete({ where: { id: artistId } });
  });
  artists.splice(artists.indexOf(artistId), 1);
  assert.equal(await client.outreachGuardrailReport.count({ where: { approvalId: mine } }), 0);
  assert.equal(await client.outreachGuardrailReport.count({ where: { approvalId: theirs } }), 1);
});

test("inline PATCH rechecks access, binding and live findings without logging the email", async () => {
  const require = createRequire(import.meta.url);
  const { ApprovalsController } = require("../../dist/approvals/approvals.controller.js");
  const { RolePolicyService } = require("../../dist/auth/role-policy.service.js");
  const { id: artistId } = await band("cards");
  const venue = await client.venue.create({ data: { artistId, name: "The Pet Shop", city: "Oklahoma City" } });
  const actor = await client.operator.create({ data: { email: "member-" + randomUUID() + "@example.test" } });
  await client.artistMembership.create({ data: { artistId, operatorId: actor.id, role: "member" } });
  const service = new ApprovalsService({ client }, { log: async () => {} },
    { resolveForArtist: async () => ({ gmailSimulation: true, gmail: { mode: "mock" } }) }, { enqueueApprovalNotify: async () => {} });
  const controller = new ApprovalsController(service, { resolveArtistId: async () => artistId }, new RolePolicyService({ client }));
  const { id } = await client.approvalRequest.create({ data: { artistId, title: "Card", actionType: "outbound_email_batch", status: "pending",
    payload: { intent: original.intent, drafts: [{ venueId: venue.id, message: { to: "old@example.test", subject: original.subject, body: original.body } }] } } });
  const before = await controller.card(id, actor, {});
  assert.equal(before.report.verdict, "block");
  const edit = { decision: "edit", expectedRevision: before.revision, contentHash: before.contentHash, mailbox: before.mailbox,
    idempotencyKey: randomUUID(), to: "sentinel@example.test", subject: fixed.subject, body: fixed.body + "\nBODY_SENTINEL" };
  const next = await controller.updateCard(id, edit, actor, {});
  assert.equal(next.revision, before.revision + 1);
  assert.notEqual(next.contentHash, before.contentHash);
  assert.equal(next.message.to, edit.to);
  assert.notEqual(next.report.verdict, "block");
  const stale = { expectedRevision: before.revision, contentHash: before.contentHash, mailbox: before.mailbox, decision: "approve", idempotencyKey: randomUUID() };
  for (const input of [stale, { ...edit, idempotencyKey: randomUUID() }, { ...stale, expectedRevision: next.revision, idempotencyKey: randomUUID() }])
    await assert.rejects(controller.updateCard(id, input, actor, {}), error => error.getStatus() === 409);
  const current = { ...stale, expectedRevision: next.revision, contentHash: next.contentHash, idempotencyKey: randomUUID() };
  await assert.rejects(controller.updateCard(id, { ...current, mailbox: "different" }, actor, {}), error => error.getStatus() === 409);
  const approved = await controller.updateCard(id, current, actor, {});
  assert.equal(approved.status, "approved");
  const revised = await controller.updateCard(id, { ...edit, subject: "Opening in OKC", expectedRevision: approved.revision,
    contentHash: approved.contentHash, idempotencyKey: randomUUID() }, actor, {});
  assert.equal(revised.status, "pending");
  assert.equal(revised.revision, approved.revision + 1);
  const foreign = await band("foreign-card");
  await assert.rejects(controller.card((await client.approvalRequest.create({ data: {
    artistId: foreign.id, title: "Foreign", actionType: "outbound_email_batch", payload: {}, status: "pending"
  } })).id, actor, {}), error => error.getStatus() === 404);
  const logs = await client.auditEvent.findMany({ where: { artistId, aggregateId: id }, select: { metadata: true } });
  assert.ok(logs.length);
  assert.doesNotMatch(JSON.stringify(logs), /SENTINEL/i);
  await client.artistMembership.updateMany({ where: { artistId }, data: { role: "viewer" } });
  assert.equal((await controller.card(id, actor, {})).canEdit, false);
  for (const input of [edit, stale, { ...stale, decision: "reject" }])
    await assert.rejects(controller.updateCard(id, input, actor, {}), error => error.getStatus() === 403);
});

test("inline PATCH /card refuses approve while the guardrail verdict is blocked, and a viewer cannot read decision history", async () => {
  const require = createRequire(import.meta.url);
  const { ApprovalsController } = require("../../dist/approvals/approvals.controller.js");
  const { RolePolicyService } = require("../../dist/auth/role-policy.service.js");
  const { id: artistId } = await band("card-blocked");
  const venue = await client.venue.create({ data: { artistId, name: "The Pet Shop", city: "Oklahoma City" } });
  const to = "buyer@example.test";
  await client.contact.create({ data: { artistId, venueId: venue.id, fullName: "Buyer", email: to, contactKind: "venue_staff" } });
  for (const name of ["Belle Riots", "Veranda Bandits"])
    await client.networkConnection.create({ data: { artistId, kind: "band", name, nameKey: name.toLowerCase() } });
  const actor = await client.operator.create({ data: { email: "member-" + randomUUID() + "@example.test" } });
  await client.artistMembership.create({ data: { artistId, operatorId: actor.id, role: "member" } });
  const service = new ApprovalsService({ client }, { log: async () => {} },
    { resolveForArtist: async () => ({ gmail: { mode: "mock" } }) }, { enqueueApprovalNotify: async () => {} });
  const controller = new ApprovalsController(service, { resolveArtistId: async () => artistId }, new RolePolicyService({ client }));
  const { id } = await client.approvalRequest.create({ data: {
    artistId, title: "Card", actionType: "outbound_email_batch", status: "pending",
    payload: { intent: original.intent, drafts: [{ venueId: venue.id, message: { to, subject: original.subject, body: original.body } }] }
  } });
  const card = await controller.card(id, actor, {});
  assert.equal(card.report.verdict, "block");
  await assert.rejects(controller.updateCard(id, { decision: "approve", expectedRevision: card.revision, contentHash: card.contentHash,
    mailbox: card.mailbox, idempotencyKey: randomUUID() }, actor, {}),
    error => error.getStatus() === 400 && error.getResponse().code === "guardrail_blocked");
  const row = await client.approvalRequest.findUniqueOrThrow({ where: { id } });
  assert.equal(row.status, "pending");

  await client.artistMembership.updateMany({ where: { artistId, operatorId: actor.id }, data: { role: "viewer" } });
  const viewerCard = await controller.card(id, actor, {});
  assert.equal(viewerCard.canReadHistory, false);
  await assert.rejects(controller.history(id, actor, {}), error => error.getStatus() === 403);
});

test("scheduled follow-up mailbox consistency: matching mailbox approves, mismatched mailbox refuses cleanly", async () => {
  const require = createRequire(import.meta.url);
  const { ApprovalsController } = require("../../dist/approvals/approvals.controller.js");
  const { RolePolicyService } = require("../../dist/auth/role-policy.service.js");
  const { id: artistId } = await band("follow-up-mailbox");
  const venue = await client.venue.create({ data: { artistId, name: "The Pet Shop", city: "Oklahoma City" } });
  const to = "buyer@example.test";
  await client.contact.create({ data: { artistId, venueId: venue.id, fullName: "Buyer", email: to, contactKind: "venue_staff" } });
  const actor = await client.operator.create({ data: { email: "member-" + randomUUID() + "@example.test" } });
  await client.artistMembership.create({ data: { artistId, operatorId: actor.id, role: "member" } });
  const makeController = () => {
    const service = new ApprovalsService({ client }, { log: async () => {} },
      { resolveForArtist: async () => ({ gmail: { mode: "real" }, gmailMailboxId: "live-mailbox-hash" }),
        artistHasGoogleConnection: async () => true },
      { enqueueApprovalNotify: async () => {} });
    return new ApprovalsController(service, { resolveArtistId: async () => artistId }, new RolePolicyService({ client }));
  };
  const campaignData = { name: "Example run", subjectTemplate: fixed.subject, bodyTemplate: fixed.body, deliveryMode: "draft_only" };
  const campaign = await client.bookingCampaign.create({ data: { ...campaignData, artistId } });
  const followUpPayload = (scheduledMailboxId, campaignId = campaign.id) => ({
    intent: fixed.intent,
    drafts: [{ venueId: venue.id, message: { to, subject: fixed.subject, body: fixed.body } }],
    followUp: { campaignId, step: 1, deliveryMode: "draft_only", scheduledMailboxId, recipients: [{ recipientId: randomUUID() }] }
  });

  // A mailbox match cannot substitute for a campaign owned by this band.
  const other = await band("other-mailbox");
  const foreign = await client.bookingCampaign.create({ data: { ...campaignData, artistId: other.id } });
  for (const campaignId of [randomUUID(), foreign.id]) {
    const controller = makeController();
    const { id } = await client.approvalRequest.create({ data: {
      artistId, title: "Unverified campaign", status: "pending", actionType: "outbound_email_batch",
      payload: followUpPayload("live-mailbox-hash", campaignId)
    } });
    const card = await controller.card(id, actor, {});
    assert.equal(card.mailboxChanged, false);
    await assert.rejects(controller.updateCard(id, { decision: "approve", expectedRevision: card.revision,
      contentHash: card.contentHash, mailbox: card.mailbox, idempotencyKey: randomUUID() }, actor, {}),
      error => error.getStatus() === 400 && error.message === "Check the original campaign before approving.");
    const saved = await client.approvalRequest.findUniqueOrThrow({ where: { id } });
    assert.equal(saved.status, "pending");
    assert.equal(saved.executionAttemptedAt, null);
  }

  // Matching mailbox: the follow-up was scheduled against the mailbox that is still live.
  {
    const controller = makeController();
    const { id } = await client.approvalRequest.create({ data: {
      artistId, title: "Follow-up", status: "pending", actionType: "outbound_email_batch", payload: followUpPayload("live-mailbox-hash")
    } });
    const card = await controller.card(id, actor, {});
    assert.equal(card.mailboxChanged, false);
    assert.equal(card.mailbox, "live-mailbox-hash");
    const approved = await controller.updateCard(id, { decision: "approve", expectedRevision: card.revision,
      contentHash: card.contentHash, mailbox: card.mailbox, idempotencyKey: randomUUID() }, actor, {});
    assert.equal(approved.status, "approved");
  }

  // Mismatched mailbox: the follow-up was scheduled against a different mailbox. The
  // card flags it, approve is refused cleanly (409), and reject still works.
  {
    const controller = makeController();
    const { id } = await client.approvalRequest.create({ data: {
      artistId, title: "Follow-up stale mailbox", status: "pending", actionType: "outbound_email_batch",
      payload: followUpPayload("scheduled-mailbox-hash-old")
    } });
    const card = await controller.card(id, actor, {});
    assert.equal(card.mailboxChanged, true);
    assert.equal(card.mailbox, "live-mailbox-hash");
    await assert.rejects(controller.updateCard(id, { decision: "approve", expectedRevision: card.revision,
      contentHash: card.contentHash, mailbox: card.mailbox, idempotencyKey: randomUUID() }, actor, {}),
      error => error.getStatus() === 409);
    const rejected = await controller.updateCard(id, { decision: "reject", expectedRevision: card.revision,
      contentHash: card.contentHash, mailbox: card.mailbox, idempotencyKey: randomUUID() }, actor, {});
    assert.equal(rejected.status, "rejected");
  }
});

test("an opening request without intent must identify the destination before approval and again at execution", async () => {
  const { id: artistId } = await band("destination");
  const member = await client.operator.create({ data: { email: "member-" + randomUUID() + "@example.test" } });
  await client.artistMembership.create({ data: { artistId, operatorId: member.id, role: "owner" } });
  const venue = await client.venue.create({ data: { artistId, name: "River Room", city: "Oklahoma City" } });
  const to = "room@example.test";
  await client.contact.create({ data: { artistId, venueId: venue.id, fullName: "Buyer", email: to, contactKind: "venue_staff" } });
  let adapters = 0;
  const service = new ApprovalsService({ client }, { log: async () => {} }, {
    resolveForArtist: async () => { adapters++; throw new Error("Unexpected adapter access"); }
  }, { enqueueApprovalNotify: async () => {} });
  const review = reviewed(service, "member-operator");
  for (const actionType of ["outbound_email_batch", "outbound_email_send_batch"]) {
    const row = await client.approvalRequest.create({ data: {
      artistId, title: "March opening", actionType, status: "pending",
      payload: { drafts: [{ venueId: venue.id, message: {
        to, subject: "OKC opening slot in March",
        body: "Hi River Room, we are a Texas trio looking for an opening slot in March. We know several OKC bands."
      } }] }
    } });
    const blocked = error => error.getResponse?.().code === "guardrail_blocked" &&
      error.getResponse().findings.some(f => f.code === "travel_direction_missing" && !f.overridable);
    await assert.rejects(review.approve(artistId, row.id, member.email, member.id), blocked);
    const approved = { ...row, status: "approved" };
    const where = { id: row.id };
    await client.approvalRequest.update({ where, data: {
      status: "approved", approvedSnapshot: freezeApproval(approved), contentHash: approvalContentHash(approved)
    } });
    await assert.rejects(review.executeApproved(artistId, row.id, member.email, { actorOperatorId: member.id }), blocked);
    assert.equal((await client.approvalRequest.findUniqueOrThrow({ where })).executionAttemptedAt, null);
    assert.equal(adapters, 0);
  }
});

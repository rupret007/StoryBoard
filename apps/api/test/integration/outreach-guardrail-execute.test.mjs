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
    { resolveForArtist: async () => ({ gmail: { mode: "mock",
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

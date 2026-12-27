import { reviewed as afterReview } from "../helpers/approval-review.mjs";
import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const load = async (path) => {
  const module = await import(`../../dist/${path}.js`);
  return module.default ?? module;
};
const [{ createPrismaClient }, { ApprovalsService }, { mockAdapters }] = await Promise.all([
  load("lib/prisma"), load("approvals/approvals.service"), load("integrations/adapters/mock/mock-adapters")
]);
const client = createPrismaClient();
const artists = [];
const approvalOwners = [];

after(async () => {
  try {
    await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
    await client.artist.deleteMany({ where: { id: { in: artists } } });
  } finally {
    await client.operator.deleteMany({ where: { id: { in: approvalOwners } } });
    await client.$disconnect();
  }
});

const message = (to, subject, body) => ({ to, subject, body });
// The payload each service really saves. None of these is a venue pitch.
const kinds = {
  reply: { drafts: [{ message: message("booker@example.test", "Re: Booking inquiry", "Yes, the room is open in May.") }], bookingReplyId: "reply-1" },
  "show advance": { drafts: [{ message: message("venue@example.test", "Advance - Example Hall", "Load-in is at 5pm.") }] },
  "deal email": { drafts: [{ message: message("buyer@example.test", "Example Hall agreement", "Please review the attached agreement.") }] },
  "network note": { networkIdentityKey: "example-identity", drafts: [{ message: message("peer@example.test", "Hello from Example Band", "We play the same rooms.") }] },
  "quiet-venue follow-up": { drafts: [{ message: message("quiet@example.test", "Still interested?", "Checking in on the date.") }], quietNudgeFor: "opportunity-1" },
  "weekly report": { drafts: [{ message: message("band@example.test", "Your week with Duder", "Three shows, two replies.") }] }
};

test("no email kind ends carried out for a band with no Google connection", async () => {
  const artistId = `other-mail-${randomUUID()}`;
  await client.artist.create({ data: { id: artistId, slug: artistId, name: "Example Band" } });
  artists.push(artistId);
  const owner = await client.operator.create({ data: { email: randomUUID() + "@example.test" } });
  approvalOwners.push(owner.id);
  await client.artistMembership.create({ data: { artistId, operatorId: owner.id, role: "owner" } });
  const approvals = new ApprovalsService({ client }, { log: async () => {} }, {
    resolveForArtist: async () => mockAdapters, artistHasGoogleConnection: async () => false
  }, { enqueueApprovalNotify: async () => {} });
  const refused = (kind) => (error) => error.getStatus?.() === 400 && /Gmail is not connected/.test(error.message) && /Nothing was sent/.test(error.message);
  const stored = (id) => client.approvalRequest.findUniqueOrThrow({ where: { id } })
    .then((row) => [row.status, row.executionState, row.executionAttemptedAt, row.payload.executionResult]);

  for (const [kind, payload] of Object.entries(kinds)) {
    const waiting = await client.approvalRequest.create({ data: {
      id: `${artistId}-${kind}-waiting`, artistId, title: kind, status: "pending", actionType: "outbound_email_batch", payload
    } });
    // Approved before this check existed: executing it must be refused too.
    const older = await client.approvalRequest.create({ data: {
      id: `${artistId}-${kind}-older`, artistId, title: kind, status: "approved", actionType: "outbound_email_batch", payload
    } });
    await assert.rejects(afterReview(approvals, owner.id).approve(artistId, waiting.id, owner.email), refused(kind), `${kind}: approve`);
    await assert.rejects(afterReview(approvals, owner.id).executeApproved(artistId, older.id, owner.email), refused(kind), `${kind}: execute`);
    assert.deepEqual(await stored(waiting.id), ["pending", "none", null, undefined], `${kind}: stays waiting`);
    assert.deepEqual(await stored(older.id), ["approved", "none", null, undefined], `${kind}: stays approved, never executed`);
  }
});

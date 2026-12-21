import assert from "node:assert/strict";
import test from "node:test";
import deletionMod from "../dist/artists/artist-deletion.service.js";

const { ArtistDeletionService } = deletionMod;
import { ArtistsController } from "../dist/artists/artists.controller.js";
import { ArtistsService } from "../dist/artists/artists.service.js";
import { MembershipService } from "../dist/auth/membership.service.js";
import { RolePolicyService } from "../dist/auth/role-policy.service.js";

const artistId = "test-band";
const otherBand = "example-band";
const operator = { id: "test-operator", email: "owner@example.com", name: null };

function fixture({ role = "owner" } = {}) {
  const now = new Date("2042-06-01T00:00:00.000Z");
  const state = {
    artists: [
      { id: artistId, name: "Test Band", deletionRequestedAt: null, deletionScheduledFor: null, telegramUrgentEnabled: true, telegramChatId: "chat-a" },
      { id: otherBand, name: "Example Band", deletionRequestedAt: null, deletionScheduledFor: null, telegramUrgentEnabled: true, telegramChatId: "chat-b" }
    ],
    calendar: [
      { id: "feed-a", artistId, revokedAt: null },
      { id: "feed-b", artistId: otherBand, revokedAt: null }
    ],
    telegram: [
      { id: "tg-a", artistId, consumedAt: null },
      { id: "tg-b", artistId: otherBand, consumedAt: null }
    ],
    integrations: [
      { artistId, status: "active", encryptedSecrets: { blob: "secret-a" } },
      { artistId: otherBand, status: "active", encryptedSecrets: { blob: "secret-b" } }
    ],
    keys: [{ artistId, encryptedPayload: "sealed-a" }, { artistId: otherBand, encryptedPayload: "sealed-b" }],
    personal: [{ artistId, encryptedSecrets: { blob: "personal-a" } }, { artistId: otherBand, encryptedSecrets: { blob: "personal-b" } }],
    social: [{ artistId, status: "active" }, { artistId: otherBand, status: "active" }],
    pages: [{ artistId }, { artistId: otherBand }],
    events: [{ artistId, bookingAgentHoldReplyId: "reply-a" }, { artistId: otherBand, bookingAgentHoldReplyId: "reply-b" }],
    ledger: [{ artistId }, { artistId: otherBand }],
    settlements: [{ artistId }, { artistId: otherBand }],
    campaigns: [{ artistId }, { artistId: otherBand }],
    audit: [],
    revoked: []
  };

  const artistApi = {
    findUnique: async ({ where }) => state.artists.find((row) => row.id === where.id) ?? null,
    findMany: async ({ where } = {}) => state.artists.filter((row) => {
      if (where?.deletionRequestedAt?.not === null && !row.deletionRequestedAt) return false;
      if (where?.deletionScheduledFor?.lte && (!row.deletionScheduledFor || row.deletionScheduledFor > where.deletionScheduledFor.lte)) return false;
      return true;
    }),
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const row of state.artists) {
        if (where.id && row.id !== where.id) continue;
        if (where.deletionRequestedAt === null && row.deletionRequestedAt) continue;
        if (where.deletionRequestedAt?.not === null && !row.deletionRequestedAt) continue;
        if (where.deletionScheduledFor?.gt && !(row.deletionScheduledFor > where.deletionScheduledFor.gt)) continue;
        Object.assign(row, data);
        count++;
      }
      return { count };
    },
    delete: async ({ where }) => {
      const index = state.artists.findIndex((row) => row.id === where.id);
      if (index < 0) throw new Error("missing");
      const [removed] = state.artists.splice(index, 1);
      return removed;
    }
  };

  const scopedUpdate = (rows, field = "artistId") => ({
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const row of rows) {
        if (where[field] && row[field] !== where[field]) continue;
        if (where.revokedAt === null && row.revokedAt) continue;
        if (where.consumedAt === null && row.consumedAt) continue;
        if (where.bookingAgentHoldReplyId?.not === null && row.bookingAgentHoldReplyId == null) continue;
        Object.assign(row, data);
        count++;
      }
      return { count };
    },
    deleteMany: async ({ where }) => {
      const keep = rows.filter((row) => row.artistId !== where.artistId);
      const count = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return { count };
    },
    findMany: async ({ where }) => rows.filter((row) => row.artistId === where.artistId)
  });

  const client = {
    artist: artistApi,
    bandLlmCredential: scopedUpdate(state.keys),
    calendarFeedToken: scopedUpdate(state.calendar),
    telegramRegistrationToken: scopedUpdate(state.telegram),
    integrationConnection: scopedUpdate(state.integrations),
    personalGoogleConnection: scopedUpdate(state.personal),
    socialAccount: scopedUpdate(state.social),
    socialPageSelection: scopedUpdate(state.pages),
    bandEvent: scopedUpdate(state.events),
    memberLedgerEntry: scopedUpdate(state.ledger),
    settlement: scopedUpdate(state.settlements),
    bookingCampaign: scopedUpdate(state.campaigns),
    artistMembership: {
      findUnique: async ({ where: { operatorId_artistId: where } }) =>
        where.operatorId === operator.id && where.artistId === artistId ? { role } : null
    },
    auditEvent: { create: async ({ data }) => { state.audit.push(data); return data; } },
    $executeRaw: async () => 1,
    $transaction: async (run) => run(client)
  };
  const prisma = { client };
  const deletion = new ArtistDeletionService(
    prisma,
    { log: async (entry, tx) => { (tx ? state.audit : state.audit).push(entry); return entry; } },
    { revokeGoogleGrantForArtist: async (id) => { state.revoked.push(id); return true; } },
    { configured: () => false },
    { get: () => undefined },
    { disconnectAllForDeletion: async (id) => { state.revoked.push(`disconnect:${id}`); } }
  );
  const controller = new ArtistsController(
    new ArtistsService(prisma),
    new MembershipService(prisma),
    new RolePolicyService(prisma),
    {},
    deletion
  );
  return { state, deletion, controller, now, artistApi };
}

test("owner request and cancel stay on the selected band and write audits", async () => {
  const { state, controller, deletion, now } = fixture();
  const req = { storyboardSession: { currentArtistId: artistId } };
  const requested = await controller.requestDeletion(operator, req, artistId);
  assert.equal(requested.pending, true);
  assert.equal(state.artists.find((row) => row.id === otherBand).deletionRequestedAt, null);
  assert.equal(state.audit[0].action, "artist.deletion_requested");
  const cancelled = await deletion.cancel(artistId, operator);
  assert.equal(cancelled.pending, false);
  assert.equal(state.artists.find((row) => row.id === artistId).deletionRequestedAt, null);
  assert.equal(state.audit.at(-1).action, "artist.deletion_cancelled");
  assert.equal(state.artists.some((row) => row.id === otherBand), true);
});

test("due deletion revokes credentials, deletes only that band, and skips a cancelled request", async () => {
  const { state, deletion } = fixture();
  const requestedAt = new Date("2042-06-01T00:00:00.000Z");
  await deletion.request(artistId, operator, requestedAt);
  const due = new Date(requestedAt.getTime() + 14 * 24 * 60 * 60 * 1000);
  const result = await deletion.executeDue(artistId, due);
  assert.equal(result.deleted, true);
  assert.deepEqual(state.keys, [{ artistId: otherBand, encryptedPayload: "sealed-b" }]);
  assert.deepEqual(state.revoked, [`disconnect:${artistId}`, artistId]);
  assert.equal(state.artists.some((row) => row.id === artistId), false);
  assert.equal(state.artists.some((row) => row.id === otherBand), true);
  assert.equal(state.calendar.find((row) => row.artistId === otherBand).revokedAt, null);
  assert.equal(state.integrations.find((row) => row.artistId === otherBand).encryptedSecrets.blob, "secret-b");
  assert.equal(state.audit.some((row) => row.action === "artist.deleted" && row.artistId === artistId), true);

  const other = fixture();
  await other.deletion.request(artistId, operator, requestedAt);
  await other.deletion.cancel(artistId, operator, requestedAt);
  const skipped = await other.deletion.executeDue(artistId, due);
  assert.equal(skipped.skipped, true);
  assert.equal(other.state.keys.length, 2);
  assert.equal(other.state.artists.some((row) => row.id === artistId), true);
});

test("members, viewers, and foreign bands cannot request or cancel deletion", async () => {
  const member = fixture({ role: "member" });
  const viewer = fixture({ role: "viewer" });
  const owner = fixture();
  const req = { storyboardSession: { currentArtistId: artistId } };
  await assert.rejects(member.controller.requestDeletion(operator, req, artistId), { status: 403 });
  await assert.rejects(viewer.controller.cancelDeletion(operator, req, artistId), { status: 403 });
  await assert.rejects(owner.controller.requestDeletion(operator, req, otherBand), { status: 403 });
  await assert.rejects(owner.controller.cancelDeletion(operator, req, otherBand), { status: 403 });
});

test("a failed cascade leaves only the other band's key, including on retry", async () => {
  const { state, deletion, now, artistApi } = fixture();
  await deletion.request(artistId, operator, now);
  const due = new Date("2042-06-16T00:00:00Z");
  const remove = artistApi.delete;
  artistApi.delete = async () => { throw new Error("cascade failed"); };
  await assert.rejects(deletion.executeDue(artistId, due), /cascade failed/);
  assert.deepEqual(state.keys, [{ artistId: otherBand, encryptedPayload: "sealed-b" }]);
  artistApi.delete = remove;
  assert.equal((await deletion.executeDue(artistId, due)).deleted, true);
  assert.deepEqual(state.keys, [{ artistId: otherBand, encryptedPayload: "sealed-b" }]);
});

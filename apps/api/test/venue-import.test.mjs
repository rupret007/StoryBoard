import assert from "node:assert/strict";
import test from "node:test";
import { AuditService } from "../dist/audit/audit.service.js";
import { MembershipService } from "../dist/auth/membership.service.js";
import { RolePolicyService } from "../dist/auth/role-policy.service.js";
import { VenuesController } from "../dist/venues/venues.controller.js";
import { VenuesService } from "../dist/venues/venues.service.js";

const artistId = "test-band";
const otherBand = "example-band";
const operator = { id: "test-operator", email: "operator@example.com", name: null };
const example = { name: "Example Hall", city: "Sample City" };

function fixture({ role = "member", existing = [], transactionError } = {}) {
  const state = { reads: [], venues: [...existing], contacts: [], audit: [], transactions: 0 };
  const venueRead = {
    findMany: async ({ where }) => {
      state.reads.push(where);
      return state.venues.filter((row) => row.artistId === where.artistId);
    }
  };
  const tx = {
    venue: {
      ...venueRead,
      createMany: async ({ data }) => state.venues.push(...data)
    },
    contact: { createMany: async ({ data }) => state.contacts.push(...data) },
    auditEvent: { create: async ({ data }) => state.audit.push(data) }
  };
  const prisma = {
    client: {
      venue: venueRead,
      artistMembership: {
        findUnique: async ({ where: { operatorId_artistId: where } }) =>
          where.operatorId === operator.id && where.artistId === artistId ? { role } : null
      },
      $transaction: async (run, options) => {
        state.transactions++;
        assert.equal(options.isolationLevel, "Serializable");
        if (transactionError) throw transactionError;
        return run(tx);
      }
    }
  };
  const venues = new VenuesService(prisma, new AuditService(prisma));
  const controller = new VenuesController(
    venues, undefined, new MembershipService(prisma), new RolePolicyService(prisma)
  );
  const run = (rows, dryRun = true, header = artistId) =>
    controller.importVenues({ rows, dryRun }, operator, { storyboardSession: { currentArtistId: otherBand } }, header);
  return { run, state };
}

test("dry run scopes venue reads to the current band, normalizes duplicates, and writes nothing", async () => {
  const existing = [
    { artistId, name: " Example  Hall ", city: "SAMPLE CITY" },
    { artistId: otherBand, name: "Example Loft", city: example.city }
  ];
  const { run, state } = fixture({ existing });
  const plan = await run([
    example,
    { ...example, name: "Example Loft", bookingEmail: "booking@example.com" },
    { ...example, name: "ｅxample  LOFT" },
    { ...example, city: "Model Town" }
  ]);
  assert.deepEqual(plan.rows, [
    { status: "skip_duplicate", reason: "Already in this band’s venues" },
    { status: "create" },
    { status: "skip_duplicate", reason: "Matches an earlier row in this CSV" },
    { status: "create" }
  ]);
  assert.equal(plan.createCount, 2);
  assert.equal(plan.contactCount, 1);
  assert.deepEqual(state, {
    reads: [{ artistId }], venues: existing, contacts: [], audit: [], transactions: 0
  });
});

test("invalid rows explain the first issue and do not reserve a duplicate key", async () => {
  const { run } = fixture();
  const result = await run([
    { ...example, city: " " },
    { ...example, capacity: -1 },
    { ...example, capacity: "300" },
    { ...example, website: "file:///example" },
    { ...example, bookingUrl: "https:example.com" },
    { ...example, bookingEmail: "invalid" },
    { ...example, contactName: "Example Team", contactKind: "invalid" },
    { ...example, contactKind: "promoter" },
    null,
    { ...example, artistId: otherBand },
    example
  ]);
  assert.equal(result.createCount, 1);
  for (const [index, field] of ["city", "capacity", "capacity", "website", "bookingUrl", "bookingEmail", "contactKind", "contactKind"].entries()) {
    assert.equal(result.rows[index].status, "invalid");
    assert.ok(result.rows[index].reason.startsWith(field));
  }
  assert.equal(result.rows[8].status, "invalid");
  assert.equal(result.rows[9].status, "invalid");
  assert.equal(result.rows[10].status, "create");
});

test("import writes only eligible venues, linked contacts and one audit in the transaction", async () => {
  const { run, state } = fixture({ role: "owner" });
  const rows = [{
    ...example, state: "Example State", capacity: 300,
    website: "https://example.com/hall", bookingUrl: "https://example.com/hall/apply",
    bookingEmail: "booking@example.com", notes: "Example load-in notes"
  }, {
    ...example, name: "Example Loft", contactName: "Example Contact", contactKind: "promoter"
  }, example, {}];
  const result = await run(rows, false);
  assert.deepEqual(result.rows.map(({ status }) => status), ["create", "create", "skip_duplicate", "invalid"]);
  assert.equal(result.createCount, 2);
  assert.equal(result.contactCount, 2);
  assert.equal(state.transactions, 1);
  const [hall, loft] = state.venues;
  assert.deepEqual(hall, {
    ...example, id: hall.id, artistId, region: "Example State", capacity: 300,
    notes: "Apply URL: https://example.com/hall/apply\nWebsite: https://example.com/hall\nExample load-in notes"
  });
  assert.deepEqual(state.contacts, [
    { artistId, venueId: hall.id, fullName: "Example Hall booking", email: "booking@example.com", contactKind: "venue_staff" },
    { artistId, venueId: loft.id, fullName: "Example Contact", email: null, contactKind: "promoter" }
  ]);
  assert.deepEqual(state.audit, [{
    artistId, aggregateId: artistId, aggregateType: "Artist", action: "venues.imported", severity: "info",
    actorLabel: operator.email, actorOperatorId: operator.id, metadata: { venueCount: 2, contactCount: 2 }
  }]);
  assert.equal((await run(rows, false)).createCount, 0);
  assert.equal(state.audit.length, 1);
});

test("rejects invalid batch envelopes before reading venues", async () => {
  const { run, state } = fixture();
  await assert.rejects(run(Array(501).fill(example)), { status: 400 });
  await assert.rejects(run([]), { status: 400 });
  await assert.rejects(run([example], "true"), { status: 400 });
  assert.deepEqual(state.reads, []);
  assert.equal(state.transactions, 0);
});

test("viewers and users without membership in the requested band get 403", async () => {
  const viewer = fixture({ role: "viewer" });
  const member = fixture();
  for (const dryRun of [true, false]) {
    await assert.rejects(viewer.run([example], dryRun), { status: 403 });
    await assert.rejects(member.run([example], dryRun, otherBand), { status: 403 });
  }
  for (const { state } of [viewer, member]) {
    assert.deepEqual(state.reads, []);
    assert.equal(state.transactions, 0);
  }
});

test("a conflicting import asks the operator to preview the current data", async () => {
  const { run } = fixture({ transactionError: { code: "P2034" } });
  await assert.rejects(run([example], false), { status: 409, message: /preview the CSV again/i });
});

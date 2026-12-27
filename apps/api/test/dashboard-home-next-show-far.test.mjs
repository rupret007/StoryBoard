import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import dashboardHome from "../dist/dashboard/dashboard-home.service.js";

const { DashboardHomeService } = dashboardHome;

const now = new Date("2030-06-01T12:00:00.000Z");
const artistId = "band-a";
const dayMs = 86_400_000;

function gig(overrides = {}) {
  return {
    id: "show-1",
    artistId,
    type: "gig",
    status: "confirmed",
    title: "Harbor Room",
    startsAt: new Date(+now + 21 * dayMs),
    timezone: "America/Chicago",
    locationName: "Harbor Room Chicago",
    venue: { artistId, name: "Harbor Room Chicago" },
    ...overrides
  };
}

function matches(row, where = {}) {
  if (where.artistId && row.artistId !== where.artistId) return false;
  if (typeof where.type === "string" && row.type !== where.type) return false;
  if (where.type?.in && !where.type.in.includes(row.type)) return false;
  if (typeof where.status === "string" && row.status !== where.status) return false;
  if (where.status?.notIn && where.status.notIn.includes(row.status)) return false;
  if (typeof where.id === "string" && row.id !== where.id) return false;
  if (where.id?.gt && !(row.id > where.id.gt)) return false;
  if (where.startsAt?.gte && !(row.startsAt instanceof Date && row.startsAt >= where.startsAt.gte)) return false;
  if (where.startsAt?.lt && !(row.startsAt instanceof Date && row.startsAt < where.startsAt.lt)) return false;
  return true;
}

function database(events) {
  const emptyList = async () => [];
  const zero = async () => 0;
  const byStart = (a, b) => (a.startsAt?.getTime() ?? 0) - (b.startsAt?.getTime() ?? 0)
    || String(a.id).localeCompare(String(b.id));
  function query({ where, select }) {
    return events.filter((row) => matches(row, where)).map(({ venue, ...row }) => ({
      ...row,
      venue: select.venue?.select.name && venue?.artistId === select.venue.where?.artistId
        ? { name: venue.name } : null
    }));
  }
  return {
    bookingOpportunity: { findMany: emptyList },
    task: { findMany: emptyList, count: zero },
    venue: { count: zero },
    contact: { count: zero },
    bookingCampaign: { findMany: emptyList },
    managerSettings: { findUnique: async () => null },
    merchItem: { findMany: emptyList, fields: { lowStockAt: "lowStockAt" } },
    memberUnavailability: { findMany: emptyList },
    memberUnavailabilityRule: { findMany: emptyList },
    song: { findMany: emptyList },
    dealOffer: { findMany: emptyList },
    bandEvent: {
      count: zero,
      findMany: async (args) => query(args),
      findFirst: async (args) => query(args).sort(byStart)[0] ?? null
    }
  };
}

function service(db) {
  return new DashboardHomeService(
    { client: db },
    {
      getApprovalAttention: async () => ({ pendingDecision: 0 }),
      getInsights: async () => ({ bookingHealth: { score: 100, label: "Healthy", factors: [] }, priorityActions: [] })
    },
    { today: async () => ({}), whatsWorking: async () => ({ artistId }) },
    { get: async () => ({ artistId }) },
    { list: async () => ({ suggestedCount: 0, rows: [] }) },
    { read: async () => ({ artistId }) },
    { view: async () => ({ artistId, settings: {}, canEdit: false, today: {}, inQuietHours: false }) }
  );
}

test("Home names the next confirmed show with its date and venue when it is 21 days out", async () => {
  const result = await service(database([gig()])).read(artistId, "operator", "owner", now);
  assert.ok(result.readiness, "a confirmed show three weeks out must still produce a next-show model");
  assert.equal(result.readiness.eventId, "show-1");
  assert.equal(result.readiness.title, "Harbor Room");
  assert.equal(result.readiness.startsAt, new Date(+now + 21 * dayMs).toISOString());
  assert.equal(result.readiness.timezone, "America/Chicago");
  assert.equal(result.readiness.venueName, "Harbor Room Chicago");
});

test("a far-off hold is not promoted to the next show", async () => {
  const result = await service(database([gig({ status: "hold" })])).read(artistId, "operator", "owner", now);
  assert.equal(result.readiness, null);
});

test("Home keeps the band's linked venue as a confirmed show starts", async () => {
  const event = gig({ startsAt: now, locationName: null });
  const home = service(database([event]));
  for (const offset of [-1, 1]) {
    const { readiness } = await home.read(artistId, "operator", "owner", new Date(+now + offset));
    assert.equal(readiness.eventId, event.id);
    assert.equal(readiness.venueName, event.venue.name);
  }
});

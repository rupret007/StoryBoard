import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import dashboardHome from "../dist/dashboard/dashboard-home.service.js";
import controllers from "../dist/dashboard/dashboard.controller.js";
import authModule from "../dist/auth/auth.service.js";
import authControllers from "../dist/auth/auth.controller.js";

const { DashboardHomeService } = dashboardHome;
const { DashboardController } = controllers;
const { AuthService } = authModule;
const { AuthController } = authControllers;

const now = new Date("2030-06-01T12:00:00.000Z");
const artistId = "band-a";

function gig(overrides = {}) {
  return {
    id: "show-1",
    artistId,
    type: "gig",
    status: "confirmed",
    title: "Metro Friday",
    startsAt: new Date("2030-06-16T01:30:00.000Z"),
    timezone: "America/Chicago",
    locationName: "Metro Chicago",
    loadInAt: new Date("2030-06-16T00:30:00.000Z"),
    setlistId: "set-1",
    venue: { name: "Metro Chicago" },
    setlist: { id: "set-1", name: "Friday set", artistId },
    productionNotes: "Private door split 80/20",
    travelNotes: "Private van note",
    hospitalityNotes: "Private green room",
    ...overrides
  };
}

function matches(row, where = {}) {
  if (where.artistId && row.artistId !== where.artistId) return false;
  if (typeof where.type === "string" && row.type !== where.type) return false;
  if (where.type?.in && !where.type.in.includes(row.type)) return false;
  if (typeof where.status === "string" && row.status !== where.status) return false;
  if (where.status?.not && row.status === where.status.not) return false;
  if (where.status?.notIn && where.status.notIn.includes(row.status)) return false;
  if (typeof where.id === "string" && row.id !== where.id) return false;
  if (where.id?.gt && !(row.id > where.id.gt)) return false;
  if (where.startsAt?.gte && !(row.startsAt instanceof Date && row.startsAt >= where.startsAt.gte)) return false;
  if (where.startsAt?.lt && !(row.startsAt instanceof Date && row.startsAt < where.startsAt.lt)) return false;
  return true;
}

function database(events, { failFindFirst = false } = {}) {
  const calls = [];
  const track = (name, impl) => async (...args) => {
    calls.push(name);
    return impl(...args);
  };
  const emptyList = track("findMany", async () => []);
  const zero = track("count", async () => 0);
  const client = {
    bookingOpportunity: { findMany: track("bookingOpportunity.findMany", async () => []) },
    task: { findMany: emptyList, count: zero },
    venue: { count: zero },
    contact: { count: zero },
    bookingCampaign: { findMany: emptyList },
    managerSettings: { findUnique: track("managerSettings.findUnique", async () => null) },
    merchItem: { findMany: emptyList, fields: { lowStockAt: "lowStockAt" } },
    memberUnavailability: { findMany: emptyList },
    memberUnavailabilityRule: { findMany: emptyList },
    song: { findMany: emptyList },
    dealOffer: { findMany: emptyList },
    bandEvent: {
      count: zero,
      findMany: track("bandEvent.findMany", async ({ where } = {}) => events.filter((row) => matches(row, where))),
      findFirst: track("bandEvent.findFirst", async ({ where, orderBy } = {}) => {
        if (failFindFirst) throw new Error("offline");
        const rows = events.filter((row) => matches(row, where)).sort((a, b) => {
          const start = (a.startsAt?.getTime() ?? 0) - (b.startsAt?.getTime() ?? 0);
          if (start) return start;
          return String(a.id).localeCompare(String(b.id));
        });
        void orderBy;
        return rows[0] ?? null;
      })
    }
  };
  return { client, calls };
}

function service(db, spies = {}) {
  return new DashboardHomeService(
    db,
    {
      getApprovalAttention: spies.attention ?? (async () => ({ pendingDecision: 0 })),
      getInsights: spies.insights ?? (async () => ({ bookingHealth: { score: 100, label: "Healthy", factors: [] }, priorityActions: [] }))
    },
    { today: spies.today ?? (async () => ({})), whatsWorking: spies.working ?? (async () => ({ artistId })) },
    { get: spies.setup ?? (async () => ({ artistId })) },
    { list: spies.network ?? (async () => ({ suggestedCount: 0, rows: [] })) },
    { read: spies.scorecard ?? (async () => ({ artistId })) },
    { view: spies.automation ?? (async () => ({ artistId, settings: {}, canEdit: false, today: {}, inQuietHours: false })) }
  );
}

test("a viewer Home aggregate skips management queries and still returns the confirmed gig", async () => {
  const db = database([gig()]);
  const spies = {
    attention: async () => { db.calls.push("attention"); return { pendingDecision: 3 }; },
    insights: async () => { db.calls.push("insights"); return {}; },
    today: async () => { db.calls.push("manager.today"); return {}; },
    working: async () => { db.calls.push("manager.whatsWorking"); return {}; },
    setup: async () => { db.calls.push("setup"); return {}; },
    network: async () => { db.calls.push("networking"); return { suggestedCount: 0, rows: [] }; },
    scorecard: async () => { db.calls.push("scorecard"); return { artistId }; },
    automation: async () => { db.calls.push("automation"); return {}; }
  };
  const result = await service(db, spies).read(artistId, "operator", "viewer", now);
  assert.deepEqual(Object.keys(result).sort(), ["artistId", "bandmateShow", "generatedAt"]);
  assert.equal(result.bandmateShow.state, "ready");
  assert.equal(result.bandmateShow.show.venueName, "Metro Chicago");
  assert.equal(result.bandmateShow.show.loadInAt, "2030-06-16T00:30:00.000Z");
  assert.equal(result.bandmateShow.show.setlistName, "Friday set");
  assert.equal(result.bandmateShow.show.timezone, "America/Chicago");
  assert.equal("productionNotes" in result.bandmateShow.show, false);
  assert.equal("stats" in result, false);
  assert.equal("today" in result, false);
  assert.equal("bandWeek" in result, false);
  assert.equal("pitches" in result, false);
  assert.deepEqual(db.calls, ["bandEvent.findFirst"]);
});

test("GET /dashboard/home returns the viewer JSON without management fields", async () => {
  const db = database([gig()]);
  const dashboard = service(db);
  const controller = new DashboardController(db, { resolveArtistId: async () => artistId }, null,
    { getRole: async () => "viewer" }, dashboard);
  const result = await controller.home({ id: "operator" }, {}, artistId);
  const json = JSON.parse(JSON.stringify(result));
  assert.equal(json.artistId, artistId);
  assert.equal(json.bandmateShow.show.title, "Metro Friday");
  assert.equal(json.stats, undefined);
  assert.equal(json.today, undefined);
  assert.equal(json.insights, undefined);
  assert.equal(json.bandWeek, undefined);
  assert.equal(json.pitches, undefined);
  assert.equal(json.networkLeads, undefined);
  assert.equal(json.whatsWorking, undefined);
  assert.equal(json.automation, undefined);
  assert.equal(json.scorecard, undefined);
  assert.doesNotMatch(JSON.stringify(json), /productionNotes|travelNotes|hospitalityNotes|Private door/);
});

test("an owner Home read still loads management sections and the bandmate gig", async () => {
  const db = database([gig()]);
  let attention = 0;
  const result = await service(db, {
    attention: async () => { attention += 1; return { pendingDecision: 1 }; }
  }).read(artistId, "operator", "owner", now);
  assert.equal(attention, 1);
  assert.ok(db.calls.includes("bookingOpportunity.findMany"));
  assert.ok(db.calls.includes("managerSettings.findUnique"));
  assert.equal(result.bandmateShow.show.eventId, "show-1");
  assert.equal(result.stats.pendingApprovals, 1);
});

test("the next confirmed gig wins over an earlier hold, cancelled show, undated row, other band and a date next month", async () => {
  const later = new Date("2030-07-20T01:30:00.000Z");
  const db = database([
    gig({ id: "hold-1", status: "hold", title: "Hold Room", startsAt: new Date("2030-06-02T01:30:00.000Z") }),
    gig({ id: "cancel-1", status: "cancelled", title: "Cancelled Room", startsAt: new Date("2030-06-03T01:30:00.000Z") }),
    gig({ id: "undated-1", title: "No Date Room", startsAt: null }),
    gig({ id: "foreign-1", artistId: "band-b", title: "Foreign Hall", startsAt: new Date("2030-06-04T01:30:00.000Z") }),
    gig({ id: "july-b", title: "July Later", startsAt: later }),
    gig({ id: "july-a", title: "July Confirmed", startsAt: later, locationName: "July Hall" })
  ]);
  const result = await service(db).read(artistId, "operator", "viewer", now);
  assert.equal(result.bandmateShow.state, "ready");
  assert.equal(result.bandmateShow.show.eventId, "july-a");
  assert.equal(result.bandmateShow.show.title, "July Confirmed");
  assert.equal(result.bandmateShow.show.venueName, "July Hall");
  assert.equal(result.bandmateShow.show.timezone, "America/Chicago");
});

test("a failed confirmed-gig query stays unavailable and does not use a hold from the week window", async () => {
  const db = database([
    gig({ id: "hold-1", status: "hold", title: "Hold Room", startsAt: new Date("2030-06-02T01:30:00.000Z") })
  ], { failFindFirst: true });
  const viewer = await service(db).read(artistId, "operator", "viewer", now);
  assert.equal(viewer.bandmateShow, null);
  const owner = await service(database([
    gig({ id: "hold-1", status: "hold", title: "Hold Room", startsAt: new Date("2030-06-02T01:30:00.000Z") })
  ], { failFindFirst: true })).read(artistId, "operator", "owner", now);
  assert.equal(owner.bandmateShow, null);
  assert.equal(owner.bandWeek?.nextShow?.id ?? null, "hold-1");
});

test("an empty confirmed calendar is empty even when a hold is on the books", async () => {
  const db = database([
    gig({ id: "hold-1", status: "hold", title: "Hold Room", startsAt: new Date("2030-06-02T01:30:00.000Z") })
  ]);
  const result = await service(db).read(artistId, "operator", "member", now);
  assert.equal(result.bandmateShow.state, "empty");
  assert.equal(result.bandmateShow.show, null);
});

function managementDb(role) {
  const calls = [];
  const track = (name, impl) => async (...args) => {
    calls.push(name);
    return impl(...args);
  };
  const client = {
    artistMembership: {
      findUnique: track("artistMembership.findUnique", async () => ({ role, artistId, operatorId: "operator" })),
      findMany: track("artistMembership.findMany", async () => [{
        artistId, role, artist: { id: artistId, name: "Band A", slug: "band-a" }
      }])
    },
    operator: {
      findUnique: track("operator.findUnique", async () => ({ id: "operator", email: "viewer@example.test", name: "Viewer" }))
    },
    approvalRequest: { count: track("approvalRequest.count", async () => 4) },
    integrationConnection: { findUnique: track("integrationConnection.findUnique", async () => ({
      status: "active", accountLabel: "band@example.test", scopes: [], encryptedSecrets: "cipher"
    })) },
    personalGoogleConnection: { findUnique: track("personalGoogleConnection.findUnique", async () => null) },
    bandEvent: {
      findFirst: track("bandEvent.findFirst", async () => gig()),
      findMany: track("bandEvent.findMany", async () => []),
      count: track("bandEvent.count", async () => 0)
    },
    bookingOpportunity: { findMany: track("bookingOpportunity.findMany", async () => []) },
    task: { findMany: track("task.findMany", async () => []), count: track("task.count", async () => 0) },
    venue: { count: track("venue.count", async () => 0) },
    contact: { count: track("contact.count", async () => 0) },
    bookingCampaign: { findMany: track("bookingCampaign.findMany", async () => []) },
    managerSettings: { findUnique: track("managerSettings.findUnique", async () => null) },
    merchItem: { findMany: track("merchItem.findMany", async () => []), fields: { lowStockAt: "lowStockAt" } },
    memberUnavailability: { findMany: track("memberUnavailability.findMany", async () => []) },
    memberUnavailabilityRule: { findMany: track("memberUnavailabilityRule.findMany", async () => []) },
    song: { findMany: track("song.findMany", async () => []) },
    dealOffer: { findMany: track("dealOffer.findMany", async () => []) }
  };
  return { client, calls };
}

test("a viewer Home session skips approval-attention and Google connection reads", async () => {
  const db = managementDb("viewer");
  const auth = new AuthService({ get: () => undefined, getOrThrow: () => "secret" }, db, null);
  const me = await auth.getMe("operator", { currentArtistId: artistId });
  const shell = await auth.shell({ id: "operator", email: "viewer@example.test", name: "Viewer" }, artistId, me.memberships[0].role);
  const home = await service(db).read(artistId, "operator", "viewer", now);
  const controller = new AuthController(
    {
      getMe: async () => me,
      shell: (operator, id, role) => auth.shell(operator, id, role)
    },
    { getOrThrow: () => "https://example.test" },
    {},
    {}
  );
  const session = await controller.me(
    { id: "operator", email: "viewer@example.test", name: "Viewer" },
    { storyboardSession: { currentArtistId: artistId } },
    "1"
  );
  assert.equal(shell.approvalAttention, null);
  assert.equal(shell.gmail, null);
  assert.equal(session.shell.approvalAttention, null);
  assert.equal(session.shell.gmail, null);
  assert.equal(home.bandmateShow.show.venueName, "Metro Chicago");
  assert.equal("stats" in home, false);
  assert.equal("today" in home, false);
  assert.equal(db.calls.includes("approvalRequest.count"), false);
  assert.equal(db.calls.includes("integrationConnection.findUnique"), false);
  assert.equal(db.calls.includes("personalGoogleConnection.findUnique"), false);
  assert.deepEqual(db.calls.filter((name) => name === "bandEvent.findFirst"), ["bandEvent.findFirst"]);
  assert.doesNotMatch(JSON.stringify({ session, home }), /pendingDecision|accountLabel|cipher|band@example/);
});

test("a viewer shell lookup without a passed role still skips management reads", async () => {
  const db = managementDb("viewer");
  const auth = new AuthService({ get: () => undefined, getOrThrow: () => "secret" }, db, null);
  const shell = await auth.shell({ id: "operator", email: "viewer@example.test", name: "Viewer" }, artistId);
  assert.equal(shell.approvalAttention, null);
  assert.equal(shell.gmail, null);
  assert.equal(db.calls.includes("artistMembership.findUnique"), true);
  assert.equal(db.calls.includes("approvalRequest.count"), false);
  assert.equal(db.calls.includes("integrationConnection.findUnique"), false);
});

test("an owner shell still reads approval attention and Google connection status", async () => {
  const db = managementDb("owner");
  const auth = new AuthService({ get: () => undefined, getOrThrow: () => "secret" }, db, null);
  const shell = await auth.shell({ id: "operator", email: "owner@example.test", name: "Owner" }, artistId, "owner");
  assert.ok(db.calls.includes("approvalRequest.count"));
  assert.ok(db.calls.includes("integrationConnection.findUnique"));
  assert.equal(typeof shell.approvalAttention?.pendingDecision, "number");
  assert.equal(shell.gmail?.googleConnection?.status, "active");
});

test("GET /dashboard/home is one aggregate read", async () => {
  const db = database([gig()]);
  let reads = 0;
  const dashboard = service(db);
  const original = dashboard.read.bind(dashboard);
  dashboard.read = async (...args) => {
    reads += 1;
    return original(...args);
  };
  const controller = new DashboardController(db, { resolveArtistId: async () => artistId }, null,
    { getRole: async () => "viewer" }, dashboard);
  await controller.home({ id: "operator" }, {}, artistId);
  assert.equal(reads, 1);
});

test("the browser Home fixture records aggregate reads without production instrumentation", async () => {
  const { readFileSync } = await import("node:fs");
  const fixture = readFileSync(new URL("./fixtures/home-automation-outage.cjs", import.meta.url), "utf8");
  const serviceSource = readFileSync(new URL("../src/dashboard/dashboard-home.service.ts", import.meta.url), "utf8");
  const controller = readFileSync(new URL("../src/dashboard/dashboard.controller.ts", import.meta.url), "utf8");
  assert.match(fixture, /DashboardHomeService/);
  assert.match(fixture, /test-results\/bandmate-home/);
  assert.match(fixture, /\.reads/);
  assert.match(fixture, /\.unavailable/);
  assert.match(fixture, /\^\[A-Za-z0-9_-\]\{1,128\}\$/);
  assert.doesNotMatch(fixture, /process\.env\.[A-Z0-9_]*(DIR|PATH|FILE)/);
  assert.doesNotMatch(serviceSource, /test-results|bandmate-home|\.reads|\.unavailable|appendFile/);
  assert.doesNotMatch(controller, /test-results|bandmate-home|\.reads|\.unavailable|appendFile/);
  assert.match(controller, /return this\.dashboard\.read\(artistId, operator\.id, role\);/);
});

test("Admin Home shows the next confirmed gig 21 days out with its date and venue", async () => {
  const startsAt = new Date(now.getTime() + 21 * 86_400_000);
  const show = gig({ title: "Summer Matinee", startsAt, locationName: null, setlist: null, setlistId: null });
  const home = await service(database([show])).read(artistId, "operator", "owner", now);

  assert.equal(home.bandWeek?.nextShow?.title, show.title);
  assert.deepEqual(home.bandWeek.nextShow.startsAt, startsAt);
  assert.equal(home.bandWeek.nextShow.timezone, show.timezone);
  assert.equal(home.bandWeek.nextShow.locationName, show.venue.name);
  assert.equal(home.readiness?.title, show.title);
  assert.equal(home.readiness.showDayHref, "/show-day?eventId=show-1");
});

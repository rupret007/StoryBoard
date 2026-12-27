import { guardrailStore, isolatedGuardrails } from "./guardrail-store.mjs";
import { boundFixture, decisionFixture, review } from "./helpers/approval-review.mjs";
import "reflect-metadata";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import test, { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RequestMethod } from "@nestjs/common";
import {
  CONTROLLER_WATERMARK, CUSTOM_ROUTE_ARGS_METADATA, GUARDS_METADATA, METHOD_METADATA,
  MODULE_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA
} from "@nestjs/common/constants.js";
import { RouteParamtypes } from "@nestjs/common/enums/route-paramtypes.enum.js";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { APP_GUARD, MetadataScanner } from "@nestjs/core";
import { defaultBookingAgentSettings, defaultWorkflowNotifyPrefs } from "@storyboard/shared";
import guardModule from "../dist/auth/session-auth.guard.js";
import membershipModule from "../dist/auth/membership.service.js";
import roleModule from "../dist/auth/role-policy.service.js";
import { outsideArtistPolicy, ownerGets, personalWrites, publicRoutes } from "./route-exemption-reasons.mjs";

const { SessionAuthGuard } = guardModule;
const { MembershipService } = membershipModule;
const { RolePolicyService } = roleModule;
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const load = async (path) => (await import(pathToFileURL(join(dist, path)).href)).default;

function moduleGraph(root) {
  const modules = new Set();
  function visit(ref) {
    const Type = ref.module ?? ref;
    if (modules.has(ref)) return;
    modules.add(ref);
    for (const imported of [
      ...(Reflect.getMetadata(MODULE_METADATA.IMPORTS, Type) ?? []), ...(ref.imports ?? [])
    ]) visit(imported);
  }
  visit(root);
  return [...modules];
}

const controllerFiles = readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".controller.js"));
const controllers = new Set();
for (const { parentPath, name } of controllerFiles) {
  const exports = await load(join(parentPath.slice(dist.length), name));
  for (const Type of Object.values(exports)) {
    if (typeof Type === "function" && Reflect.getMetadata(CONTROLLER_WATERMARK, Type)) controllers.add(Type);
  }
}

function routesFor(Type) {
  const routes = [];
  for (const name of new MetadataScanner().getAllMethodNames(Type.prototype)) {
    const handler = Type.prototype[name];
    if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
    const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler)];
    for (const prefix of [Reflect.getMetadata(PATH_METADATA, Type)].flat()) {
      for (const path of [Reflect.getMetadata(PATH_METADATA, handler)].flat()) {
        const key = `${method} /${[prefix, path].join("/").split("/").filter(Boolean).join("/")}`;
        routes.push({ Type, name, handler, method, key });
      }
    }
  }
  return routes;
}

async function configuredModules() {
  // Read the module graph without loading .env, constructing providers or starting Nest.
  const config = mock.method(ConfigModule, "forRoot", () => ({ module: ConfigModule }));
  try {
    const { AppModule } = await load("app.module.js");
    return moduleGraph(AppModule);
  } finally {
    config.mock.restore();
  }
}

const modules = await configuredModules();
for (const ref of modules) {
  for (const Type of Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, ref.module ?? ref) ?? []) controllers.add(Type);
}
const routes = [...controllers].flatMap(routesFor);
import { routes as sourceRoutes } from "./artist-routes.mjs";

test("AST inventory matches compiled Nest methods including explicit HEAD", () => {
  assert.deepEqual(sourceRoutes.map(r => r.key).sort(), routes.map(r => r.key).sort());
});

const routeByKey = new Map(routes.map((route) => [route.key, route]));

test("session guard metadata and exact public route exceptions", () => {
  assert.ok(routes.length > 0, "Expected compiled controller routes");
  assert.equal(routeByKey.size, routes.length, "Expected unique method/path pairs");
  const providers = modules.flatMap((ref) => [
    ...(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, ref.module ?? ref) ?? []),
    ...(ref.providers ?? [])
  ]);
  const globalGuard = providers.some((provider) => provider.provide === APP_GUARD &&
    (provider.useClass === SessionAuthGuard || provider.useExisting === SessionAuthGuard));
  const seenPublic = new Set();
  const missingGuards = [];
  for (const { Type, handler, key } of routes) {
    const guards = [Type, handler].flatMap((target) => Reflect.getMetadata(GUARDS_METADATA, target) ?? []);
    if (globalGuard || guards.includes(SessionAuthGuard)) continue;
    if (publicRoutes.has(key)) seenPublic.add(key);
    else missingGuards.push(`${key} (${Type.name})`);
  }
  assert.deepEqual(missingGuards, [], "Routes without SessionAuthGuard or a public exception");
  assert.deepEqual([...seenPublic].sort(), [...publicRoutes.keys()].sort(), "Review stale public exceptions");
  for (const key of [...outsideArtistPolicy.keys(), ...personalWrites.keys(), ...ownerGets]) {
    assert.ok(routeByKey.has(key), `Review stale policy entry: ${key}`);
  }
});

const BAND_A = "test-band-a";
const BAND_B = "test-band-b";
const actor = { id: "operator-a", email: "operator-a@example.com", name: null };
const other = { id: "operator-b", email: "operator-b@example.com", name: null };

function status(code, message) {
  return (error) => {
    assert.equal(error?.getStatus?.(), code, error?.stack);
    if (message) assert.equal(error.message, message);
    return true;
  };
}

function unexpected(name) {
  return new Proxy({}, {
    get(_target, property) {
      return () => assert.fail(`Unexpected ${name}.${String(property)}`);
    }
  });
}

// Apply the query's actual predicates to rows from both bands. A missing
// artist predicate therefore lets Band B through. Unsupported filters fail loud.
function matches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (key === "OR") return value.some((branch) => matches(row, branch));
    if (key === "AND") return value.every((branch) => matches(row, branch));
    if (value === null || typeof value !== "object" || value instanceof Date) return row[key] === value;
    if ("some" in value) {
      assert.deepEqual(Object.keys(value), ["some"]);
      assert.ok(Array.isArray(row[key]), "Expected a list for " + key);
      return row[key].some((related) => matches(related, value.some));
    }
    if ("none" in value) return !row[key].some((related) => matches(related, value.none));
    if ("is" in value) return row[key] === null && value.is === null;
    if ("isNot" in value) return row[key] !== null && !matches(row[key], value.isNot);
    if (row[key] && typeof row[key] === "object" && !(row[key] instanceof Date)) return matches(row[key], value);
    const checks = {
      equals: (expected) => value.mode === "insensitive" ? row[key]?.toUpperCase() === expected.toUpperCase() : row[key] === expected,
      mode: (mode) => mode === "insensitive",
      in: (list) => list.includes(row[key]), notIn: (list) => !list.includes(row[key]),
      not: (other) => row[key] !== other, gt: (min) => row[key] > min, gte: (min) => row[key] >= min, lt: (max) => row[key] < max,
      lte: (max) => row[key] <= max,
      startsWith: (prefix) => String(row[key]).startsWith(prefix)
    };
    return Object.entries(value).every(([operator, operand]) => {
      if (!(operator in checks)) assert.fail(`Unsupported test predicate for ${key}: ${operator}`);
      return checks[operator](operand);
    });
  });
}

function readRows(rows) {
  const findMany = async ({ where, skip = 0, take = rows.length }) =>
    rows.filter((row) => matches(row, where)).slice(skip, skip + take);
  const findFirst = async (query) => (await findMany(query))[0] ?? null;
  return {
    findMany, findFirst, findUnique: findFirst,
    count: async ({ where }) => rows.filter((row) => matches(row, where)).length
  };
}

function bandRows(model, fields = {}) {
  return [BAND_A, BAND_B].map((artistId, index) => ({
    id: `${model}-${index + 1}`, artistId, ...fields
  }));
}

test("booking loop offers, holds, stalled conversations and shows only include the requested band", async () => {
  const { bookingPipelineActions } = await load("booking/booking-pipeline-actions.js");
  const now = new Date("2030-12-02T12:00:00Z");
  const day = (date) => new Date(`2030-${date}T12:00:00Z`);
  const models = {
    venue: readRows([]),
    dealOffer: readRows(bandRows("offer", { status: "proposed", title: "Example Offer", expiresAt: day("12-11") })),
    bookingOpportunity: readRows([
      ...bandRows("hold", { stage: "hold", title: "Example Hold", targetDate: null }),
      ...bandRows("stalled", { stage: "conversation", title: "Example Conversation",
        updatedAt: day("11-20"), bookingProspects: [], campaignRecipients: [] })
    ]),
    bandEvent: readRows([
      ...bandRows("advance", { status: "confirmed", type: "gig", title: "Example Advance",
        startsAt: day("12-10"), loadInAt: null, doorsAt: null }),
      ...bandRows("settle", { status: "confirmed", type: "gig", title: "Example Settlement",
        startsAt: day("11-27"), settlement: null })
    ])
  };
  const plan = await bookingPipelineActions(models, BAND_A, now, Promise.resolve([]), { artistId: BAND_A }, {});
  for (const [key, step] of Object.entries(plan)) {
    assert.equal(step.count, 1, key);
    assert.deepEqual(step.items.map(({ id }) => id), [`${key.replace(/s$/, "")}-1`]);
  }
});

function database(models = {}, role = "member") {
  const memberships = [
    { operatorId: actor.id, artistId: BAND_A, role },
    { operatorId: other.id, artistId: BAND_B, role: "owner" }
  ];
  const client = {
    ...decisionFixture(models.approvalRequest?.findFirst),
    ...models,
    artistMembership: {
      ...readRows(memberships),
      findUnique: ({ where }) => readRows(memberships).findFirst({ where: where.operatorId_artistId })
    },
    $transaction: async (fn) => fn(client)
  };
  return { client };
}

function invoke(routeKey, overrides = {}) {
  const { Type, name, handler } = routeByKey.get(routeKey);
  const {
    prisma = database(), dependencies = {}, operator = actor, target = BAND_A,
    currentArtistId = BAND_A, params = {}, query = {}, body = {}, reply = unexpected("reply")
  } = overrides;
  const membership = new MembershipService(prisma);
  const roles = new RolePolicyService(prisma);
  const context = {
    ...dependencies, MembershipService: membership, RolePolicyService: roles, PrismaService: prisma
  };
  const controller = new Type(...Reflect.getMetadata("design:paramtypes", Type).map(
    (Dep) => context[Dep.name] ?? unexpected(Dep.name)
  ));
  const headers = { "x-artist-id": target };
  if (target === null) delete headers["x-artist-id"];
  const req = { storyboardSession: { currentArtistId }, storyboardOperator: operator, headers };
  const sources = {
    [RouteParamtypes.REQUEST]: req, [RouteParamtypes.RESPONSE]: reply,
    [RouteParamtypes.BODY]: body, [RouteParamtypes.QUERY]: query,
    [RouteParamtypes.PARAM]: params, [RouteParamtypes.HEADERS]: headers
  };
  const args = [];
  for (const [key, { index, data, factory }] of Object.entries(Reflect.getMetadata(ROUTE_ARGS_METADATA, Type, name) ?? {})) {
    const [type] = key.split(":");
    if (type.endsWith(CUSTOM_ROUTE_ARGS_METADATA)) {
      args[index] = factory(data, { switchToHttp: () => ({ getRequest: () => req }) });
    } else {
      assert.ok(Object.hasOwn(sources, type), `Unsupported argument in ${routeKey}: ${key}`);
      args[index] = typeof data === "string" ? sources[type][data] : sources[type];
    }
  }
  return handler.apply(controller, args);
}

const { ArtistsService } = await load("artists/artists.service.js");
const { AuditService } = await load("audit/audit.service.js");
const { InvitesService } = await load("memberships/invites.service.js");
const { MembershipsAdminService } = await load("memberships/memberships-admin.service.js");
const { OnboardingService } = await load("memberships/onboarding.service.js");

function accessFixture(route, role, target) {
  const artist = readRows([
    { id: BAND_A, name: "Test Band A", slug: "test-band-a" },
    { id: BAND_B, name: "Test Band B", slug: "default" }
  ]);
  const prisma = database({ artist }, role);
  const roles = new RolePolicyService(prisma);
  const audit = unexpected("audit");
  const dependencies = {
    ApprovalsService: { auditRefusal: async () => {} },
    ArtistsService: new ArtistsService(prisma),
    InvitesService: new InvitesService(prisma, audit, roles),
    MembershipsAdminService: new MembershipsAdminService(prisma, audit, roles),
    OnboardingService: new OnboardingService(prisma, audit)
  };
  if (route === "PATCH /memberships" && target === BAND_A && role === "viewer") {
    dependencies.AnalyticsService = {
      captureFor(_actor, band, event, properties) {
        assert.equal(band, BAND_A);
        assert.equal(event, "role_change_outcome");
        assert.deepEqual(properties, { next_role: "viewer", outcome: "denied" });
      }
    };
  }
  if (route === "GET /integrations/google/authorize") {
    dependencies.ConfigService = new ConfigService({
      GOOGLE_CLIENT_ID: "example-client", GOOGLE_CLIENT_SECRET: "example-placeholder",
      GOOGLE_REDIRECT_URI: "https://example.com/callback"
    });
    dependencies.SecretBox = { configured: () => true };
  }

  return {
    prisma, dependencies, target,
    params: {
      ...Object.fromEntries([...route.matchAll(/:(\w+)/g)].map(([, name]) => [name, `test-${name}`])),
      provider: "meta"
    },
    query: ({
      "GET /booking-prospects/discover": { city: "Test City" },
      "GET /booking-agent/actions": {},
      "GET /booking-agent/replies": {},
      "GET /booking-agent/audit": {},
      "GET /usage/export.csv": { month: "2042-06" },
      "GET /events/calendar": { from: "2042-06-01", to: "2042-06-30" },
      "GET /rehearsals": { from: "2042-06-01", to: "2042-06-30" },
      "GET /rehearsals/suggestions": { from: "2042-06-01", to: "2042-06-30", startTime: "19:00", timezone: "UTC" }
    })[route] ?? { artistId: target, operatorId: other.id },
    body: route === "POST /booking-agent/kill-switch" ? { engaged: true } :
      { artistId: target, sourceArtistId: target, operatorId: other.id,
        name: "Test Band", role: "viewer", email: other.email }
  };
}

test("band selection cannot grant access to platform job history", async () => {
  for (const target of [BAND_A, BAND_B]) {
    await assert.rejects(async () => invoke("GET /admin/jobs", {
      target,
      dependencies: { ConfigService: { get: () => "platform-admin@example.test" } }
    }), status(403));
  }
});

test("band selection cannot grant access to the platform band console", async () => {
  for (const target of [BAND_A, BAND_B]) {
    await assert.rejects(async () => invoke("GET /admin/bands", {
      target,
      dependencies: { ConfigService: { get: () => "platform-admin@example.test" } }
    }), status(403));
    await assert.rejects(async () => invoke("PATCH /admin/bands/:artistId/kill-switches", {
      target,
      params: { artistId: BAND_A },
      body: { aiDisabled: true },
      dependencies: { ConfigService: { get: () => "platform-admin@example.test" } }
    }), status(403));
  }
});

test("every artist-scoped handler rejects a band outside the operator's memberships", async (t) => {
  const scoped = routes.filter(({ key }) => !publicRoutes.has(key) && !outsideArtistPolicy.has(key));
  for (const { key } of scoped) {
    await t.test(key, () => assert.rejects(async () => invoke(key, accessFixture(key, "member", BAND_B)), status(403)));
  }
});

test("every artist-scoped mutation with a band write policy rejects a viewer", async (t) => {
  const candidates = routes.filter(({ key, method }) => !publicRoutes.has(key) && !outsideArtistPolicy.has(key) &&
    !personalWrites.has(key) && (!["GET", "HEAD", "OPTIONS"].includes(method) || ownerGets.has(key)));
  for (const { key } of candidates) {
    await t.test(key, () => assert.rejects(async () => invoke(key, accessFixture(key, "viewer", BAND_A)), status(403)));
  }
  const killSwitch = accessFixture("POST /booking-agent/kill-switch", "viewer", BAND_A);
  killSwitch.body.engaged = false;
  await assert.rejects(async () => invoke("POST /booking-agent/kill-switch", killSwitch), status(403));
});

test("members cannot reach owner comment reads or decisions before the service", async () => {
  for (const key of [
    "GET /manager/social-inbox/comment-alerts",
    "GET /manager/social-inbox/comment-review/:draftId",
    "POST /manager/social-inbox/comment-review/:draftId/revise",
    "POST /manager/social-inbox/comment-review/:draftId/approve"
  ]) {
    await assert.rejects(async () => invoke(key, accessFixture(key, "member", BAND_A)), status(403, "Owner only"));
  }
});

test("members cannot change owner-only escalation, Telegram, credential or booking-agent controls", async () => {
  for (const key of [
    "POST /llm-credentials", "PATCH /workflow/escalation", "PATCH /workflow/telegram", "POST /workflow/telegram/registration-token",
    "POST /booking-agent/tick", "POST /booking-agent/replies/ingest", "PUT /booking-agent/settings",
    "GET /booking-agent/sending-health", "DELETE /integrations/connections/:provider",
    "POST /integrations/connections/health", "POST /social/connections/check",
    "GET /artists/export.zip", "GET /artists/deletion", "POST /artists/deletion", "POST /artists/deletion/cancel"
  ]) {
    await assert.rejects(async () => invoke(key, accessFixture(key, "member", BAND_A)), status(403, "Owner only"));
  }
  const release = accessFixture("POST /booking-agent/kill-switch", "member", BAND_A);
  release.body.engaged = false;
  await assert.rejects(() => invoke("POST /booking-agent/kill-switch", release), status(403));
});

test("a shared dev login cannot check or disconnect stored credentials", async () => {
  for (const key of ["POST /llm-credentials", "DELETE /integrations/connections/:provider", "POST /integrations/connections/health", "POST /social/connections/check"]) {
    const input = accessFixture(key, "owner", BAND_A);
    input.operator = { ...actor, devBypass: true };
    await assert.rejects(async () => invoke(key, input), status(403));
  }
});

test("an owner can refresh sending health only for the resolved band", async () => {
  const key = "GET /booking-agent/sending-health";
  const input = accessFixture(key, "owner", BAND_A);
  const expected = { ready: false, checks: [], checkedAt: "2031-06-02T12:00:00Z" };
  input.dependencies.SendingHealthService = { refresh: async (id) => {
    assert.equal(id, BAND_A);
    return expected;
  } };
  assert.deepEqual(await invoke(key, input), expected);
});

test("Google authorization gives the same forbidden response for foreign and missing bands", async () => {
  const key = "GET /integrations/google/authorize";
  for (const target of [BAND_B, "test-band-missing"]) {
    await assert.rejects(() => invoke(key, accessFixture(key, "member", target)),
      status(403, "Not a member of this artist"));
  }
});

const { BookingAgentService } = await load("booking-agent/booking-agent.service.js");
const { EpkService } = await load("epk/epk.service.js");
const { AuthService } = await load("auth/auth.service.js");
const { WeeklySummaryService } = await load("summary/weekly-summary.service.js");
const forbiddenSideEffect = unexpected("audit, queue, or adapter");

test("operator session only advertises memberships belonging to that operator", async () => {
  const prisma = database({ operator: readRows([actor, other]) });
  prisma.client.artistMembership = readRows([
    { artistId: BAND_A, operatorId: actor.id, role: "member", artist: { name: "Test Band A", slug: BAND_A } },
    { artistId: BAND_B, operatorId: other.id, role: "owner", artist: { name: "Test Band B", slug: BAND_B } }
  ]);
  const dependencies = { AuthService: new AuthService(undefined, prisma) };
  const result = await invoke("GET /auth/me", { prisma, dependencies, currentArtistId: BAND_B });
  assert.deepEqual(result.memberships.map(({ artistId }) => artistId), [BAND_A]);
  assert.equal(result.currentArtistId, null);
});

test("a viewer can switch their own session to a band they belong to", async () => {
  const prisma = database({}, "viewer");
  const dependencies = { AuthService: { setCurrentArtist: async (operatorId, artistId) => {
    assert.equal(operatorId, actor.id);
    assert.equal(artistId, BAND_A);
  } } };
  assert.deepEqual(await invoke("POST /auth/session/artist", {
    prisma, dependencies, body: { artistId: BAND_A }
  }), { ok: true, currentArtistId: BAND_A });
});

test("booking agent lists only its own actions, reply statuses and suppressions", async () => {
  const actions = bandRows("agent-action", { status: "approval_requested", subject: "Test subject",
    body: "Test body", targetEmail: "venue@example.com", reasons: [], venueKey: "none", prospectId: null });
  // This operator also owns B. Both artistId and the current role in A matter.
  const replies = bandRows("agent-reply", { status: "escalated", subject: "Re: Test", action: null,
    escalationReason: "booking_owner_review" }).map(row => ({
    ...row, snippet: "Private " + row.id,
    artist: { memberships: [{ operatorId: actor.id, role: row.artistId === BAND_A ? "member" : "owner" }] }
  }));
  const replyRows = readRows(replies);
  const bookingAgentReply = {
    async findMany(query) {
      // Apply the real relation predicate, then mirror the private projection.
      const rows = await replyRows.findMany(query);
      return rows.map(({ artist, snippet, ...row }) => query.select.snippet ? { ...row, snippet } : row);
    }
  };
  const optOuts = bandRows("opt-out", { source: "manual", value: "example.com" });
  const prisma = database({
    ...consoleLookups(), bookingAgentAction: readRows(actions), bookingAgentReply,
    bookingOptOut: readRows(optOuts)
  });
  prisma.client.$queryRaw = async (_query, artistId) => assert.equal(artistId, BAND_A);
  const service = new BookingAgentService(prisma, forbiddenSideEffect, forbiddenSideEffect,
    forbiddenSideEffect, forbiddenSideEffect);
  const read = (resource) => invoke(`GET /booking-agent/${resource}`, {
    prisma, dependencies: { BookingAgentService: service }, query: { page: "1", limit: "1" }
  });
  // Console rows are projections: compare the band and ids, and check that a member sees masked addresses.
  const listedActions = await read("actions");
  assert.deepEqual([listedActions.page, listedActions.limit, listedActions.hasMore], [1, 1, false]);
  assert.deepEqual(listedActions.actions.map(({ id, artistId }) => [id, artistId]), [[actions[0].id, BAND_A]]);
  assert.equal(listedActions.actions[0].targetEmail, "•••@example.com");
  const listedReplies = await read("replies");
  assert.deepEqual([listedReplies.page, listedReplies.limit, listedReplies.hasMore], [1, 1, false]);
  assert.deepEqual(listedReplies.replies.map(({ id }) => id), [replies[0].id]);
  assert.equal(listedReplies.replies[0].reviewExcerpt, null);
  assert.ok(!JSON.stringify(listedReplies).includes("Private"));
  assert.deepEqual((await service.replies(BAND_A, 1, 10, actor.id, true)).replies, []);
  const owned = await service.replies(BAND_B, 1, 10, actor.id, true);
  assert.deepEqual(owned.replies.map(row => row.reviewExcerpt), [replies[1].snippet]);
  assert.ok(!("snippet" in owned.replies[0]));
  replies[0].artist.memberships = [{ operatorId: other.id, role: "owner" }];
  assert.deepEqual((await read("replies")).replies, []);
  assert.deepEqual(await service.optOuts(BAND_A), [optOuts[0]]);
  await assert.rejects(() => service.removeOptOut(BAND_A, actor, optOuts[1].id), status(404));
});

// Console reads join names, tasks and holds. Empty tables keep those lookups honest.
function consoleLookups(extra = {}) {
  const empty = () => readRows([]);
  return {
    bookingProspect: empty(), venue: empty(), task: empty(), bookingCampaignRecipient: empty(),
    bandEvent: empty(), auditEvent: empty(), bookingOptOut: empty(), ...extra
  };
}

test("booking agent console status counts only the requested band", async () => {
  const day = new Date();
  const actions = bandRows("agent-action", { kind: "first_pitch", status: "sent", createdAt: day, updatedAt: day,
    targetEmail: "venue@example.com", venueKey: "venue-key" });
  const tasks = bandRows("task", { sourceKey: "booking_agent_reply:x", status: "todo" })
    .map((row) => ({ ...row, sourceKey: `booking_agent_reply:${row.id}` }));
  const prisma = database({
    bookingAgentAction: readRows(actions), bookingAgentSettings: readRows([]),
    ...consoleLookups({ task: { ...readRows(tasks), count: async ({ where }) =>
      tasks.filter((row) => row.artistId === where.artistId && row.status !== "done").length } })
  });
  const config = { get: () => false };
  const read = (overrides) => invoke("GET /booking-agent/status", {
    prisma, ...overrides, dependencies: { BookingAgentService: new BookingAgentService(prisma), ConfigService: config }
  });
  const a = await read();
  assert.equal(a.today.pitched, 1);
  assert.equal(a.today.sent, 1);
  assert.equal(a.openEscalations, 1);
  assert.equal(a.realSendingEnabled, false);
  await assert.rejects(() => read({ target: BAND_B }), status(403));
});

test("booking agent console audit and holds never return the other band's rows", async () => {
  const events = bandRows("event", {
    aggregateType: "booking_agent", action: "reply_ingested", actorLabel: "someone@example.com",
    createdAt: new Date(), metadata: { from: "venue@example.com" }
  });
  const holds = bandRows("hold", {
    title: "Example Hall", venueId: null, opportunityId: null, startsAt: new Date("2031-06-21Z"),
    timezone: "America/Chicago", status: "hold", bookingAgentHoldReplyId: "reply-1"
  });
  const prisma = database({}, "member");
  prisma.client = { ...prisma.client, ...consoleLookups({ auditEvent: readRows(events), bandEvent: readRows(holds) }) };
  const service = new BookingAgentService(prisma);
  const read = (route, overrides) => invoke(`GET /booking-agent/${route}`, {
    prisma, dependencies: { BookingAgentService: service }, query: { page: "1", limit: "5" }, ...overrides
  });
  const audit = await read("audit");
  assert.deepEqual(audit.events.map(({ id }) => id), [events[0].id]);
  // A member is not an owner: addresses in actor labels and metadata are masked.
  assert.equal(audit.events[0].actorLabel, "•••@example.com");
  assert.equal(audit.events[0].metadata.from, "•••@example.com");
  assert.deepEqual((await read("holds")).map(({ id }) => id), [holds[0].id]);
  await assert.rejects(() => read("audit", { target: BAND_B }), status(403));
  await assert.rejects(() => read("holds", { target: BAND_B }), status(403));
});

test("GET /artists/default never creates a band and answers a missing band like a foreign one", async () => {
  const created = [];
  const foreign = { id: BAND_B, slug: "default", name: "Test Band B" };
  const artist = (rows) => ({ ...readRows(rows), create: async (args) => { created.push(args); return args.data; } });
  const call = (rows) => {
    const prisma = database({ artist: artist(rows) });
    return invoke("GET /artists/default", { prisma, dependencies: { ArtistsService: new ArtistsService(prisma) } });
  };
  await assert.rejects(() => call([]), status(403, "Not a member of this artist"));
  await assert.rejects(() => call([foreign]), status(403, "Not a member of this artist"));
  assert.deepEqual(await call([{ ...foreign, id: BAND_A }]), { ...foreign, id: BAND_A });
  assert.deepEqual(created, []);
});

test("booking agent settings, including enabled and kill-switch status, resolve per band", async () => {
  const active = { ...defaultBookingAgentSettings, enabled: true, killSwitchEngaged: false };
  const prisma = database({ bookingAgentSettings: readRows([{ artistId: BAND_B, ...active }]) });
  const service = new BookingAgentService(prisma);
  assert.deepEqual(await service.settings(BAND_A), defaultBookingAgentSettings);
  assert.deepEqual(await service.settings(BAND_B), active);
});

test("booking-agent reply ingestion ignores another band's tracked threads", async () => {
  const actions = bandRows("agent-action", { kind: "first_pitch", status: "drafted" })
    .map((row) => ({ ...row, providerThreadId: `thread-${row.id}` }));
  const prisma = database({ bookingAgentAction: readRows(actions), bookingAgentSettings: readRows([]) });
  const checked = [];
  const gmail = { mode: "mock", getTrackedThread: async (id) => { checked.push(id); return []; } };
  const service = new BookingAgentService(prisma, forbiddenSideEffect, forbiddenSideEffect, forbiddenSideEffect, gmail);
  assert.deepEqual(await service.ingestReplies(BAND_A, { negotiate: false }), {
    checkedThreads: 1, failedThreads: 0, failedReplies: 0, created: 0, replies: []
  });
  assert.deepEqual(checked, [actions[0].providerThreadId]);
});

test("EPK resolves one band's profile and rejects a foreign header or stale session", async () => {
  const artist = readRows([
    { id: BAND_A, name: "Test Band A", bookingProfile: null, bandMembers: [] },
    { id: BAND_B, name: "Test Band B", bookingProfile: null, bandMembers: [] }
  ]);
  const prisma = database({ artist });
  const epk = new EpkService(prisma);
  const dependencies = { EpkService: epk };
  const read = (overrides) => invoke("GET /epk", { prisma, dependencies, ...overrides });
  assert.equal((await read()).bandName, "Test Band A");
  assert.equal((await read({ operator: other, target: BAND_B })).bandName, "Test Band B");
  await assert.rejects(() => read({ target: BAND_B }), status(403));
  await assert.rejects(() => read({ target: null, currentArtistId: BAND_B }), status(403));
});

test("audit events, including booking-agent events, are filtered by band", async () => {
  const events = bandRows("event", { aggregateType: "booking_agent", action: "reply_ingested", metadata: {} });
  const prisma = database({ auditEvent: readRows(events) });
  assert.deepEqual(await invoke("GET /audit-events", { prisma }), [events[0]]);
  assert.deepEqual(await invoke("GET /audit-events", { prisma, operator: other, target: BAND_B }), [events[1]]);
});

const exportRoute = "GET /audit-events/export";

function auditRow(id, overrides = {}) {
  return {
    id, artistId: BAND_A, action: "updated", aggregateType: "Venue", aggregateId: "example-hall",
    actorLabel: null, actorOperatorId: actor.id, severity: "info", metadata: {},
    createdAt: new Date("2030-06-02T12:00:00Z"), ...overrides
  };
}

function exportFixture(rows, role = "owner") {
  const writes = [], headers = {}, queries = [];
  const sorted = [...rows].sort((a, b) => +b.createdAt - +a.createdAt || b.id.localeCompare(a.id));
  const prisma = database({ auditEvent: {
    findMany: (query) => {
      queries.push(query);
      assert.deepEqual(query.orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
      assert.equal(query.take, 10_001);
      return readRows(sorted).findMany(query);
    },
    create: async ({ data }) => { writes.push(data); return data; }
  } }, role);
  const read = (query = {}, overrides = {}) => invoke(exportRoute, {
    prisma, query, dependencies: { AuditService: new AuditService(prisma) },
    reply: { headers: (fields) => Object.assign(headers, fields), type: (type) => { headers["content-type"] = type; } },
    ...overrides
  });
  return { read, writes, headers, queries };
}

test("audit export is newest first, scoped to one band, and logs only the export summary", async () => {
  const rows = [auditRow("a-older", { createdAt: new Date("2030-06-01Z") }),
    auditRow("b-event", { artistId: BAND_B, metadata: { foreign: "Example Hall" } }),
    auditRow("a-newer"), auditRow("no-band", { artistId: null })];
  const { read, writes, headers } = exportFixture(rows);
  assert.deepEqual(await read({ format: "json", artistId: BAND_B }), { events: [rows[2], rows[0]], truncated: false });
  assert.equal(headers["cache-control"], "no-store");
  assert.equal(headers["content-type"], "application/json; charset=utf-8");
  assert.equal(headers["content-disposition"], 'attachment; filename="audit-log.json"');
  assert.deepEqual(writes, [{
    artistId: BAND_A, actorOperatorId: actor.id, actorLabel: null, severity: "info",
    aggregateType: "AuditEvent", aggregateId: BAND_A, action: "audit_exported",
    metadata: { format: "json", count: 2, truncated: false, from: null, to: null }
  }]);
  assert.deepEqual((await read({ format: "json" }, { operator: other, target: BAND_B })).events, [rows[1]]);
  assert.equal(writes[1].artistId, BAND_B);
});

test("audit export denies foreign bands, members and viewers before any audit access", async () => {
  const owner = exportFixture([]);
  await assert.rejects(() => owner.read({}, { target: BAND_B }), status(403, "Not a member of this artist"));
  for (const fixture of [owner, exportFixture([], "member"), exportFixture([], "viewer")]) {
    if (fixture !== owner) await assert.rejects(() => fixture.read(), status(403, "Owner only"));
    assert.deepEqual(fixture.queries, []);
    assert.deepEqual(fixture.writes, []);
  }
});

test("audit export masks actor labels and nested contact keys and values, and redacts secret fields", async () => {
  const secrets = Object.fromEntries([
    "refreshToken", "client-secret", "PASSWORD", "Authorization", "apiKey", "access_key", "set-cookie"
  ].map((key) => [key, { value: "example-placeholder" }]));
  const row = auditRow("contact", {
    actorLabel: "Test Operator <actor@example.com> (+1 (202) 555-0100)",
    metadata: { signedAt: "2030-06-02T12:00:00Z", nested: ["Call 202.555.0101", 2025550102, {
      "one@example.com": ["two@example.com", "Tel +44 20 7946 0958 ext. 12", "test@例え.example.com"],
      "three@example.com": "\"Example Operator\"@example.com", "+1-202-555-0103": true, ...secrets
    }] }
  });
  const { read } = exportFixture([row, auditRow("memory", {
    aggregateType: "ManagerMemoryFact", metadata: { nested: { memoryKey: "example-memory" } }
  })]);
  const { events } = await read({ format: "json" });
  assert.deepEqual(events[0].metadata, { nested: {}, memoryKeyRedacted: true });
  assert.equal(events[1].actorLabel, "Test Operator <•••@example.com> (•••)");
  assert.deepEqual(events[1].metadata, { signedAt: "2030-06-02T12:00:00Z", nested: ["Call •••", "•••", {
    "•••@example.com": ["•••@example.com", "Tel •••", "•••@例え.example.com"],
    "•••@example.com (2)": "•••@example.com", "•••": true,
    ...Object.fromEntries(Object.keys(secrets).map((key) => [key, "[redacted]"]))
  }] });
  assert.match(row.actorLabel, /actor@example\.com/);
});

test("audit export defaults to CSV with quoted cells and neutralized formulas", async () => {
  const { read, headers } = exportFixture([auditRow("=1+1", {
    aggregateType: "+Test", aggregateId: "-Example", action: "@SUM(1,2)", actorLabel: '\tTest "Operator", Example\nHall',
    actorOperatorId: "\rTest", metadata: { contact: "test@example.com", apiKey: "example-placeholder" }
  })]);
  assert.equal(await read(),
    "id,artistId,createdAt,severity,aggregateType,aggregateId,action,actorLabel,actorOperatorId,metadata\r\n" +
    `"'=1+1","${BAND_A}","2030-06-02T12:00:00.000Z","info","'+Test","'-Example","'@SUM(1,2)",` +
    `"'\tTest ""Operator"", Example\nHall","'\rTest","{""contact"":""•••@example.com"",""apiKey"":""[redacted]""}"\r\n`);
  assert.equal(headers["content-type"], "text/csv; charset=utf-8");
  assert.equal(headers["content-disposition"], 'attachment; filename="audit-log.csv"');
  assert.equal(headers["x-audit-truncated"], "false");
});

test("audit export accepts inclusive UTC days and ISO timestamps and rejects invalid filters", async () => {
  const rowAt = (id, instant) => auditRow(id, { createdAt: new Date(instant) });
  const rows = [rowAt("older", "2030-06-01T23:59:59.999Z"), rowAt("start", "2030-06-02T00:00:00.000Z"),
    rowAt("end", "2030-06-02T23:59:59.999Z"), rowAt("newer", "2030-06-03T00:00:00.000Z")];
  const { read, writes, queries } = exportFixture(rows);
  const day = { format: "json", from: "2030-06-02", to: "2030-06-02" };
  assert.deepEqual((await read(day)).events, [rows[2], rows[1]]);
  assert.deepEqual(writes[0].metadata, {
    format: "json", count: 2, truncated: false, from: "2030-06-02T00:00:00.000Z", to: "2030-06-02T23:59:59.999Z"
  });
  assert.deepEqual((await read({ format: "json", from: "2030-06-03T01:00:00+01:00" })).events, [rows[3]]);
  assert.deepEqual((await read({ format: "json", to: "2030-06-02T00:00Z" })).events, [rows[1], rows[0]]);
  for (const query of [{ format: "tsv" }, { from: "2030-02-30" }, { to: "2030-06-02T00:00" },
    { from: "2030-06-03", to: day.to }, { from: [day.from, day.from] }]) {
    await assert.rejects(() => read(query), status(400));
  }
  assert.equal(writes.length, 3);
  assert.equal(queries.length, 3);
});

test("audit export caps only the requested band's rows and reports truncation in both formats", async () => {
  const rows = Array.from({ length: 10_001 }, (_, i) => auditRow(`a-${String(i).padStart(5, "0")}`));
  rows.push(auditRow("b-foreign", { artistId: BAND_B }));
  const full = exportFixture(rows);
  const result = await full.read({ format: "json" });
  assert.equal(result.truncated, true);
  assert.equal(result.events.length, 10_000);
  assert.ok(result.events.every(({ artistId }) => artistId === BAND_A));
  assert.equal(result.events[0].id, "a-10000");
  assert.equal(result.events.at(-1).id, "a-00001");
  const csv = await full.read();
  assert.equal(csv.trimEnd().split("\r\n").length, 10_001);
  assert.equal(full.headers["x-audit-truncated"], "true");
  assert.equal(full.headers["access-control-expose-headers"], "x-audit-truncated");
  assert.equal(full.writes[1].metadata.count, 10_000);
  assert.equal(full.writes[1].metadata.truncated, true);
  assert.equal((await exportFixture(rows.slice(1)).read({ format: "json" })).truncated, false);
});

test("dashboard counts and weekly summary keep the other band's activity out", async () => {
  const opportunities = bandRows("opportunity", { stage: "hold" });
  const tasks = bandRows("task", { status: "todo", dueAt: new Date("2000-01-01Z"), updatedAt: new Date("2000-01-01Z") });
  const approvals = bandRows("approval", { status: "pending", actionType: "calendar_hold_batch" });
  const events = bandRows("audit");
  const commands = bandRows("command");
  const prisma = database({
    bookingOpportunity: readRows(opportunities), task: readRows(tasks), approvalRequest: readRows(approvals),
    auditEvent: readRows(events), commandRun: readRows(commands),
    venue: readRows(bandRows("venue")), contact: readRows(bandRows("contact"))
  });
  const stats = await invoke("GET /dashboard/stats", { prisma, dependencies: {
    OperationalIntelligenceService: { getApprovalAttention: async (artistId) => {
      assert.equal(artistId, BAND_A);
      return { pendingDecision: 1 };
    } }
  } });
  for (const key of ["venues", "contacts", "bookingOpportunities", "activeOpportunities", "tasks", "overdueTasks"]) {
    assert.equal(stats[key], 1, key);
  }
  const summary = await new WeeklySummaryService(prisma).build(BAND_A, new Date("2030-01-01Z"));
  assert.equal(summary.bookingPipelineByStage.hold, 1);
  assert.deepEqual(summary.overdueTasks, [tasks[0]]);
  assert.deepEqual(summary.staleFollowUpsOlderThan7d, [tasks[0]]);
  assert.deepEqual(summary.pendingApprovals, [approvals[0]]);
  assert.deepEqual(summary.recentAudit, [events[0]]);
  assert.deepEqual(summary.recentCommands, [commands[0]]);
});

test("dashboard band week is viewer-readable and keeps foreign events, time off, and merch out", async () => {
  const startsAt = new Date(Date.now() + 3 * 86_400_000);
  const day = startsAt.toISOString().slice(0, 10);
  const members = bandRows("player", { name: "Test Player" });
  members[1].name = "Test Foreign Player";
  const timeOff = bandRows("block", { startsOn: new Date(day), endsOn: new Date(day) });
  const rule = bandRows("rule", { startsOn: new Date(day), untilOn: null, frequency: "weekly", weekday: startsAt.getUTCDay() })[1];
  const gigs = bandRows("gig", { type: "gig", startsAt, status: "confirmed", timezone: "UTC", title: "Example Gig" });
  const rehearsal = { ...gigs[1], id: "foreign-rehearsal", type: "rehearsal" };
  const items = bandRows("tee", { name: "Example Tee", variant: null, active: true, onHand: 2, lowStockAt: 2 });
  const thresholdField = Symbol("lowStockAt");
  const prisma = database({
    managerSettings: readRows([]),
    bandEvent: readRows([gigs[1], rehearsal, gigs[0]]),
    memberUnavailability: readRows(timeOff.map((block, i) => ({ ...block, bandMemberId: members[i].id, bandMember: members[i] }))),
    memberUnavailabilityRule: readRows([{ ...rule, bandMemberId: members[1].id, bandMember: members[1] }]),
    merchItem: {
      fields: { lowStockAt: thresholdField },
      findMany: async ({ where: { onHand, ...where }, select, take }) => {
        assert.equal(onHand.lte, thresholdField);
        return items.filter((item) => matches(item, where) && item.onHand <= item.lowStockAt).slice(0, take)
          .map((item) => Object.fromEntries(Object.keys(select).map((field) => [field, item[field]])));
      }
    },
    task: readRows([{ artistId: BAND_B, status: "todo", bandMember: { artistId: BAND_B, linkedOperatorId: actor.id } }])
  }, "viewer");

  const result = await invoke("GET /dashboard/band-week", { prisma });
  assert.equal(result.nextShow.id, gigs[0].id);
  assert.equal(result.nextRehearsal, null);
  assert.deepEqual(result.away, [{ bandMemberId: members[0].id, name: members[0].name, date: day, recurring: false }]);
  assert.equal(result.conflicts, 1);
  assert.deepEqual(result.lowStock, [{ id: items[0].id, name: items[0].name, variant: null, onHand: 2, lowStockAt: 2 }]);
  assert.equal(result.myOpenTasks, 0);
  await assert.rejects(() => invoke("GET /dashboard/band-week", { prisma, target: BAND_B }), status(403));
});

const recordServices = [
  ["booking/booking-opportunities", "BookingOpportunitiesService", "bookingOpportunity", { stage: "hold" }],
  ["booking/booking-prospects", "BookingProspectsService", "bookingProspect", { status: "qualified" }],
  ["tasks/tasks", "TasksService", "task", { status: "todo" }],
  ["approvals/approvals", "ApprovalsService", "approvalRequest", { status: "approved", actionType: "calendar_hold_batch" }],
  ["contacts/contacts", "ContactsService", "contact", { fullName: "Test Contact" }],
  ["venues/venues", "VenuesService", "venue", { name: "Example Hall" }],
  ["booking/booking-replies", "BookingRepliesService", "bookingReply"],
  ["booking/booking-campaigns", "BookingCampaignsService", "bookingCampaign", { approvalRequest: null }]
];

test("record services return owned rows and reject foreign record IDs and writes", async (t) => {
  for (const [path, name, model, fields] of recordServices) {
    await t.test(name, async () => {
      const Type = (await load(`${path}.service.js`))[name];
      const [own, foreign] = bandRows(model, fields);
      const models = { [model]: readRows([own, foreign]) };
      if (model === "bookingReply") {
        for (const row of [own, foreign]) Object.assign(row, {
          recipient: { campaign: { artistId: row.artistId }, prospect: { artistId: row.artistId }, opportunityId: null, contactId: null },
          deliveryId: null, opportunityId: null, receivedAt: new Date()
        });
        models.$queryRaw = async (sql, artist, draftIds, nudgeIds) => {
          assert.match(sql.join("?"), /FROM "ApprovalRequest"\s+WHERE "artistId" = \?/);
          assert.equal(artist, BAND_A);
          assert.deepEqual(draftIds, [own.id]);
          assert.deepEqual(nudgeIds, [own.id]);
          return [];
        };
      }
      if (model === "task") {
        models.taskDependency = readRows([{
          id: "dependency-b", artistId: BAND_B, taskId: foreign.id, prerequisiteTaskId: "task-b-prerequisite"
        }]);
      }
      const prisma = database(models);
      const profile = { assertReady: async (artistId) => assert.equal(artistId, BAND_A) };
      const service = new Type(prisma, forbiddenSideEffect,
        model === "bookingProspect" ? profile : forbiddenSideEffect, forbiddenSideEffect);
      assert.deepEqual((await service.list(BAND_A)).map(({ id }) => id), [own.id]);
      assert.equal((await service.get(BAND_A, own.id)).id, own.id);
      assert.equal((await service.get(BAND_B, foreign.id)).id, foreign.id);
      await assert.rejects(() => service.get(BAND_A, foreign.id), status(404));

      const id = foreign.id;
      const label = actor.email;
      const writes = {
        bookingOpportunity: [
          () => service.patch(BAND_A, id, { title: "Test show" }),
          () => service.updateStage(BAND_A, id, { stage: "confirmed", expectedUpdatedAt: "2030-01-01T00:00:00Z" })
        ],
        bookingProspect: [
          () => service.patch(BAND_A, id, { status: "disqualified" }),
          () => service.attachContact(BAND_A, id, { contactId: "test-contact" }),
          () => service.convert(BAND_A, id, {})
        ],
        task: [
          () => service.patch(BAND_A, id, { title: "Test task" }),
          () => service.addPrerequisite(BAND_A, own.id, id),
          () => service.removePrerequisite(BAND_A, id, "task-b-prerequisite")
        ],
        approvalRequest: [
          () => service.approve(BAND_A, id, label, actor.id, review(boundFixture(own))),
          () => service.reject(BAND_A, id, label, undefined, actor.id, review(boundFixture(own))),
          () => service.executeApproved(BAND_A, id, label, { ...review(boundFixture(own)), dryRun: true, actorOperatorId: actor.id }),
          () => service.reconciliations(BAND_A, id, true),
          () => service.recordReconciliation(BAND_A, id, { outcome: "still_unknown" }, label, actor.id)
        ],
        contact: [() => service.update(BAND_A, id, { fullName: "Test Contact" })],
        venue: [() => service.update(BAND_A, id, { name: "Example Hall" })]
      };
      for (const call of writes[model] ?? []) await assert.rejects(call, status(404));
    });
  }
});

test("venue schedule PATCH and Booked it resolve the selected band and reject viewer and foreign writes", async () => {
  const routes = [
    ["PATCH /venues/:id", "venues/venues", "VenuesService", "venue", {
      programmingMonths: [2], nextContactAt: "2030-02-01T00:00:00Z"
    }],
    ["POST /booking/opportunities/:id/booked", "booking/booking-opportunities", "BookingOpportunitiesService",
      "bookingOpportunity", { date: "2030-02-01" }]
  ];
  for (const [route, path, name, model, body] of routes) {
    const Type = (await load(`${path}.service.js`))[name];
    const rows = bandRows(model);
    for (const [role, expected] of [["viewer", 403], ["member", 404]]) {
      const prisma = database({ [model]: readRows(rows) }, role);
      await assert.rejects(() => invoke(route, {
        prisma, body, params: { id: rows[1].id }, currentArtistId: BAND_B,
        dependencies: { [name]: new Type(prisma, forbiddenSideEffect) }
      }), status(expected));
    }
  }
});

const { OperationsService } = await load("operations/operations.service.js");
const { ManagerService } = await load("manager/manager.service.js");
const { BookingProfilesService } = await load("booking/booking-profiles.service.js");
const { BookingAdvisorService } = await load("advisor/booking-advisor.service.js");
const { BookingMarketSprintsService } = await load("booking/booking-market-sprints.service.js");
const { SocialExecutionService } = await load("social/social-execution.service.js");
const { SocialService } = await load("social/social.service.js");

test("market sprint list and detail reject the other band's sprint", async () => {
  const [own, foreign] = bandRows("sprint");
  const service = new BookingMarketSprintsService(database({ bookingMarketSprint: readRows([own, foreign]) }));
  assert.deepEqual(await service.list(BAND_A), [own]);
  await assert.rejects(() => service.get(BAND_A, foreign.id), status(404));
});

test("operations reads are filtered for every operations controller", async (t) => {
  for (const [method, model, fields] of [
    ["events", "bandEvent", { type: "rehearsal" }], ["songs", "song"],
    ["setlists", "setlist", { items: [] }], ["project", "artistProject"],
    ["deals", "dealOffer"], ["templates", "documentTemplate", { kind: "agreement" }],
    ["invoices", "invoice"], ["expenses", "expense"], ["settlements", "settlement", { event: { merchSales: [] } }]
  ]) {
    await t.test(method, async () => {
      const [own, foreign] = bandRows(model, fields);
      const service = new OperationsService(database({ [model]: readRows([own, foreign]) }));
      if (method === "project") {
        assert.equal((await service.project(BAND_A, own.id)).id, own.id);
        await assert.rejects(() => service.project(BAND_A, foreign.id), status(404));
      } else {
        assert.deepEqual((await service[method](BAND_A)).map(({ id }) => id), [own.id]);
        if (method === "events") await assert.rejects(() => service.event(BAND_A, foreign.id), status(404));
      }
    });
  }
});

test("setlist route inventory includes the member-scoped stage view", async () => {
  assert.deepEqual(routes.map(({ key }) => key).filter((key) => key.includes(" /setlists")).sort(),
    ["GET /setlists", "GET /setlists/:id/stage", "PATCH /setlists/:id", "POST /setlists"]);
  const [own, foreign] = bandRows("setlist", { name: "Test Set", items: [] });
  const prisma = database({ setlist: readRows([own, foreign]) }, "viewer");
  const dependencies = { OperationsService: new OperationsService(prisma) };
  const stage = (id) => invoke("GET /setlists/:id/stage", { prisma, dependencies, params: { id } });
  assert.equal((await stage(own.id)).id, own.id);
  const notFound = { statusCode: 404, message: "Setlist not found", error: "Not Found" };
  for (const id of [foreign.id, "missing-setlist"]) {
    await assert.rejects(() => stage(id), (error) => {
      assert.deepEqual(error.getResponse(), notFound);
      return true;
    });
  }
});

test("ledger currencies include USD and only codes from the requested band's entries and finalized settlements", async () => {
  const { LedgerService } = await load("operations/ledger.service.js");
  const entries = [
    { artistId: BAND_A, currency: "eur" },
    { artistId: BAND_A, currency: "cad" },
    { artistId: BAND_B, currency: "GBP" }
  ];
  const finalized = { artistId: BAND_A, status: "finalized", finalizedAt: new Date("2026-02-02"), event: { artistId: BAND_A } };
  const settlements = [
    { ...finalized, currency: "EUR" },
    { ...finalized, currency: "AUD" },
    { ...finalized, currency: "CHF", status: "draft" },
    { ...finalized, currency: "NZD", finalizedAt: null },
    { ...finalized, currency: "SEK", artistId: BAND_B, event: { artistId: BAND_B } },
    { ...finalized, currency: "JPY", event: { artistId: BAND_B } }
  ];
  const grouped = (rows) => ({
    groupBy: async ({ by, where }) => {
      assert.deepEqual(by, ["currency"]);
      return [...new Set(rows.filter((row) => matches(row, where)).map(({ currency }) => currency))]
        .map((currency) => ({ currency }));
    }
  });
  const prisma = database({ memberLedgerEntry: grouped(entries), settlement: grouped(settlements) }, "viewer");
  const dependencies = { LedgerService: new LedgerService(prisma, new AuditService(prisma)) };
  const route = "GET /ledger/currencies";
  assert.deepEqual(await invoke(route, { prisma, dependencies }), ["AUD", "CAD", "EUR", "USD"]);
  assert.deepEqual(await invoke(route, { prisma, dependencies, operator: other, target: BAND_B }), ["GBP", "SEK", "USD"]);
});

test("ledger scopes member history, writes and CSV to the resolved band", async () => {
  const { LedgerService } = await load("operations/ledger.service.js");
  const [own, foreign] = bandRows("ledger-member", { active: true });
  own.name = "Test Member A";
  foreign.name = "Test Member B";
  const occurredOn = new Date("2026-02-01");
  const entries = [own, foreign].map((member) => ({
    id: `entry-${member.id}`, artistId: member.artistId, bandMemberId: member.id, occurredOn,
    amountMinor: 500, currency: "USD", kind: "payment", note: `Private ${member.name}`
  }));
  const split = (bandMember, artistId) => ({
    id: `split-${bandMember.id}`, bandMemberId: bandMember.id, bandMember, amountMinor: 1500,
    settlement: { artistId, status: "finalized", finalizedAt: new Date("2026-02-02"),
      currency: "USD", event: { artistId, title: `Example Hall ${artistId}` } }
  });
  const audits = [];
  const prisma = database({
    bandMember: readRows([own, foreign]),
    memberSplit: readRows([split(own, BAND_A), split(foreign, BAND_B), split(own, BAND_B), split(foreign, BAND_A)]),
    memberLedgerEntry: {
      ...readRows(entries),
      async create({ data }) { const row = { ...data, id: "new-entry" }; entries.push(row); return row; },
      async deleteMany({ where }) {
        const index = entries.findIndex((row) => matches(row, where));
        if (index === -1) return { count: 0 };
        entries.splice(index, 1);
        return { count: 1 };
      }
    },
    auditEvent: { create: async ({ data }) => audits.push(data) }
  });
  const call = (route, args) => invoke(route, { prisma, dependencies: { LedgerService: new LedgerService(prisma, new AuditService(prisma)) }, ...args });
  const detail = "GET /ledger/members/:bandMemberId";
  const create = "POST /ledger/entries";
  const remove = "DELETE /ledger/entries/:id";
  const body = { bandMemberId: foreign.id, amountMinor: 100, kind: "payment", occurredOn: "2026-02-01", note: "Test private note" };
  const summary = await call("GET /ledger/members");
  assert.deepEqual(summary.map(({ bandMemberId, balanceMinor }) => [bandMemberId, balanceMinor]), [[own.id, 1000]]);
  assert.equal((await call(detail, { params: { bandMemberId: own.id } })).length, 2);
  await assert.rejects(() => call(detail, { params: body }), status(404));
  await assert.rejects(() => call(create, { body }), status(404));
  await assert.rejects(() => call(remove, { params: { id: entries[1].id } }), status(404));
  await assert.rejects(() => call(create, { body: { ...body, amountMinor: 0 } }), status(400));
  assert.equal(audits.length, 0);
  const reply = { headers: (headers) => assert.match(headers["content-disposition"], /^attachment; filename="ledger-[0-9-]+\.csv"$/),
    type: (type) => assert.match(type, /^text\/csv/) };
  const csv = await call("GET /ledger/export.csv", { reply });
  assert.match(csv, /Private Test Member A/);
  assert.doesNotMatch(csv, /Test Member B|test-band-b/);
  await assert.rejects(() => call("GET /ledger/export.csv", { target: null, query: { artistId: BAND_B }, reply }), status(403));
  const saved = await call(create, { body: { ...body, bandMemberId: own.id, currency: "cad" } });
  assert.equal(saved.currency, "CAD");
  await call(remove, { params: { id: saved.id } });
  assert.deepEqual(audits.map(({ action }) => action), ["ledger.entry_created", "ledger.entry_deleted"]);
  assert.equal(audits[0].metadata.currency, "CAD");
  assert.ok(audits.every((row) => row.artistId === BAND_A && !JSON.stringify(row).includes(body.note)));
});

const calendarRoute = "GET /events/calendar";

test("calendar returns only the resolved band's events, including for a viewer", async () => {
  const events = bandRows("event", {
    title: "Test Rehearsal", type: "rehearsal", status: "confirmed",
    startsAt: new Date("2042-06-06T00:30:00Z"), endsAt: null, timezone: "America/Chicago"
  });
  const prisma = database({ bandEvent: readRows(events) }, "viewer");
  const dependencies = { OperationsService: new OperationsService(prisma) };
  const query = { from: "2042-06-05", to: "2042-06-05" };
  const context = { prisma, dependencies, query };
  assert.deepEqual((await invoke(calendarRoute, context)).map(({ id }) => id), [events[0].id]);
  const bandB = { ...context, operator: other, target: null, currentArtistId: BAND_B };
  assert.deepEqual((await invoke(calendarRoute, bandB)).map(({ id }) => id), [events[1].id]);
});

test("calendar rejects missing, invalid, reversed and over-62-day windows", async () => {
  for (const query of [
    {}, { from: "2042-06-01" }, { to: "2042-06-01" },
    { from: "2042-02-29", to: "2042-03-01" },
    { from: "2042-06-02", to: "2042-06-01" },
    { from: "2042-01-01", to: "2042-03-04" }
  ]) {
    await assert.rejects(() => invoke(calendarRoute, { query }), status(400));
  }
  const prisma = database({ bandEvent: readRows([]) });
  const dependencies = { OperationsService: new OperationsService(prisma) };
  const query = { from: "2042-01-01", to: "2042-03-03" };
  assert.deepEqual(await invoke(calendarRoute, { prisma, dependencies, query }), []);
});

test("calendar bounds the artist query and buckets starts in event timezones", async () => {
  const fixture = (id, instant, timezone, venue = null) => ({
    id, timezone, venue, title: "Test Event", type: "gig", status: "confirmed",
    startsAt: instant ? new Date(instant) : null, endsAt: null, locationName: null
  });
  const findMany = mock.fn(async () => [
    fixture("east", "2042-06-04T12:00:00Z", "Pacific/Kiritimati"),
    fixture("outside-local-range", "2042-06-04T23:59:59Z", null),
    fixture("fallback", "2042-06-05T00:00:00Z", "Invalid/Timezone"),
    fixture("west", "2042-06-06T00:30:00Z", "America/Chicago", { name: "Example Hall", city: "Test City" }),
    fixture("undated", null, null)
  ]);
  const service = new OperationsService(database({ bandEvent: { findMany } }));
  const events = await service.eventCalendar(BAND_A, { from: "2042-06-05", to: "2042-06-05" });
  const [{ where, orderBy, select }] = findMany.mock.calls[0].arguments;
  assert.deepEqual(where, {
    artistId: BAND_A,
    startsAt: { gte: new Date("2042-06-04T00:00:00Z"), lt: new Date("2042-06-07T00:00:00Z") }
  });
  assert.deepEqual(orderBy, [{ startsAt: "asc" }, { id: "asc" }]);
  assert.deepEqual(select.venue, { where: { artistId: BAND_A }, select: { name: true, city: true } });
  assert.deepEqual(events.map(({ id, localDate, venue }) => [id, localDate, venue]), [
    ["east", "2042-06-05", null],
    ["fallback", "2042-06-05", null],
    ["west", "2042-06-05", { name: "Example Hall", city: "Test City" }]
  ]);
});

test("merch routes enforce the resolved band for inventory, sales and show filters", async () => {
  const { MerchService } = await load("operations/merch.service.js");
  const items = bandRows("merch-item", { name: "Example Tee", variant: null, active: true, onHand: 10, priceMinor: 1500, lowStockAt: 3 });
  items[0].onHand = 3;
  const events = bandRows("event");
  const sales = bandRows("merch-sale", { quantity: 2, unitPriceMinor: 1500 }).map((sale, i) => ({
    ...sale, itemId: items[i].id, eventId: events[i].id, item: { name: items[i].name, variant: null }
  }));
  const prisma = database({
    merchItem: { ...readRows(items), updateManyAndReturn: async ({ where }) => items.filter((item) => matches(item, where)) },
    merchSale: readRows(sales), bandEvent: readRows(events)
  }, "viewer");
  const call = (key, input) => invoke(key, {
    operator: other, target: BAND_B, prisma, dependencies: { MerchService: new MerchService(prisma, forbiddenSideEffect) }, ...input
  });
  assert.deepEqual(await call("GET /merch/items"), [{ ...items[1], lowStock: false }]);
  assert.deepEqual(await call("GET /merch/low-stock"), []);
  assert.deepEqual(await call("GET /merch/low-stock", { operator: actor, target: BAND_A }), [
    { id: items[0].id, name: "Example Tee", variant: null, onHand: 3, lowStockAt: 3 }
  ]);
  assert.deepEqual(await call("GET /merch/sales"), [sales[1]]);
  assert.equal((await call("GET /merch/summary")).grossMinor, 3000);
  for (const path of ["sales", "summary"]) {
    await assert.rejects(() => call(`GET /merch/${path}`, { query: { eventId: events[0].id } }), status(404));
  }
  await assert.rejects(() => call("PATCH /merch/items/:id", { params: { id: items[0].id }, body: { onHand: 5 } }), status(404));
  await assert.rejects(() => call("DELETE /merch/sales/:id", { params: { id: sales[0].id } }), status(404));
  await assert.rejects(() => call("POST /merch/sales", { body: { itemId: items[0].id, quantity: 1 } }), status(404));
  await assert.rejects(() => call("POST /merch/sales", { body: { itemId: items[1].id, eventId: events[0].id, quantity: 1 } }), status(404));
});

test("band-keyed booking profiles, advisor runs and Manager profiles select the requested band", async () => {
  const fixtures = [
    ["artistBookingProfile", async (prisma) => (await new BookingProfilesService(prisma).get(BAND_B)).profile],
    ["bookingAdvisorRun", (prisma) => new BookingAdvisorService(prisma).latest(BAND_B)],
    ["artistOperatingProfile", (prisma) => new ManagerService(prisma).profile(BAND_B)]
  ];
  for (const [model, read] of fixtures) {
    const rows = bandRows(model);
    assert.deepEqual(await read(database({ [model]: readRows(rows) })), rows[1]);
  }
});

test("social post detail rejects another band's ID before presenting the post", async () => {
  const [own, foreign] = bandRows("social-post", { targets: [], sendLogs: [] });
  const prisma = database({ socialPost: readRows([own, foreign]) });
  const execution = new SocialExecutionService(prisma);
  const social = new SocialService(prisma, forbiddenSideEffect, forbiddenSideEffect, execution);
  assert.deepEqual(await execution.requirePost(BAND_A, own.id), own);
  await assert.rejects(() => social.getPost(BAND_A, foreign.id), status(404));
});

const { WorkflowNotificationService } = await load("workflow-automation/workflow-notification.service.js");

test("notification reads and mark-read are limited to the viewer's band and recipient", async () => {
  const [own, foreign] = bandRows("notification", { recipientOperatorId: actor.id, readAt: null });
  const teammate = { ...own, id: "notification-teammate", recipientOperatorId: other.id };
  const notifications = readRows([own, foreign, teammate]);
  const writes = [];
  notifications.update = async ({ where, data }) => {
    writes.push(where.id);
    return { ...await notifications.findUnique({ where }), ...data };
  };
  const prisma = database({ workflowNotification: notifications }, "viewer");
  const dependencies = { WorkflowNotificationService: new WorkflowNotificationService(prisma) };
  const list = await invoke("GET /workflow/notifications", { prisma, dependencies });
  assert.deepEqual(list, { items: [own], unreadCount: 1 });
  const markRead = (id) => invoke("PATCH /workflow/notifications/:id/read", { prisma, dependencies, params: { id } });
  for (const row of [foreign, teammate]) {
    await assert.rejects(() => markRead(row.id), status(404, "Notification not found"));
  }
  assert.deepEqual(writes, []);
  assert.equal((await markRead(own.id)).id, own.id);
  assert.deepEqual(writes, [own.id]);
});

test("viewer notification preferences write only to the caller's membership", async () => {
  const prisma = database({}, "viewer");
  const writes = [];
  prisma.client.artistMembership.update = async (args) => writes.push(args);
  const dependencies = {
    AuditService: { log: async (event) => assert.equal(event.artistId, BAND_A) },
    WorkflowNotifyPreferenceService: {
      getPrefs: async (operatorId, artistId) => {
        assert.equal(operatorId, actor.id);
        assert.equal(artistId, BAND_A);
        return defaultWorkflowNotifyPrefs;
      }
    }
  };
  await invoke("PATCH /workflow/preferences", {
    prisma, dependencies, body: { ...defaultWorkflowNotifyPrefs, operatorId: other.id, artistId: BAND_B }
  });
  assert.deepEqual(writes, [{
    where: { operatorId_artistId: { operatorId: actor.id, artistId: BAND_A } },
    data: { workflowNotifyPrefs: defaultWorkflowNotifyPrefs }
  }]);
});

test("fan routes enforce band scope for rows, cursors, show relations, counts and exports", async () => {
  const { FansService } = await load("operations/fans.service.js");
  const events = bandRows("fan-event", { title: "Example Hall Show" });
  const fans = bandRows("fan", { unsubscribedAt: null, consentAt: new Date("2030-01-01"), source: "show" })
    .map((fan, i) => ({ ...fan, email: `fan-${i}@example.com`, eventId: events[i].id, event: events[i] }));
  const prisma = database({
    bandEvent: readRows(events),
    fan: {
      ...readRows(fans),
      groupBy: async ({ where }) => fans.filter((fan) => matches(fan, where)).map(({ eventId }) => ({ eventId, _count: { eventId: 1 } })),
      updateManyAndReturn: async ({ where }) => fans.filter((fan) => matches(fan, where)),
      deleteMany: async ({ where }) => ({ count: fans.filter((fan) => matches(fan, where)).length })
    }
  }, "viewer");
  const dependencies = { FansService: new FansService(prisma, { log: async ({ artistId }) => assert.equal(artistId, BAND_A) }) };
  const read = (key, input) => invoke(key, { prisma, dependencies, ...input });
  const write = (key, input) => read(key, { operator: other, target: BAND_B, ...input });
  assert.deepEqual((await read("GET /fans")).fans, [fans[0]]);
  await assert.rejects(() => read("GET /fans", { query: { cursor: fans[1].id } }), status(404));
  const summary = await read("GET /fans/summary");
  assert.deepEqual(summary, { subscribed: 1, unsubscribed: 0, byShow: [{ eventId: events[0].id, title: events[0].title, count: 1 }] });
  const reply = { type: () => {}, headers: () => {} };
  const csv = await read("GET /fans/export.csv", { reply });
  assert.ok(csv.includes(fans[0].email) && !csv.includes(fans[1].email));
  for (const key of ["GET /fans", "GET /fans/summary", "GET /fans/export.csv"]) {
    await assert.rejects(() => read(key, { reply, query: { eventId: events[1].id } }), status(404));
  }
  const body = { email: "new@example.com", eventId: events[0].id, consent: true };
  await assert.rejects(() => write("POST /fans", { body }), status(404));
  await assert.rejects(() => write("POST /fans/import", { body: { ...body, source: "show", rows: [{ email: body.email }] } }), status(404));
  await assert.rejects(() => write("PATCH /fans/:id", { params: { id: fans[0].id }, body: { unsubscribed: true } }), status(404));
  await assert.rejects(() => write("DELETE /fans/:id", { params: { id: fans[0].id } }), status(404));
});

test("time off and event conflicts are scoped to the current band", async () => {
  const startsOn = new Date("2032-06-05");
  const endsOn = new Date("2032-06-07");
  const [member, foreignMember] = bandRows("member", { name: "Example Player" });
  const [row, foreignRow] = bandRows("time-off", {
    bandMemberId: member.id, bandMember: member, startsOn, endsOn
  });
  const [event, foreignEvent] = bandRows("event", { startsAt: startsOn });
  const unavailability = readRows([row, { ...foreignRow, bandMemberId: foreignMember.id, bandMember: foreignMember }]);
  unavailability.deleteMany = async ({ where }) => ({ count: await unavailability.count({ where }) });
  const prisma = database({
    bandMember: readRows([member, foreignMember]),
    bandEvent: readRows([event, foreignEvent]),
    memberUnavailability: unavailability,
    memberUnavailabilityRule: readRows([{
      id: "foreign-rule", artistId: BAND_B, bandMemberId: foreignMember.id, bandMember: foreignMember,
      startsOn, untilOn: null, frequency: "monthly", dayOfMonth: 5
    }])
  });
  const dependencies = { OperationsService: new OperationsService(prisma, unexpected("audit")) };
  const call = (key, options) => invoke(key, { prisma, dependencies, ...options });
  const query = { from: "2032-06-07", to: "2032-06-08" };
  assert.deepEqual((await call("GET /members/unavailability", { query })).map(({ id }) => id), [row.id]);
  assert.equal((await call("GET /events/:id/conflicts", { params: { id: event.id } })).length, 1);
  await assert.rejects(() => call("GET /events/:id/conflicts", { params: { id: foreignEvent.id } }), status(404));
  await assert.rejects(() => call("DELETE /members/unavailability/:id", { params: { id: foreignRow.id } }), status(404));
  await assert.rejects(() => call("POST /members/unavailability", {
    body: { bandMemberId: foreignMember.id, startsOn: query.from, endsOn: query.to }
  }), status(404));
});

test("viewers can read time off and linked members can manage their own and the band's rows", async () => {
  const own = { id: "own-player", artistId: BAND_A, linkedOperatorId: actor.id, name: "Example Player A" };
  const teammate = { ...own, id: "other-player", linkedOperatorId: other.id, name: "Example Player B" };
  const models = {
    bandMember: readRows([own, teammate]),
    memberUnavailability: {
      ...readRows([]),
      create: async ({ data }) => ({ id: data.bandMemberId, ...data }),
      deleteMany: async ({ where }) => ({ count: where.artistId === BAND_A ? 1 : 0 })
    }
  };
  const audits = [];
  for (const [role, member] of [["viewer", own], ["member", own], ["member", teammate], ["owner", teammate]]) {
    const prisma = database(models, role);
    const dependencies = { OperationsService: new OperationsService(prisma, { log: async (entry) => audits.push(entry) }) };
    const options = { prisma, dependencies };
    const add = () => invoke("POST /members/unavailability", { ...options, body: {
      bandMemberId: member.id, startsOn: "2032-06-05", endsOn: "2032-06-05", note: "Example note"
    } });
    const remove = () => invoke("DELETE /members/unavailability/:id", { ...options, params: { id: member.id } });
    if (role === "viewer") {
      assert.deepEqual(await invoke("GET /members/unavailability", options), []);
      await assert.rejects(add, status(403));
      await assert.rejects(remove, status(403));
    } else {
      assert.equal((await add()).bandMemberId, member.id);
      assert.equal((await remove()).id, member.id);
    }
  }
  assert.equal(audits.filter(e => e.action !== "approval.decided").length, 6);
  assert.ok(audits.every(({ metadata }) => !JSON.stringify(metadata).includes("Example note")));
});

test("booking conflict routes scope all candidates to the resolved band", async () => {
  const prefix = "/booking/opportunities";
  const preview = `GET ${prefix}/conflicts-preview`;
  const detail = `GET ${prefix}/:id/conflicts`;
  const batch = `GET ${prefix}/conflicts`;
  assert.deepEqual(routes.map(({ key }) => key).filter((key) => key.startsWith(`GET ${prefix}/`)).sort(),
    [batch, detail, preview].sort());

  const date = "2032-06-05";
  const day = new Date(date);
  const [own, foreign] = bandRows("booking", { targetDate: day, stage: "hold", title: "Example Hold", holdExpiresOn: null });
  const undated = { id: "undated", artistId: BAND_A, targetDate: null };
  const events = bandRows("booking-show", { type: "gig", status: "confirmed", timezone: "UTC", startsAt: day, title: "Example Hall show" });
  events.push(
    { ...events[0], id: "cancelled-show", status: "cancelled" },
    { ...events[0], id: "same-day-rehearsal", type: "rehearsal" }
  );
  const members = bandRows("booking-player", { active: true, name: "Example Player" });
  members[1].name = "Example Foreign Player";
  const blocks = members.map((bandMember) => ({
    id: bandMember.id, artistId: bandMember.artistId, bandMemberId: bandMember.id, bandMember,
    startsOn: day, endsOn: day, note: "Example private note"
  }));
  const rules = blocks.map((block) => ({ ...block, frequency: "weekly", weekday: 6, untilOn: null }));
  const prisma = database({
    bookingOpportunity: readRows([own, foreign, undated]), bandEvent: readRows(events),
    memberUnavailability: readRows(blocks), memberUnavailabilityRule: readRows(rules), managerSettings: readRows([])
  }, "viewer");
  const { BookingOpportunitiesService } = await load("booking/booking-opportunities.service.js");
  const call = (key, options) => invoke(key, {
    prisma, dependencies: { BookingOpportunitiesService: new BookingOpportunitiesService(prisma, unexpected("audit")) }, ...options
  });
  const expected = { date, conflicts: [
    { kind: "show", label: "Example Hall show", href: "/operations/events/booking-show-1" },
    { kind: "time_off", label: "Example Player away", href: "/calendar" }
  ] };
  const noDate = { date: null, conflicts: [] };
  assert.deepEqual(await call(preview, { query: { date, excludeOpportunityId: own.id } }), expected);
  assert.deepEqual(await call(detail, { params: { id: own.id } }), expected);
  assert.deepEqual(await call(detail, { params: { id: undated.id } }), noDate);
  assert.deepEqual(await call(batch, { query: { ids: [own.id, foreign.id, undated.id].join(",") } }), {
    [own.id]: expected, [undated.id]: noDate
  });
  for (const id of [foreign.id, "missing"]) {
    await assert.rejects(() => call(detail, { params: { id } }), status(404, "Booking opportunity not found"));
  }
  await assert.rejects(() => call(preview, { query: { date: "2032-02-30" } }), status(400));
  await assert.rejects(() => call(batch, { query: { ids: Array(51).fill(own.id).join(",") } }), status(400));
});

test("recurring time-off routes enforce band scope, role gates, and the per-member limit", async () => {
  const [member, foreignMember] = bandRows("player", { name: "Example Player" });
  const pattern = { frequency: "weekly", weekday: 2 };
  const rows = [member, foreignMember].map((bandMember) => ({
    id: `rule-${bandMember.id}`, artistId: bandMember.artistId, bandMember, bandMemberId: bandMember.id,
    startsOn: new Date("2032-01-01"), untilOn: null, ...pattern
  }));
  const rules = readRows(rows);
  const audits = [];
  const models = {
    bandMember: readRows([member, foreignMember]),
    memberUnavailabilityRule: {
      ...rules,
      create: async ({ data }) => {
        const row = { ...data, id: `rule-added-${rows.length}`, bandMember: member };
        rows.push(row);
        return row;
      },
      deleteMany: async ({ where }) => {
        const index = rows.findIndex((row) => matches(row, where));
        return { count: index < 0 ? 0 : rows.splice(index, 1).length };
      }
    }
  };
  assert.deepEqual(routes.map(({ key }) => key).filter((key) => key.includes(" /time-off/rules")).sort(),
    ["DELETE /time-off/rules/:id", "GET /time-off/rules", "POST /time-off/rules"]);
  for (const role of ["viewer", "member", "owner"]) {
    const prisma = database(models, role);
    const dependencies = { OperationsService: new OperationsService(prisma, { log: async (entry, tx) => {
      assert.equal(tx, prisma.client);
      audits.push(entry);
    } }) };
    const call = (key, options) => invoke(key, { prisma, dependencies, ...options });
    const body = { ...pattern, bandMemberId: member.id, startsOn: "2032-01-01", note: "Example note" };
    const list = (bandMemberId) => call("GET /time-off/rules", { query: bandMemberId ? { bandMemberId } : {} });
    const add = (fields = body) => call("POST /time-off/rules", { body: fields });
    const remove = (id) => call("DELETE /time-off/rules/:id", { params: { id } });
    assert.ok((await list()).every(({ artistId, summary }) => artistId === BAND_A && summary === "Every Tuesday"));
    assert.deepEqual(await list(member.id), await list());
    await assert.rejects(() => list(foreignMember.id), status(404));
    if (role === "viewer") {
      await assert.rejects(add, status(403));
      await assert.rejects(() => remove(rows[0].id), status(403));
    } else {
      await assert.rejects(() => add({ ...body, bandMemberId: foreignMember.id }), status(404));
      await assert.rejects(() => remove(rows[1].id), status(404));
      const added = await add();
      assert.equal(added.memberName, member.name);
      assert.deepEqual(await remove(added.id), { id: added.id });
      if (role === "owner") {
        while (await rules.count({ where: { artistId: BAND_A, bandMemberId: member.id } }) < 20) await add();
        await assert.rejects(add, status(409));
      }
    }
  }
  assert.ok(audits.some(({ action }) => action === "member.unavailability_rule_added"));
  assert.ok(audits.some(({ action }) => action === "member.unavailability_rule_removed"));
  assert.ok(audits.every(({ artistId, metadata }) => artistId === BAND_A && !JSON.stringify(metadata).includes("Example note")));
});

test("asset route inventory and foreign asset IDs are scoped to the resolved band", async () => {
  assert.deepEqual(routes.map(({ key }) => key).filter((key) => key.includes(" /assets")).sort(),
    ["DELETE /assets/:id", "GET /assets", "GET /assets/:id/download", "PATCH /assets/:id", "POST /assets"]);
  const { BandAssetsService } = await load("assets/band-assets.service.js");
  const rows = bandRows("asset", { kind: "logo" }).map((row) => ({ ...row, storageKey: `${row.artistId}/${row.id}` }));
  const table = readRows(rows);
  const prisma = database({ bandAsset: {
    ...table, updateManyAndReturn: table.findMany,
    deleteMany: async ({ where }) => ({ count: await table.count({ where }) })
  } });
  const dependencies = { BandAssetsService: new BandAssetsService(prisma, unexpected("config"), unexpected("audit")) };
  const args = { prisma, dependencies, params: { id: rows[1].id } };
  const files = await invoke("GET /assets", { ...args, prisma: database({}, "viewer"), query: { kind: "logo" } });
  assert.deepEqual(JSON.parse(JSON.stringify(files)), [{ id: rows[0].id, kind: "logo" }]);
  for (const key of ["GET /assets/:id/download", "PATCH /assets/:id", "DELETE /assets/:id"]) {
    await assert.rejects(() => invoke(key, { ...args, body: { title: "Example file" } }), status(404));
  }
});

test("rehearsal reads and preview use the resolved band, and creation only invites its active members", async () => {
  const body = { startsAt: "2042-06-06T04:30:00Z", endsAt: "2042-06-06T06:30:00Z", timezone: "America/Chicago" };
  const startsAt = new Date(body.startsAt);
  const [member, foreign] = bandRows("player", { active: true, name: "Example Player", linkedOperatorId: actor.id });
  const inactive = { ...member, id: "inactive-player", active: false };
  const [rehearsal, foreignRehearsal] = bandRows("rehearsal", {
    ...body, startsAt, endsAt: new Date(body.endsAt), type: "rehearsal", status: "confirmed", title: "Example Rehearsal", participants: []
  });
  const gig = { ...rehearsal, id: "gig-a", type: "gig", title: "Example Gig" };
  const foreignGig = { ...gig, id: "gig-b", artistId: BAND_B };
  const cancelled = { ...rehearsal, id: "cancelled-rehearsal", status: "cancelled" };
  const [block, foreignBlock] = bandRows("block", {
    bandMemberId: member.id, bandMember: member, startsOn: new Date("2042-06-05"), endsOn: new Date("2042-06-05")
  });
  const events = [rehearsal, foreignRehearsal, gig, foreignGig, cancelled];
  const audit = [];
  const prisma = database({
    bandEvent: { ...readRows(events), create: async ({ data }) => {
      assert.equal(data.artistId, BAND_A);
      assert.deepEqual(data.participants.createMany.data, [{ bandMemberId: member.id }]);
      const row = { ...data, id: "created-rehearsal" };
      events.push(row);
      return row;
    } },
    bandMember: readRows([member, foreign, inactive]),
    memberUnavailability: readRows([block, { ...foreignBlock, bandMemberId: foreign.id, bandMember: foreign }]),
    memberUnavailabilityRule: readRows([{
      id: "midnight-rule", artistId: BAND_A, bandMemberId: member.id, bandMember: member,
      startsOn: new Date("2042-06-06"), untilOn: null, frequency: "monthly", dayOfMonth: 6
    }])
  });
  const dependencies = { OperationsService: new OperationsService(prisma, { log: async (entry, tx) => {
    assert.equal(tx, prisma.client);
    audit.push(entry);
  } }) };
  const call = (key, input) => invoke(key, { prisma, dependencies, ...input });
  const query = { from: "2042-06-05", to: "2042-06-05" };
  const { RehearsalsController } = await load("operations/operations.controller.js");
  assert.ok(modules.some((ref) =>
    Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, ref.module ?? ref)?.includes(RehearsalsController)
  ));
  const listed = await call("GET /rehearsals", { query, prisma: database({}, "viewer") });
  assert.deepEqual(listed.map(({ id }) => id), [rehearsal.id]);
  assert.deepEqual(listed[0].conflicts.map((row) => row.eventId ?? row.bandMemberId), [member.id, member.id, gig.id]);
  assert.deepEqual(listed[0].conflicts[1], {
    bandMemberId: member.id, memberName: member.name, startsOn: "2042-06-06", endsOn: "2042-06-06",
    source: "time_off", recurring: true, summary: "Monthly on the 6th"
  });
  const conflicts = await call("POST /rehearsals/preview", { body });
  assert.deepEqual(conflicts.map((row) => row.eventId ?? row.bandMemberId), [member.id, member.id, rehearsal.id, gig.id]);
  assert.equal(events.length, 5);
  assert.equal(audit.length, 0);
  const result = await call("POST /rehearsals", { body: { ...body, notes: "Example notes" } });
  assert.equal(result.event.title, "Rehearsal");
  assert.equal(result.event.productionNotes, "Example notes");
  assert.deepEqual(result.conflicts, conflicts);
  assert.equal(audit[0].action, "event.created");
  await assert.rejects(() => call("POST /events/:id/my-availability", {
    params: { id: foreignRehearsal.id }, body: { bandMemberId: member.id, response: "available" }
  }), status(404));
});

test("rehearsal routes reject invalid ranges, slots and foreign identifiers", async () => {
  for (const query of [{}, { from: "2042-01-01", to: "2042-04-03" }, { from: "2042-06-02", to: "2042-06-01" }]) {
    await assert.rejects(() => invoke("GET /rehearsals", { query }), status(400));
  }
  for (const key of ["POST /rehearsals", "POST /rehearsals/preview"]) {
    const slot = { startsAt: "2042-06-06T00:30:00Z", timezone: "UTC" };
    for (const body of [{ ...slot, timezone: "Test/Invalid" }, { ...slot, endsAt: slot.startsAt },
      { ...slot, startsAt: "2042-06-06T00:30" }, { ...slot, eventId: "foreign-rehearsal" }]) {
      await assert.rejects(() => invoke(key, { body }), status(400));
    }
  }
});

test("venue route inventory and research resolve the viewer's band before reading", async () => {
  assert.deepEqual(routes.map(({ key }) => key).filter((key) => key.includes(" /venues")).sort(), [
    "GET /venues", "GET /venues/:id", "GET /venues/:id/pack", "GET /venues/research",
    "PATCH /venues/:id", "POST /venues", "POST /venues/:id/opportunities", "POST /venues/:id/prospects",
    "POST /venues/import", "PUT /venues/:id/do-not-contact"
  ]);
  const { VenuesService } = await load("venues/venues.service.js");
  const own = { artistId: BAND_A, city: "Example City", region: "Example State", country: null, notes: null,
    contacts: [], events: [], opportunities: [], bookingProspects: [], fitScore: 10, capacity: 250 };
  const rooms = Array.from({ length: 200 }, (_, i) => ({
    ...own, id: `example-${String(i).padStart(3, "0")}`, name: "Example Room"
  }));
  const strong = { ...own, id: "example-hall", name: "Example Hall", fitScore: 1,
    contacts: [{ id: "example-contact", email: "booking@example.com" }],
    opportunities: [{ stage: "conversation" }], events: [{ id: "example-show" }] };
  rooms.push(strong, { ...own, id: "example-z", name: "Example Annex", fitScore: 12, notes: "Website: https://example.com" },
    { ...strong, id: "foreign-hall", artistId: BAND_B });
  const table = readRows(rooms);
  const prisma = database({
    artistBookingProfile: readRows([{ artistId: BAND_A, homeRegion: "Example State", targetCapacityMin: 150, targetCapacityMax: 300 }]),
    venue: {
      findMany(query) {
        assert.equal(query.take, 200);
        for (const key of ["contacts", "events", "opportunities", "bookingProspects"]) {
          assert.equal(query.select[key].where.artistId, BAND_A);
          assert.equal(query.select[key].take, 1);
        }
        assert.deepEqual(query.select.contacts.select, { id: true });
        return table.findMany(query);
      }
    },
    $queryRaw: async (_sql, ...args) => {
      assert.ok(args.filter((arg) => !Array.isArray(arg)).every((id) => id === BAND_A));
      assert.ok(args.filter(Array.isArray).every((ids) => !ids.includes("foreign-hall")));
      return args.some((arg) => Array.isArray(arg) && arg.includes(strong.id)) ?
        [{ venueId: strong.id, pitchedAt: new Date("2026-11-03Z"), hasReply: false }] : [];
    }
  }, "viewer");
  const args = { prisma, dependencies: { VenuesService: new VenuesService(prisma, unexpected("audit")) } };
  await assert.rejects(() => invoke("GET /venues/research", { ...args, target: BAND_B }), status(403));
  const results = await invoke("GET /venues/research", args);
  assert.equal(results.length, 200);
  assert.deepEqual(results.slice(0, 2).map(({ id, level }) => [id, level]), [
    [strong.id, "strong"], ["example-z", "possible"]
  ]);
  assert.deepEqual(results[0].reasons.filter(({ kind }) => kind === "history").map(({ text }) => text),
    ["You've played here", "In progress: Talking", "Pitched Nov 3"]);
  assert.equal(results[0].nextStep.label, "Open in pipeline");
  assert.ok(results[1].reasons.some(({ text }) => text.includes("check the venue website")));
  assert.equal(results[1].nextStep.label, "Add a booking contact");
  assert.ok(!JSON.stringify(results).includes("booking@example.com"));
  assert.ok(!results.some(({ id }) => id === "foreign-hall"));
});

test("the rehearsal suggestions read excludes only the resolved band's active time off and booked slots", async () => {
  const [member, foreign] = bandRows("suggestion-player", { active: true, name: "Example Player" });
  const inactive = { ...member, id: "example-former-player", active: false };
  const block = (bandMember, day) => ({
    artistId: bandMember.artistId, bandMemberId: bandMember.id, bandMember,
    startsOn: new Date(day), endsOn: new Date(day), note: "Example note"
  });
  const event = (artistId, day) => ({
    id: `example-gig-${day}`, artistId, status: "confirmed", type: "gig", title: "Example Gig",
    startsAt: new Date(`${day}T18:00:00Z`), endsAt: null
  });
  const prisma = database({
    bandEvent: readRows([event(BAND_B, "2042-06-01"), event(BAND_A, "2042-06-03")]),
    memberUnavailability: readRows([block(foreign, "2042-06-01"), block(inactive, "2042-06-01"), block(member, "2042-06-02")]),
    memberUnavailabilityRule: readRows([{
      ...block(foreign, "2042-06-01"), id: "foreign-time-off", untilOn: null, frequency: "monthly", dayOfMonth: 1
    }])
  }, "viewer");
  const result = await invoke("GET /rehearsals/suggestions", {
    prisma, dependencies: { OperationsService: new OperationsService(prisma, unexpected("audit")) },
    query: { from: "2042-06-01", to: "2042-06-03", startTime: "19:00", timezone: "UTC" }
  });
  assert.deepEqual(result, {
    suggestions: [{ date: "2042-06-01", startsAt: "2042-06-01T19:00:00.000Z", endsAt: "2042-06-01T21:00:00.000Z", timezone: "UTC" }],
    skipped: { away: 1, busy: 1 }
  });
});

const { bandOpenDates } = await load("booking/open-dates.js");

test("open dates use the band's local day and exclude booked and unavailable nights", async () => {
  const on = (day) => new Date(`2026-12-${day}T00:00:00Z`);
  const member = (active) => ({ artistId: BAND_A, active, name: "Example Member" });
  const gig = (startsAt, status, type = "gig") => ({ artistId: BAND_A, startsAt, status, type });
  const rule = (weekday, active) => ({ id: `example-rule-${weekday}`, artistId: BAND_A,
    bandMemberId: `example-member-${weekday}`, frequency: "weekly", weekday, startsOn: on("01"),
    untilOn: on("17"), bandMember: member(active) });
  const { client } = database({
    bandEvent: readRows([
      gig(new Date("2026-12-12T02:00:00Z"), "draft"), // Friday locally
      gig(new Date("2026-12-26T02:00:00Z"), "cancelled"),
      gig(new Date("2026-12-27T02:00:00Z"), "confirmed", "rehearsal")
    ]),
    bookingOpportunity: readRows([["hold", "12"], ["offer", "18"], ["confirmed", "19"], ["target", "25"]]
      .map(([stage, day]) => ({ artistId: BAND_A, stage, targetDate: on(day), holdExpiresOn: null }))),
    memberUnavailability: readRows([
      { artistId: BAND_A, bandMember: member(true), startsOn: on("23"), endsOn: on("24") },
      { artistId: BAND_A, bandMember: member(false), startsOn: on("25"), endsOn: on("26") }
    ]),
    memberUnavailabilityRule: readRows([rule(4, true), rule(6, false)])
  });
  const options = { now: new Date("2026-12-10T01:00:00Z"), timezone: "America/Chicago",
    weekdays: [4, 5, 6], days: 17 };
  assert.deepEqual(await bandOpenDates(client, BAND_A, options), ["2026-12-25", "2026-12-26"]);
  assert.deepEqual(await bandOpenDates(client, BAND_A, { ...options, limit: 1 }), ["2026-12-25"]);
  assert.deepEqual(await bandOpenDates(client, BAND_A, { ...options, weekdays: [6] }), ["2026-12-26"]);
  assert.deepEqual(await bandOpenDates(client, BAND_A, { ...options, days: 16 }), ["2026-12-25"]);
});

test("the open dates route gives viewers their band's dates and ignores foreign blockers", async () => {
  const key = "GET /booking-profile/open-dates";
  assert.ok(routeByKey.has(key));
  const now = new Date();
  const read = (rows) => readRows(rows.map((row) => ({ artistId: BAND_B, ...row })));
  const foreignMember = { artistId: BAND_B, active: true, name: "Example Member" };
  const weekdays = [0, 1, 2, 3, 4, 5, 6];
  const readOpenDates = async (foreignRows) => {
    const prisma = database({
      artistBookingProfile: readRows([{ artistId: BAND_A, preferredShowDays: weekdays }]),
      managerSettings: readRows([{ artistId: BAND_A, timezone: "UTC" }]),
      bandEvent: read(foreignRows ? [{ type: "gig", status: "confirmed", startsAt: new Date(now.getTime() + 86_400_000) }] : []),
      bookingOpportunity: read(foreignRows ? [{ stage: "hold", targetDate: new Date(now.getTime() + 2 * 86_400_000) }] : []),
      memberUnavailability: read(foreignRows ? [{ bandMember: foreignMember,
        startsOn: now, endsOn: new Date(now.getTime() + 10 * 86_400_000) }] : []),
      memberUnavailabilityRule: read(foreignRows ? [{ bandMember: foreignMember, frequency: "weekly",
        weekday: now.getUTCDay(), startsOn: now, untilOn: null }] : [])
    }, "viewer");
    return invoke(key, { prisma, dependencies: { BookingProfilesService: new BookingProfilesService(prisma) } });
  };
  const baseline = await readOpenDates(false);
  assert.equal(baseline.dates.length, 6);
  assert.deepEqual(baseline.weekdays, weekdays);
  assert.equal(baseline.horizonDays, 60);
  assert.deepEqual(await readOpenDates(true), baseline);
});

test("notification preferences use the session operator even with a foreign band or operator in the request", async () => {
  const calls = [];
  const dependencies = { NotificationPreferenceService: {
    get: (id) => calls.push(["get", id]),
    update: (id, patch) => calls.push(["update", id, patch])
  } };
  const request = { dependencies, target: BAND_B, query: { operatorId: other.id } };
  await invoke("GET /notification-preferences", request);
  await invoke("PATCH /notification-preferences", { ...request, body: { weeklyDigest: false } });
  assert.throws(() => invoke("PATCH /notification-preferences", {
    ...request, body: { operatorId: other.id, weeklyDigest: true }
  }), status(400));
  assert.deepEqual(calls, [["get", actor.id], ["update", actor.id, { weeklyDigest: false }]]);
});

test("weekly plan and mixed batch scope each row and audit the one approved decision", async () => {
  const { ManagerService } = await load("manager/manager.service.js");
  const { ApprovalsService } = await load("approvals/approvals.service.js");
  const now = new Date("2030-12-02T12:00:00Z");
  const rows = [
    ...bandRows("pitch", { actionType: "outbound_email_batch", sourceKey: null,
      status: "pending", createdAt: now, payload: { proposedInCommand: true,
        drafts: [{ venueId: "room-a", message: { to: "booker@example.com", subject: "Opening slot",
          body: "We are looking to play in OKC. Could we open a show you already have booked at River Room?" } }] } }),
    ...bandRows("social", { actionType: "social_post_batch",
      status: "pending", createdAt: now, payload: {} })
  ].map((row) => boundFixture({ ...row, executionAttemptedAt: null, title: `${row.artistId} ${row.id}` }));
  const approvals = readRows(rows);
  const audits = [];
  const notifications = [];
  const prisma = database({
    approvalRequest: {
      ...approvals,
      findUniqueOrThrow: approvals.findFirst,
      async updateMany({ where, data }) {
        const found = rows.filter((row) => matches(row, where));
        for (const row of found) Object.assign(row, data);
        return { count: found.length };
      }
    },
    task: readRows(bandRows("task", { status: "todo", dueAt: null }).map((row) => ({ ...row, title: `${row.artistId} task` }))),
    managerMemoryFact: readRows(bandRows("fact", { key: "note", sourceType: "manager_chat",
      sensitivity: "normal", updatedAt: now, confirmedAt: null, archivedAt: null }).map((row) => ({ ...row, value: `${row.artistId} memory` }))),
    auditEvent: { create: async ({ data }) => audits.push(data) }
  });
  const audit = new AuditService(prisma);
  const store = guardrailStore();
  store.venue = { findMany: async ({ where }) => where.artistId === BAND_A
    ? [{ id: "room-a", name: "River Room", city: "Oklahoma City" }] : [] };
  const dependencies = {
    ManagerService: new ManagerService(prisma, audit),
    ApprovalsService: new ApprovalsService(prisma, audit, { resolveForArtist: async () => ({ gmailSimulation: true, gmail: { mode: "mock" } }) }, {
      enqueueApprovalNotify: async (event) => notifications.push(event)
    }, undefined, isolatedGuardrails(store))
  };
  const plan = await invoke("GET /manager/weekly-plan", { prisma, dependencies });
  assert.deepEqual(plan.approvalIds, ["pitch-1", "social-1"]);
  assert.deepEqual(plan.focusTasks.map((task) => task.taskId), ["task-1"]);
  assert.deepEqual(plan.memoryToReview.map((fact) => fact.id), ["fact-1"]);
  assert.doesNotMatch(JSON.stringify(plan), /test-band-b|pitch-2|social-2|task-2|fact-2/);
  const body = { items: ["pitch-2", "social-1", "pitch-1", "pitch-1"].map(id => ({ id, expectedRevision: 1, contentHash: rows.find(r => r.id === id).contentHash })), batchKey: "review-001-example" };
  const approve = () => invoke("POST /approvals/batch-approve", { prisma, dependencies, body });
  assert.deepEqual((await approve()).results.map((item) => item.outcome), ["not_found", "forbidden", "approved"]);
  assert.equal((await approve()).alreadyApproved, 1);
  assert.deepEqual(rows.map((row) => row.status), ["approved", "pending", "pending", "pending"]);
  assert.deepEqual(notifications, [{ artistId: BAND_A, approvalId: "pitch-1", event: "approved" }]);
  assert.equal(audits.filter((entry) => entry.action === "approval.approved").length, 1);
  assert.equal(audits.filter(e => e.action !== "approval.decided").length, 6);
  assert.ok(audits.every((entry) => entry.artistId === BAND_A && entry.actorOperatorId === actor.id && (entry.action === "approval.decided" || entry.metadata.batchKey === body.batchKey)));
});

test("a calendar recheck follows the authorized header and excludes foreign records and nested members", async () => {
  const { AskStoryBoardService } = await load("manager/ask-storyboard.service.js");
  const year = String(new Date().getUTCFullYear()+1);
  const first = new Date(year+"-03-01T12:00:00Z");
  const day = new Date(year+"-03-01T00:00:00Z");
  const prisma = database({
    managerSettings: readRows(bandRows("settings", {timezone:"UTC"})),
    bandEvent: readRows(bandRows("show", {type:"gig",status:"confirmed",startsAt:first,timezone:"UTC"})),
    bookingOpportunity: readRows(bandRows("deal", {stage:"offer",targetDate:day})),
    memberUnavailability: readRows([{artistId:BAND_A,bandMemberId:"foreign",startsOn:day,endsOn:day,
      bandMember:{artistId:BAND_B,name:"Wrong player",active:true}}]),
    memberUnavailabilityRule: readRows([])
  });
  const input = {
    prisma, currentArtistId:BAND_B, target:BAND_A, reply:{header() {}},
    body:{city:"Tulsa",month:"March",year,slot:"opening",days:[day.getUTCDay()]},
    dependencies:{
      AskStoryBoardService:new AskStoryBoardService(prisma,unexpected("audit"),unexpected("manager"),{},{}),
      ManagerAssistantRateLimiter:{ allow: async key => key === JSON.stringify([BAND_A,actor.id]) }
    }
  };
  const route = "POST /manager/ask/calendar";
  const { calendar } = await invoke(route,input);
  assert.deepEqual(calendar.nights[0].sources, [
    {kind:"show", href:"/operations/events/show-1?planBand="+BAND_A},
    {kind:"offer", href:"/booking?opportunity=deal-1&planBand="+BAND_A+"#opportunity-deal-1"}
  ]);
  assert.doesNotMatch(JSON.stringify(calendar), /show-2|deal-2|test-band-b|Wrong player|time_off/);
  await assert.rejects(invoke(route,{...input,target:BAND_B}),status(403));
  await assert.rejects(invoke(route,{...input,body:{...input.body,artistId:BAND_B}}),status(400));
});

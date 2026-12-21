// Fail-closed tenant isolation inventory. A new Prisma model, controller
// route, or BullMQ job name that is not explicitly classified here fails
// this suite with an actionable diagnostic — see GUARDRAILS.md "Tenant
// isolation inventory and sweep".
import assert from "node:assert/strict";
import test from "node:test";
import { INDIRECT_MODELS, classifyModel, indirectArtistChecks, schemaModels } from "../../../scripts/artist-audit-checks.mjs";
import { buildChecks, checkColumns, runCheck } from "../../../scripts/audit-artist-references.mjs";
import { discoverRoutes, publicOrPlatform, routes } from "./artist-routes.mjs";
import { outsideArtistPolicy, publicRoutes } from "./route-exemption-reasons.mjs";
import { readdirSync, readFileSync } from "node:fs";
import { SCANNED_BAND_SCOPE, discoverJobs, queueSource, allJobNames, JOB_SCOPE, processorSource } from "./worker-job-inventory.mjs";

const models = schemaModels();

/** Models with no artist/band owner, each with a justified reason. */
const GLOBAL_EXCEPTIONS = {
  Operator: "Platform identity spanning bands via ArtistMembership; not owned by any single band",
  Artist: "The tenant root itself, not a tenant-scoped child record",
  StripeWebhookEvent: "Billing webhook delivery is claimed and deduplicated by Stripe event id before any band is resolved",
  WaitlistSignup: "Public pre-signup waitlist entry recorded before any band exists",
  NotificationPreference: "Operator-level system email preference, not band-scoped (matches the outsideArtistPolicy classification for /notification-preferences)",
  WaitlistCohort: "Platform-admin-issued workspace invite cohort; exists before any band is created",
  CohortInviteCode: "Single-use code under a platform-admin WaitlistCohort; exists before any band is created"
};

test("every Prisma model is classified direct, indirect, or a justified global exception", () => {
  const names = Object.keys(models);
  assert.equal(new Set(names).size, names.length, "duplicate model name");

  const unclassified = [];
  for (const name of names) {
    const classification = classifyModel(models, name);
    if (classification.kind === "direct") continue;
    if (classification.kind === "indirect" && INDIRECT_MODELS[name]) continue;
    if (classification.kind === "unresolved" && GLOBAL_EXCEPTIONS[name]) continue;
    unclassified.push(`${name} (${classification.kind}${classification.kind === "indirect" ? `: resolvable via ${classification.parents.join(", ")}` : ""})`);
  }
  assert.deepEqual(unclassified, [], `Unclassified Prisma model(s) — add to INDIRECT_MODELS or GLOBAL_EXCEPTIONS in tenant-inventory.test.mjs:\n${unclassified.join("\n")}`);

  const staleIndirect = Object.keys(INDIRECT_MODELS).filter((name) => !models[name] || classifyModel(models, name).kind !== "indirect");
  assert.deepEqual(staleIndirect, [], `Stale INDIRECT_MODELS entry no longer indirect or removed: ${staleIndirect.join(", ")}`);

  const staleGlobal = Object.keys(GLOBAL_EXCEPTIONS).filter((name) => !models[name] || classifyModel(models, name).kind !== "unresolved");
  assert.deepEqual(staleGlobal, [], `Stale GLOBAL_EXCEPTIONS entry no longer unresolved or removed: ${staleGlobal.join(", ")}`);
});

test("every indirect model's declared parent chain actually resolves to a direct artist-scoped model", () => {
  const bad = [];
  for (const [name, { parent }] of Object.entries(INDIRECT_MODELS)) {
    const classification = classifyModel(models, name);
    if (classification.kind !== "indirect" || !classification.parents.includes(parent)) {
      bad.push(`${name}.${parent}`);
    }
  }
  assert.deepEqual(bad, [], `Declared parent chain does not resolve to a direct artist-scoped model: ${bad.join(", ")}`);
});

test("Band Memory, Approval and PR 23 models stay direct artist-scoped", () => {
  for (const name of ["BandVoicePreferences", "BandMemoryRule", "ApprovalRequest", "ApprovalDecision", "ApprovalReconciliation", "BillCommitment", "OutreachGuardrailReport"]) {
    assert.equal(classifyModel(models, name)?.kind, "direct", name);
  }
});

test("PR 29 routine models stay direct artist-scoped", () => {
  for (const name of ["BandRoutine", "BandRoutineRun", "BandRoutineDailyUsage", "BandRoutineProcessedItem"]) {
    assert.equal(classifyModel(models, name)?.kind, "direct", name);
  }
});

test("every controller route resolves membership or carries an explicit, non-empty justification", () => {
  const reasons = new Map([...publicRoutes, ...outsideArtistPolicy]);
  assert.deepEqual([...publicOrPlatform].filter((key) => !reasons.has(key)), [], "exempt route missing from route-exemption-reasons.mjs");
  assert.deepEqual([...reasons.keys()].filter((key) => !publicOrPlatform.has(key)), [], "stale route-exemption-reasons.mjs entry no longer exempt");

  const uncovered = routes.filter((route) => !route.scoped && !route.exempt);
  assert.deepEqual(uncovered.map(({ key }) => key), [], "controller route resolves no membership and has no exemption");

  for (const route of routes.filter((r) => r.exempt)) {
    const reason = reasons.get(route.key);
    assert.ok(reason && reason.trim().length > 0, `${route.key} has no justification reason`);
  }
});

test("Band Memory, Approval and PR 23 routes resolve band membership", () => {
  const byKey = new Map(routes.map((route) => [route.key, route]));
  for (const key of [
    "GET /band-preferences", "POST /band-memory", "PATCH /band-memory/:id", "DELETE /band-memory/:id",
    "GET /approvals/:id/guardrails", "GET /approvals/:id", "GET /approvals/:id/decisions", "PATCH /approvals/:id/content",
    "POST /approvals/:id/decide", "POST /approvals/:id/execute",
    "GET /routines", "POST /routines/compile", "GET /routines/:id", "POST /routines/:id/trial", "POST /routines/:id/activate"
  ]) {
    const route = byKey.get(key);
    assert.ok(route, `${key} missing from the controller route inventory`);
    assert.equal(route.scoped, true, key);
    assert.equal(route.exempt, false, key);
  }
});

test("every BullMQ worker job name is classified band-scoped or an explicit, justified global job", () => {
  assert.deepEqual([...allJobNames].sort(), Object.keys(JOB_SCOPE).sort());
  for (const [name, reason] of Object.entries(JOB_SCOPE)) {
    assert.ok(reason.startsWith("band:") || reason.startsWith("indirect:"), `${name}: reason must start with "band:" or "indirect:"`);
  }
});

test("scan jobs require band scope and venue.enrich stamps its resolved owner", async () => {
  const { scanIds } = (await import("../dist/queue/workflow-jobs.js")).default;
  const { WorkflowJobProcessorService } = (await import("../dist/workflow-automation/workflow-job-processor.service.js")).default;
  const events = [];
  const processor = new WorkflowJobProcessorService({ client: { venue: {
    findUnique: async ({ where }) => { assert.equal(where.id, "venue-b"); return { artistId: "b" }; }
  } } }, { log: event => events.push(event) });
  assert.deepEqual(Object.keys(scanIds).sort(), Object.keys(JOB_SCOPE).filter(key => JOB_SCOPE[key] === SCANNED_BAND_SCOPE).sort());
  for (const name of Object.keys(scanIds)) {
    await assert.rejects(processor.process({ name, data: {} }), /Band required/);
  }
  await processor.process({ name: "venue.enrich", data: { venueId: "venue-b" } });
  assert.deepEqual(events.map(event => event.artistId), ["b"]);
});

test("the relationship audit covers Band Memory, Approval, and every newly classified indirect model", () => {
  const { checks } = buildChecks(models);
  const relations = checks.map((check) => check.relation);
  for (const prefix of ["BandMemoryRule.", "BandVoicePreferences.", "ApprovalRequest.", "ApprovalDecision.", "ApprovalReconciliation.", "OutreachGuardrailReport.", "BillCommitment."]) {
    assert.ok(relations.some((relation) => relation.startsWith(prefix)), `No audit check covers ${prefix}`);
  }
  for (const name of ["NetworkConnectionVenue", "SocialPostTarget", "ManagerMessage"]) {
    assert.ok(
      relations.some((relation) => relation.startsWith(`${name}.`) && relation.includes("indirect ownership")),
      `No indirect-ownership audit check covers ${name}`
    );
  }
});

test("every audit check selects only opaque record identifiers, never secrets or free text", () => {
  const { checks } = buildChecks(models);
  for (const check of checks) {
    const bad = checkColumns(check.query).filter((name) => !["recordId", "recordArtistId", "relatedId", "relatedArtistId"].includes(name));
    assert.deepEqual(bad, [], `${check.relation} selects non-allowlisted column(s): ${bad.join(", ")}`);
  }
});

// --- Fail-closed self-tests: prove the checkers above actually catch a deliberately invalid fixture. ---

test("fail-closed: an unclassified test-only model is reported, not silently skipped", () => {
  const fixture = { ...models, __TestOnlyUnclassifiedModel__: { name: "__TestOnlyUnclassifiedModel__", fields: [{ name: "id", type: "String" }] } };
  const classification = classifyModel(fixture, "__TestOnlyUnclassifiedModel__");
  assert.equal(classification.kind, "unresolved");
  assert.ok(!GLOBAL_EXCEPTIONS.__TestOnlyUnclassifiedModel__, "fixture must not already be an allowed exception");
});

test("fail-closed: an uncovered test-only route handler is reported, not silently skipped", () => {
  const fixtureRoutes = discoverRoutes([["fixture.ts", '@Controller() class Test { @Get("__test-only-uncovered__") read() {} }']]);
  const uncovered = fixtureRoutes.filter((route) => !route.scoped && !route.exempt);
  assert.deepEqual(uncovered.map(({ key }) => key), ["GET /__test-only-uncovered__"]);
});

test("fail-closed: a test-only model with two disagreeing parent relations is caught by the generated indirect check", () => {
  const fixture = {
    ...models,
    __TestOnlyHub__: {
      name: "TestOnlyHub",
      dbName: "TestOnlyHub",
      fields: [
        { name: "id", type: "String" },
        { name: "artistId", type: "String" },
        { name: "artist", type: "Artist", relationFromFields: ["artistId"], relationToFields: ["id"] }
      ]
    },
    __TestOnlyLeaf__: {
      name: "TestOnlyLeaf",
      dbName: "TestOnlyLeaf",
      fields: [
        { name: "id", type: "String" },
        { name: "hubId", isRequired: true, type: "String" },
        { name: "otherHubId", type: "String" },
        { name: "hub", type: "__TestOnlyHub__", relationFromFields: ["hubId"], relationToFields: ["id"] },
        { name: "otherHub", type: "__TestOnlyHub__", relationFromFields: ["otherHubId"], relationToFields: ["id"] }
      ]
    }
  };
  // Both relations resolve to the SAME model, which does carry artistId, so the
  // generator must still emit a cross-check between them — proving it does not
  // require two distinct target types, only two distinct resolvable relations.
  const generated = indirectArtistChecks(fixture).filter((check) => check.relation.startsWith("__TestOnlyLeaf__."));
  assert.equal(generated.length, 1, "expected exactly one hub-vs-sibling check for the test-only leaf model");
  assert.match(generated[0].query, /IS DISTINCT FROM/, "the generated check must compare the two relations' artistId values");
  assert.equal(classifyModel(fixture, "__TestOnlyLeaf__").kind, "indirect");
});

test("worker discovery includes single quotes and rejects unknown dispatch and Worker sites", () => {
  const change = label => discoverJobs(processorSource.replace('case "venue.enrich":', label), queueSource);
  assert.ok(change("case 'unclassified':").includes("unclassified"));
  for (const label of ["case CONSTANT:", "default:"]) assert.throws(() => change(label), /literal job case/);
  assert.throws(() => discoverJobs(processorSource, queueSource, ["new Worker('other', handler)"]), /Worker/);
  assert.throws(() => discoverJobs(processorSource, queueSource.replace('"booking-agent.run"', "NAME")), /constant/);
  assert.throws(() => discoverJobs(processorSource, queueSource.replace("if (job.name", "if (job.name === 'other') return; if (job.name")), /queue dispatch/);
});

test("route discovery covers inherited HEAD and rejects aliases, composed and multiple verbs", () => {
  const scan = source => discoverRoutes([["fixture.ts", source]]);
  assert.deepEqual(scan('class Base { @Head("ping") ping() {} } @Controller("x") class C extends Base {}').map(r => r.key), ["HEAD /x/ping"]);
  assert.throws(() => scan('import { Get as Read } from "@nestjs/common"; @Controller() class C { @Read() get() {} }'), /Aliased/);
  assert.throws(() => scan('@Controller() class C { @Get() @Post() get() {} }'), /Multiple/);
  assert.throws(() => scan('@Controller() class C { @Composed() get() {} }'), /Unknown/);
});

test("audit rejects wildcard, unaliased, disguised and unexpected result fields", async () => {
  for (const item of ['n."note"', '*', 'n.*', 'n."payload" AS "relatedId"', 'n."metadata"->>\'managerRunId\' AS "relatedId"']) {
    assert.throws(() => checkColumns(`SELECT n."id" AS "recordId", ${item} FROM "Note" n`), /projection/);
  }
  const client = { query: async () => ({ fields: [{ name: "secret" }], rows: [{ total: 1 }] }) };
  await assert.rejects(runCheck(client, { query: 'SELECT r."id" AS "recordId" FROM "Artist" r' }), /result fields/);
});

test("an absent optional first parent cannot mask disagreement between populated siblings", () => {
  const model = structuredClone(models.SocialPostTarget);
  model.fields.unshift({ name: "optionalId", isRequired: false },
    { name: "optional", type: "SocialPost", relationFromFields: ["optionalId"], relationToFields: ["id"] });
  const fixture = { ...models, SocialPostTarget: model };
  const check = indirectArtistChecks(fixture).find(c => c.relation.startsWith("SocialPostTarget.post ↔ SocialPostTarget.account"));
  assert.ok(check);
  assert.doesNotMatch(check.query, /optionalId/);
  model.fields.find(f => f.name === "postId").isRequired = false;
  assert.throws(() => indirectArtistChecks(fixture), /required ownership parent/);
});

test("indirect siblings resolve through transitive ownership chains at both ends", () => {
  const fixture = { ...models, Nested: { fields: [
    { name: "id" }, { name: "itemId", isRequired: true }, { name: "targetId", isRequired: false },
    { name: "item", type: "SetlistItem", relationFromFields: ["itemId"], relationToFields: ["id"] },
    { name: "target", type: "SocialPostTarget", relationFromFields: ["targetId"], relationToFields: ["id"] }
  ] } };
  const check = indirectArtistChecks(fixture).find(c => c.relation.startsWith("Nested.item ↔ Nested.target"));
  assert.match(check.query, /JOIN "SetlistItem" .*JOIN "Setlist" .*JOIN "SocialPostTarget" .*JOIN "SocialPost"/);
  assert.match(check.query, /h1\."artistId" IS DISTINCT FROM t1\."artistId"/);
});

// AuditEvent.artistId has no foreign key to Artist, so deleting a fixture band
// leaves its audit events behind as orphans that fail db:audit-relationships.
// Every integration test that deletes bands must delete their audit events first
// (or truncate the whole database, as core-workflows does).
export function integrationFilesLeavingAuditEvents(files) {
  return Object.entries(files)
    .filter(([, source]) => (/\bartist\.delete(Many)?\(/.test(source) || /DELETE FROM "Artist"/.test(source)) &&
      !source.includes("auditEvent.deleteMany") && !/DELETE FROM "AuditEvent"/.test(source))
    .map(([name]) => name)
    .sort();
}

test("integration teardowns delete fixture audit events before deleting bands", () => {
  const dir = new URL("./integration/", import.meta.url);
  const files = Object.fromEntries(readdirSync(dir).filter(n => n.endsWith(".test.mjs"))
    .map(n => [n, readFileSync(new URL(n, dir), "utf8")]));
  assert.ok(Object.keys(files).length > 50, "integration suite discovered");
  assert.deepEqual(integrationFilesLeavingAuditEvents(files), []);
  assert.deepEqual(integrationFilesLeavingAuditEvents({
    "leak.test.mjs": "after(() => client.artist.deleteMany({ where: { id } }));",
    "single.test.mjs": "await db.artist.delete({ where: { id } });",
    "clean.test.mjs": "await client.auditEvent.deleteMany({ where }); await client.artist.deleteMany({ where });"
  }), ["leak.test.mjs", "single.test.mjs"]);
});

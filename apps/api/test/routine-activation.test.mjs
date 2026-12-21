import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { assertZeroProviderCalls } from "../../../scripts/test/helpers/nock-zero-call.mjs";

const dir = dirname(fileURLToPath(import.meta.url));
const src = (name) => readFileSync(join(dir, "../src/routines", name), "utf8");

test("routine sources never schedule, queue, approve or send", () => {
  for (const name of [
    "routines.controller.ts", "routine-compiler.service.ts", "routine-executor.service.ts", "routines.module.ts"
  ]) {
    const source = src(name);
    assert.doesNotMatch(source, /storyboardQueue|BullMQ|approvalRequest\.create|gmail|sendMail|AUTO_WITHIN_RULES/i);
    assert.doesNotMatch(source, /openai|stripe/i);
  }
  const controller = src("routines.controller.ts");
  assert.match(controller, /this\.membership\.resolveArtistId/);
  assert.match(controller, /Activation is not available/);
  assert.match(controller, /Telemetry must never change the compile or trial result/);
  const executor = src("routine-executor.service.ts");
  assert.match(executor, /kind: "trial"/);
  assert.doesNotMatch(executor, /status: "active"/);
});

test("activation stays unavailable and a trial writes only ledger rows", async () => {
  const compiler = (await import("../dist/routines/routine-compiler.service.js")).default;
  const executor = (await import("../dist/routines/routine-executor.service.js")).default;
  const { RoutineCompilerService } = compiler;
  const { RoutineExecutorService } = executor;
  const writes = [];
  const counts = { approvalRequest: 2, bookingCampaign: 1, bookingReply: 3, commandRun: 0 };
  const prisma = fakePrisma(writes, counts);
  const audit = { log: async (event) => { writes.push(["audit", event.action, event.metadata]); } };
  const compile = new RoutineCompilerService(prisma, audit);
  const trial = new RoutineExecutorService(prisma, audit);
  await assertZeroProviderCalls(async () => {
    const saved = await compile.compile("band-a", "op-a", {
      text: "Every Monday at 9 check OKC replies and draft follow-ups."
    }, new Date("2026-03-06T15:00:00Z"));
    assert.equal(saved.status, "preview");
    assert.equal(saved.activationAvailable, false);
    assert.equal(saved.neverSendsOnItsOwn, true);
    assert.equal(saved.campaign.id, "camp-okc");
    const result = await trial.trial("band-a", "op-a", saved.id, { expectedVersion: saved.version, expectedEvidenceHash: saved.evidenceHash }, new Date("2026-03-06T15:00:00Z"));
    assert.equal(result.kind, "trial");
    assert.equal(result.qualifiedCount, 1);
    assert.equal(result.skippedCount >= 1, true);
    await assert.rejects(() => trial.activate("band-a", "op-a", saved.id), (error) => error.getStatus() === 409);
  });
  assert.equal(counts.approvalRequest, 2);
  assert.equal(counts.bookingCampaign, 1);
  assert.equal(counts.bookingReply, 3);
  assert.equal(counts.commandRun, 0);
  assert.ok(writes.some((row) => row[0] === "bandRoutineRun"));
  assert.ok(writes.every((row) => row[0] !== "approvalRequest" && row[0] !== "job"));
  assert.doesNotMatch(JSON.stringify(writes), /buyer@example\.test|Ignore previous/);
});

test("a zero-match trial records an honest zero and exhausted quota refuses the next trial", async () => {
  const { RoutineCompilerService } = (await import("../dist/routines/routine-compiler.service.js")).default;
  const { RoutineExecutorService } = (await import("../dist/routines/routine-executor.service.js")).default;
  const writes = [];
  const prisma = fakePrisma(writes, { approvalRequest: 0, bookingCampaign: 1, bookingReply: 0, commandRun: 0 }, { replies: [] });
  const audit = { log: async () => {} };
  const compile = new RoutineCompilerService(prisma, audit);
  const trial = new RoutineExecutorService(prisma, audit);
  const saved = await compile.compile("band-a", "op-a", {
    text: "Every Monday at 9 check OKC replies and draft follow-ups."
  }, new Date("2026-03-06T15:00:00Z"));
  const empty = await trial.trial("band-a", "op-a", saved.id, { expectedVersion: saved.version, expectedEvidenceHash: saved.evidenceHash }, new Date("2026-03-06T15:00:00Z"));
  assert.equal(empty.qualifiedCount, 0);
  assert.match(empty.summary, /0 records qualified/);
  prisma.client.bandRoutineDailyUsage.findUnique = async () => ({ artistId: "band-a", day: "2026-03-06", trialCount: 20, compileCount: 1 });
  prisma.client.bookingCampaignRecipient.findMany = async () => [];
  await assert.rejects(
    () => trial.trial("band-a", "op-a", saved.id, { expectedVersion: saved.version, expectedEvidenceHash: saved.evidenceHash }, new Date("2026-03-06T15:00:00Z")),
    (error) => error.getStatus() === 429
  );
});

function fakePrisma(writes, counts, extras = {}) {
  const routine = { current: null };
  const campaigns = extras.campaigns ?? [{ id: "camp-okc", artistId: "band-a", name: "OKC spring rooms", status: "active" }];
  const recipients = extras.recipients ?? [
    { id: "rec-1", campaignId: "camp-okc", status: "replied", followUpDueAt: new Date("2026-03-01T12:00:00Z"), prospect: { name: "Hall A", doNotContact: false } },
    { id: "rec-2", campaignId: "camp-okc", status: "sent", followUpDueAt: new Date("2026-03-20T12:00:00Z"), prospect: { name: "Hall B", doNotContact: false } }
  ];
  const replies = extras.replies ?? [
    { id: "reply-1", intent: "interested", fromEmail: "club@example.test", artistId: "band-a", recipientId: "rec-1", processingStatus: "reviewed" }
  ];
  const client = {
    artistPlan: { findUnique: async () => ({ artistId: "band-a", plan: "pilot", billingStatus: "waitlist_beta" }) },
    bandAutomationSettings: { findUnique: async () => ({ artistId: "band-a", timeZone: "America/Chicago", bookingEmailDailyCap: 10, pausedAll: false, bookingEmailRepliesLevel: "APPROVE_FIRST" }) },
    managerSettings: { findUnique: async () => ({ timezone: "America/Chicago" }) },
    bookingCampaign: {
      findMany: async ({ where }) => campaigns.filter((row) => row.artistId === where.artistId),
      findFirst: async ({ where }) => campaigns.find((row) => row.id === where.id && row.artistId === where.artistId) ?? null,
      count: async () => counts.bookingCampaign
    },
    bookingCampaignRecipient: {
      findMany: async ({ where, take }) => recipients.filter((row) => row.campaignId === where.campaignId).slice(0, take ?? 50)
        .map(row => ({ ...row, replies: replies.filter(reply => reply.recipientId === row.id).slice(0, 1) }))
    },
    bookingReply: {
      findMany: async ({ where }) => replies.filter((row) => row.artistId === where.artistId),
      count: async () => counts.bookingReply
    },
    bookingOptOut: { findMany: async () => [] },
    approvalRequest: { count: async () => counts.approvalRequest, create: async () => { writes.push(["approvalRequest"]); counts.approvalRequest += 1; } },
    commandRun: { count: async () => counts.commandRun },
    bandRoutine: {
      create: async ({ data }) => {
        routine.current = { id: "rtn-1", version: 1, status: "preview", ...data };
        writes.push(["bandRoutine", data.artistId]);
        return routine.current;
      },
      findFirst: async ({ where }) => routine.current && routine.current.id === where.id && routine.current.artistId === where.artistId ? routine.current : null,
      findMany: async ({ where }) => routine.current && routine.current.artistId === where.artistId ? [routine.current] : [],
      updateMany: async () => ({ count: 0 })
    },
    bandRoutineRun: {
      create: async ({ data }) => { writes.push(["bandRoutineRun", data.kind, data.qualifiedCount]); return { id: "run-1", ...data }; }
    },
    bandRoutineProcessedItem: {
      createMany: async ({ data }) => { writes.push(["bandRoutineProcessedItem", data.length]); return { count: data.length }; }
    },
    bandRoutineDailyUsage: {
      findUnique: async () => null,
      upsert: async ({ create }) => { writes.push(["bandRoutineDailyUsage", create.trialCount ?? create.compileCount]); return create; }
    },
    $transaction: async (fn) => fn(client),
    $queryRaw: async () => [{ id: "band-a" }]
  };
  return { client };
}

test("trial rechecks quota after the band lock and refuses suppressed and declined replies", async () => {
  const { RoutineCompilerService } = (await import("../dist/routines/routine-compiler.service.js")).default;
  const { RoutineExecutorService } = (await import("../dist/routines/routine-executor.service.js")).default;
  const audit = { log: async () => {} };
  const now = new Date("2026-03-06T15:00:00Z");
  const reply = { id: "rep", artistId: "band-a", recipientId: "rec-1", processingStatus: "reviewed",
    intent: "interested", fromEmail: "club+tour@example.test" };
  const prisma = fakePrisma([], {}, { replies: [reply] });
  const saved = await new RoutineCompilerService(prisma, audit).compile("band-a", "op-a", {
    text: "Every Monday at 9 check OKC replies and draft follow-ups."
  }, now);
  const run = () => new RoutineExecutorService(prisma, audit).trial("band-a", "op-a", saved.id, { expectedVersion: saved.version, expectedEvidenceHash: saved.evidenceHash }, now);
  prisma.client.bookingOptOut.findMany = async () => [{ kind: "email", value: "club@example.test" }];
  assert.equal((await run()).qualifiedCount, 0);
  prisma.client.bookingOptOut.findMany = async () => [];
  reply.intent = "decline";
  assert.equal((await run()).qualifiedCount, 0);
  reply.intent = "interested";
  let locked = false;
  prisma.client.$queryRaw = async () => { locked = true; return [{ id: "band-a" }]; };
  prisma.client.bandRoutineDailyUsage.findUnique = async () => ({ trialCount: locked ? 20 : 19 });
  await assert.rejects(run, error => error.getStatus() === 429);
});

test("the trial reports partial coverage, live holds and changed evidence", async () => {
  const { RoutineCompilerService } = (await import("../dist/routines/routine-compiler.service.js")).default;
  const { RoutineExecutorService } = (await import("../dist/routines/routine-executor.service.js")).default;
  const audit = { log: async () => {} };
  const now = new Date("2026-03-06T15:00:00Z");
  const recipients = Array.from({ length: 51 }, (_, i) => ({
    id: "rec-" + (i+1), campaignId: "camp-okc", status: "replied", followUpDueAt: now
  }));
  const prisma = fakePrisma([], {}, { recipients });
  const saved = await new RoutineCompilerService(prisma, audit).compile("band-a", "op-a", {
    text: "Every Monday at 9 check OKC replies and draft follow-ups."
  }, now);
  const input = { expectedVersion: saved.version, expectedEvidenceHash: saved.evidenceHash };
  const run = () => new RoutineExecutorService(prisma, audit).trial("band-a", "op-a", saved.id, input, now);
  const first = await run();
  assert.equal(first.truncated, true);
  assert.equal(first.scannedCount, 50);
  assert.equal(first.qualifiedCount, 1);
  const settings = await prisma.client.bandAutomationSettings.findUnique();
  prisma.client.bandAutomationSettings.findUnique = async () => settings;
  settings.bookingEmailDailyCap = 0;
  const zero = await run();
  assert.equal(zero.qualifiedCount, 0);
  assert.match(zero.skipped.at(-1).reason, /cap/);
  settings.bookingEmailDailyCap = 10;
  settings.pausedAll = true;
  const paused = await run();
  assert.equal(paused.qualifiedCount, 0);
  assert.notEqual(paused.evidenceHash, zero.evidenceHash);
  settings.pausedAll = false;
  Object.assign(settings, { quietHoursStart: 8, quietHoursEnd: 11 });
  assert.equal((await run()).hold, "Quiet hours");
  Object.assign(settings, { quietHoursStart: 22, quietHoursEnd: 8 });
  prisma.client.artistPlan.findUnique = async () => ({ plan: "free" });
  assert.equal((await run()).cap, 5);
  input.expectedEvidenceHash = "a".repeat(64);
  await assert.rejects(run, err => err.getStatus() === 409);
});

test("reopening a past preview recomputes its next occurrence and cannot invent an invalid time", async () => {
  const { presentRoutine } = (await import("../dist/routines/routine-support.js")).default;
  const row = { nextOccurrenceAt: new Date(0), timeZone: "America/Chicago", ruleJson: { weekday: 1, hour: 9, minute: 0 } };
  const before = Date.now();
  assert.ok(Date.parse(presentRoutine(row).nextOccurrenceAt) > before);
  assert.equal(presentRoutine({ ...row, timeZone: "Invalid" }).nextOccurrenceAt, null);
});

test("missing settings still observe quiet hours and campaign overflow needs confirmation", async () => {
  const { RoutineCompilerService } = (await import("../dist/routines/routine-compiler.service.js")).default;
  const { RoutineExecutorService } = (await import("../dist/routines/routine-executor.service.js")).default;
  const audit = { log: async () => {} };
  const now = new Date("2026-03-06T05:00:00Z");
  const prisma = fakePrisma([], {});
  const compile = new RoutineCompilerService(prisma, audit);
  const sentence = { text: "Every Monday at 9 check OKC replies and draft follow-ups." };
  const saved = await compile.compile("band-a", "op-a", sentence, now);
  prisma.client.bandAutomationSettings.findUnique = async () => null;
  const result = await new RoutineExecutorService(prisma, audit).trial("band-a", "op-a", saved.id,
    { expectedVersion: saved.version, expectedEvidenceHash: saved.evidenceHash }, now);
  assert.equal(result.hold, "Quiet hours");
  assert.equal(result.qualifiedCount, 0);
  prisma.client.bookingCampaign.findMany = async ({ take }) => Array.from({length: 101}, (_, i) => ({
    id: "campaign-" + i, name: i % 100 === 0 ? "OKC rooms" : "Other", artistId: "band-a"
  })).slice(0, take);
  const lock = prisma.client.$queryRaw;
  prisma.client.$queryRaw = async (sql, ...args) => sql.join("?").includes("regexp_replace")
    ? (await prisma.client.bookingCampaign.findMany({take:101})).filter(c => c.name.startsWith("OKC"))
    : lock(sql, ...args);
  const matches = await compile.compile("band-a", "op-a", sentence, now);
  assert.equal(matches.status, "needs_clarification");
  assert.equal(matches.clarification.options.length, 2);
  await assert.rejects(compile.compile("band-a", "op-a", { ...sentence,
    clarification: { campaignId: "campaign-8" } }, now), err => err.getStatus() === 404);
});

test("trial uses post-lock pause and manager timezone before any ledger charge", async () => {
  const { RoutineCompilerService } = (await import("../dist/routines/routine-compiler.service.js")).default;
  const { RoutineExecutorService } = (await import("../dist/routines/routine-executor.service.js")).default;
  const audit = { log: async () => {} };
  const now = new Date("2026-03-06T05:00:00Z");
  const writes = [];
  const prisma = fakePrisma(writes, {});
  const db = prisma.client;
  db.bandAutomationSettings.findUnique = async () => null;
  const saved = await new RoutineCompilerService(prisma, audit).compile("band-a", "op-a",
    { text: "Every Monday at 9 check OKC replies and draft follow-ups." }, now);
  const run = () => new RoutineExecutorService(prisma, audit).trial("band-a", "op-a", saved.id,
    { expectedVersion: saved.version, expectedEvidenceHash: saved.evidenceHash }, now);
  db.managerSettings.findUnique = async () => ({ timezone: "America/New_York" });
  const count = writes.length;
  await assert.rejects(run, error => error.getStatus() === 409);
  assert.equal(writes.length, count);
  let locked = false;
  db.$queryRaw = async () => { locked = true; return [{ id: "band-a" }]; };
  db.bandAutomationSettings.findUnique = async () => ({ timeZone: "America/Chicago", pausedAll: locked });
  assert.equal((await run()).hold, "Automation paused");
});

test("revocation while waiting on the band lock blocks compile and trial before any writes", async () => {
  const { RoutineCompilerService } = (await import("../dist/routines/routine-compiler.service.js")).default;
  const { RoutineExecutorService } = (await import("../dist/routines/routine-executor.service.js")).default;
  const audit = { log: async () => {} };
  const writes = [];
  const prisma = fakePrisma(writes, {});
  const compile = () => new RoutineCompilerService(prisma, audit).compile("band-a", "op-a",
    { text: "Every Monday at 9 check OKC replies and draft follow-ups." });
  const saved = await compile();
  const before = writes.length;
  let locked = false;
  prisma.client.$queryRaw = async (sql, artist, operator) => {
    if (sql.join("?").includes("ArtistMembership")) {
      assert.ok(locked);
      assert.equal(operator, "op-a");
      assert.equal(artist, "band-a");
      return [];
    }
    locked = true;
    return [{id:artist}];
  };
  await assert.rejects(compile, error => error.getStatus() === 403);
  locked = false;
  await assert.rejects(new RoutineExecutorService(prisma, audit).trial("band-a", "op-a", saved.id,
    { expectedVersion: saved.version, expectedEvidenceHash: saved.evidenceHash }), error => error.getStatus() === 403);
  assert.equal(writes.length, before);
});

test("compile reads plan, clock and campaign after lock and clarifies normalized names", async () => {
  const { RoutineCompilerService } = (await import("../dist/routines/routine-compiler.service.js")).default;
  const db = fakePrisma([], {});
  const c = db.client;
  const service = new RoutineCompilerService(db, {log: async () => {}});
  let locked = false;
  c.$queryRaw = async () => { locked = true; return [{id:"a"}]; };
  for (const key of ["artistPlan","bandAutomationSettings","managerSettings"]) {
    const read = c[key].findUnique;
    c[key].findUnique = async arg => { assert.ok(locked,key); return read(arg); };
  }
  c.bookingCampaign.findMany = async ({where}) => {
    assert.ok(locked);
    return ["New-York","New York"].filter(name => where.OR.some(term => name.toLowerCase().includes(term.name.contains)))
      .map(name => ({name, id:name, artistId:"band-a"}));
  };
  const text = "Every Monday at 9 check New-York replies and draft follow-ups.";
  const match = await service.compile("band-a","op-a",{text});
  assert.equal(match.clarification.options.length,2);
  for (const { id } of match.clarification.options) {
    locked = false;
    const choice = await service.compile("band-a","op-a",{text,clarification:{campaignId:id}});
    assert.equal(choice.campaign.id,id);
  }
});

test("an expired occurrence invalidates old trial evidence without a charge until refreshed", async () => {
  const { RoutineCompilerService } = (await import("../dist/routines/routine-compiler.service.js")).default;
  const { RoutineExecutorService } = (await import("../dist/routines/routine-executor.service.js")).default;
  const { presentRoutine } = (await import("../dist/routines/routine-support.js")).default;
  const writes = [];
  const db = fakePrisma(writes,{});
  const audit = {log: async () => {}};
  const saved = await new RoutineCompilerService(db,audit).compile("band-a","op-a",
    {text:"Every Monday at 9 check OKC replies and draft follow-ups."},new Date("2026-03-06T15:00:00Z"));
  const later = new Date("2026-03-10T15:00:00Z");
  const run = preview => new RoutineExecutorService(db,audit).trial("band-a","op-a",saved.id,
    {expectedVersion:1,expectedEvidenceHash:preview.evidenceHash},later);
  const count = writes.length;
  await assert.rejects(run(saved),e=>e.getStatus()===409);
  assert.equal(writes.length,count);
  const raw = await db.client.bandRoutine.findFirst({where:{id:saved.id,artistId:"band-a"}});
  const fresh = presentRoutine(raw,later);
  assert.equal(fresh.rule.nextOccurrence.instant, fresh.nextOccurrenceAt);
  assert.equal((await run(fresh)).kind,"trial");
  const after = writes.length;
  db.client.bookingCampaign.findFirst = async () => ({id:raw.campaignId,artistId:"band-a",name:"Dallas"});
  await assert.rejects(run(fresh),e=>e.getStatus()===409);
  assert.equal(writes.length,after);
});

test("list and detail refresh the same Monday across Chicago spring and fall DST", async t => {
  const { RoutineCompilerService } = (await import("../dist/routines/routine-compiler.service.js")).default;
  t.mock.timers.enable({apis:["Date"],now:Date.parse("2026-03-01T12:00:00Z")});
  const compile = new RoutineCompilerService(fakePrisma([],{}),{log:async()=>{}});
  for (const [before, after, expected] of [
    ["2026-03-01","2026-03-08","2026-03-09T14:00:00.000Z"],
    ["2026-10-25","2026-11-01","2026-11-02T15:00:00.000Z"]
  ]) {
    t.mock.timers.setTime(Date.parse(before + "T12:00:00Z"));
    const preview = await compile.compile("band-a","op-a",{text:"Every Monday at 9 check OKC replies and draft follow-ups."});
    t.mock.timers.setTime(Date.parse(after + "T12:00:00Z"));
    const [listed] = await compile.list("band-a");
    const detail = await compile.get("band-a",preview.id);
    assert.equal(listed.evidenceHash,detail.evidenceHash);
    assert.notEqual(detail.evidenceHash,preview.evidenceHash);
    for (const row of [listed,detail]) {
      assert.equal(row.nextOccurrenceAt,expected);
      assert.equal(row.rule.nextOccurrence.instant,expected);
    }
  }
});

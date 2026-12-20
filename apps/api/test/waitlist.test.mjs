import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const mod = await import(pathToFileURL(join(dir, "../dist/waitlist/waitlist.service.js")).href);
const { WaitlistService } = mod;

function mockPrisma(overrides = {}) {
  return {
    client: {
      waitlistSignup: {
        findUnique: overrides.findUnique ?? (async () => null),
        findFirst: overrides.findFirst ?? (async () => null),
        create: overrides.create ?? (async (args) => ({ id: "test-id", ...args.data })),
        update: overrides.update ?? (async (args) => ({ id: args.where.id, ...args.data })),
        findMany: overrides.findMany ?? (async () => [])
      }
    }
  };
}

function validBody(email = "test@example.com") {
  return { email, renderedAt: Date.now() - 10_000 };
}

test("new signup returns 202 shape with answerToken", async () => {
  const svc = new WaitlistService(mockPrisma());
  const result = await svc.signup(validBody());
  assert.equal(result.ok, true);
  assert.equal(typeof result.answerToken, "string");
  assert.ok(result.answerToken.length > 0);
});

test("duplicate email returns 202 without calling create", async () => {
  let createCalled = false;
  const svc = new WaitlistService(mockPrisma({
    findUnique: async () => ({ id: "existing", email: "dupe@example.com" }),
    create: async () => { createCalled = true; return {}; }
  }));
  const result = await svc.signup(validBody("dupe@example.com"));
  assert.equal(result.ok, true);
  assert.equal(typeof result.answerToken, "string");
  assert.equal(createCalled, false);
});

test("honeypot field filled returns 202 without database calls", async () => {
  let findCalled = false;
  let createCalled = false;
  const svc = new WaitlistService(mockPrisma({
    findUnique: async () => { findCalled = true; return null; },
    create: async () => { createCalled = true; return {}; }
  }));
  const result = await svc.signup({ ...validBody(), website: "http://spam.com" });
  assert.equal(result.ok, true);
  assert.equal(typeof result.answerToken, "string");
  assert.equal(findCalled, false);
  assert.equal(createCalled, false);
});

test("fast submit (renderedAt too recent) throws", async () => {
  const svc = new WaitlistService(mockPrisma());
  await assert.rejects(
    svc.signup({ email: "fast@example.com", renderedAt: Date.now() }),
    (err) => err.constructor.name === "BadRequestException"
  );
});

test("global rate cap trips after 30 signups", async () => {
  const svc = new WaitlistService(mockPrisma());
  for (let i = 0; i < 30; i++) {
    await svc.signup(validBody(`user${i}@example.com`));
  }
  await assert.rejects(
    svc.signup(validBody("user31@example.com")),
    (err) => err.constructor.name === "BadRequestException"
  );
});

test("invalid email throws BadRequestException", async () => {
  const svc = new WaitlistService(mockPrisma());
  await assert.rejects(
    svc.signup({ email: "", renderedAt: Date.now() - 10_000 }),
    (err) => err.constructor.name === "BadRequestException"
  );
  await assert.rejects(
    svc.signup({ email: "notanemail", renderedAt: Date.now() - 10_000 }),
    (err) => err.constructor.name === "BadRequestException"
  );
});

test("missing email throws BadRequestException", async () => {
  const svc = new WaitlistService(mockPrisma());
  await assert.rejects(
    svc.signup({ renderedAt: Date.now() - 10_000 }),
    (err) => err.constructor.name === "BadRequestException"
  );
});

test("answers PATCH with valid token updates once", async () => {
  let updateCalled = false;
  let updateArgs = null;
  const svc = new WaitlistService(mockPrisma({
    findFirst: async () => ({ id: "row-1", answerTokenHash: "abc", bandType: null, createdAt: new Date() }),
    update: async (args) => { updateCalled = true; updateArgs = args; return {}; }
  }));
  await svc.submitAnswers({
    answerToken: "some-token",
    bandType: "cover",
    booksShows: "yes"
  });
  assert.equal(updateCalled, true);
  assert.equal(updateArgs.where.id, "row-1");
  assert.equal(updateArgs.data.bandType, "cover");
  assert.equal(updateArgs.data.booksShows, "yes");
});

test("answers PATCH with already-used token does not call update", async () => {
  let updateCalled = false;
  const svc = new WaitlistService(mockPrisma({
    findFirst: async () => ({ id: "row-2", answerTokenHash: "abc", bandType: "original", createdAt: new Date() }),
    update: async () => { updateCalled = true; return {}; }
  }));
  await svc.submitAnswers({ answerToken: "some-token", bandType: "cover" });
  assert.equal(updateCalled, false);
});

test("answers PATCH with unknown token does not call update", async () => {
  let updateCalled = false;
  const svc = new WaitlistService(mockPrisma({
    findFirst: async () => null,
    update: async () => { updateCalled = true; return {}; }
  }));
  await svc.submitAnswers({ answerToken: "unknown-token", bandType: "cover" });
  assert.equal(updateCalled, false);
});

test("listSignups returns totals and signups array", async () => {
  const svc = new WaitlistService(mockPrisma({
    findMany: async () => [
      { email: "a@a.com", bandType: "cover", biggestPain: "getting_venues_to_reply", source: "reddit", interviewOptIn: true, createdAt: new Date() },
      { email: "b@b.com", bandType: "cover", biggestPain: null, source: null, interviewOptIn: false, createdAt: new Date() }
    ]
  }));
  const result = await svc.listSignups();
  assert.equal(result.totals.total, 2);
  assert.equal(result.totals.byBandType.cover, 2);
  assert.equal(result.totals.interviewOptIns, 1);
  assert.equal(result.signups.length, 2);
});

test("exportCsv returns a valid CSV string with headers", async () => {
  const svc = new WaitlistService(mockPrisma({
    findMany: async () => [
      {
        email: "a@a.com", bandName: "Test Band", bandType: "cover", biggestPain: null,
        booksShows: "yes", paysForTools: "no", interviewOptIn: false, source: null,
        utmSource: null, utmMedium: null, utmCampaign: null, status: "waiting",
        createdAt: new Date("2026-12-19T00:00:00Z")
      }
    ]
  }));
  const csv = await svc.exportCsv();
  assert.ok(csv.startsWith("email,bandName,bandType,"));
  assert.ok(csv.includes("a@a.com"));
  assert.ok(csv.includes("Test Band"));
});

import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import module from "../dist/operations/fans.service.js";

const { FansService, fanCreate, fanImport, fanList, fanPatch } = module;
const actor = { id: "test-operator", email: "operator@example.com" };
const input = { email: "  FAN@Example.com  ", name: "Example Fan", consent: true };
const status = (expected) => (error) => error.getStatus() === expected;
const stub = (models, log = async () => {}) => {
  const client = { ...models, $transaction: async (apply) => apply(client) };
  return new FansService({ client }, { log });
};

test("capture requires affirmative consent and a normalized, valid email", async () => {
  for (const consent of [false, undefined, "true"]) assert.equal(fanCreate.safeParse({ ...input, consent }).success, false);
  assert.equal(fanCreate.safeParse({ ...input, email: "invalid" }).success, false);
  assert.equal(fanCreate.safeParse({ ...input, notes: "x".repeat(301) }).success, false);
  assert.equal(fanList.parse({}).limit, 100);
  assert.equal(fanList.safeParse({ limit: "201" }).success, false);
  const service = stub({ fan: { create: async ({ data }) => ({ ...data, id: "test-fan" }) } }, async (event) => {
    assert.deepEqual(event, { artistId: "test-band", aggregateType: "Fan", aggregateId: "test-fan", action: "fan.created", actorOperatorId: actor.id, metadata: {} });
  });
  const fan = await service.create("test-band", fanCreate.parse(input), actor);
  assert.equal(fan.email, "fan@example.com");
  assert.equal(fan.source, "other");
  assert.ok(fan.consentAt instanceof Date);
  const duplicate = stub({ fan: { create: async () => { throw { code: "P2002" }; } } });
  await assert.rejects(() => duplicate.create("test-band", fanCreate.parse(input), actor), status(409));
});

test("bulk import caps rows and reports invalid rows without recording personal data", async () => {
  const request = { rows: [input, { email: "not-email" }, input, { ...input, city: "x".repeat(81) }], source: "import", consent: true };
  assert.equal(fanImport.safeParse({ ...request, consent: undefined }).success, false);
  assert.equal(fanImport.safeParse({ ...request, rows: Array(501).fill(input) }).success, false);
  const service = stub({ fan: { createMany: async ({ data, skipDuplicates }) => {
    assert.ok(skipDuplicates);
    assert.deepEqual(data.map(({ email, artistId }) => [email, artistId]), Array(2).fill(["fan@example.com", "test-band"]));
    return { count: 1 };
  } } }, async ({ metadata }) => assert.deepEqual(metadata, { created: 1, skippedDuplicates: 1, invalidCount: 2 }));
  assert.deepEqual(await service.import("test-band", fanImport.parse(request), actor), {
    created: 1, skippedDuplicates: 1,
    invalid: [{ row: 2, reason: "Enter a valid email address" }, { row: 4, reason: "City must be text up to 80 characters" }]
  });
});

test("unsubscribe and resubscribe write a timestamp and clear it", async () => {
  const service = stub({ fan: { updateManyAndReturn: async ({ where, data }) => {
    assert.deepEqual(where, { artistId: "test-band", id: "test-fan" });
    return [data];
  } } });
  const patch = (unsubscribed) => service.patch("test-band", "test-fan", fanPatch.parse({ unsubscribed }), actor);
  assert.ok((await patch(true)).unsubscribedAt instanceof Date);
  assert.equal((await patch(false)).unsubscribedAt, null);
});

test("CSV protects formulas and escapes commas, quotes and line breaks", async () => {
  const service = stub({ fan: { findMany: async () => [{
    email: "fan@example.com", name: '=HYPERLINK("example.com")', city: "Example, City",
    source: "show", event: { title: "Example\r\nHall" }, consentAt: new Date("2026-12-02"), unsubscribedAt: null
  }] } });
  assert.equal(await service.exportCsv("test-band", { status: "subscribed" }, actor),
    'email,name,city,source,show,consent_at,status\r\n"fan@example.com","\'=HYPERLINK(""example.com"")","Example, City","show","Example\r\nHall","2026-12-02T00:00:00.000Z","subscribed"\r\n');
});

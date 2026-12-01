import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { MembershipService } = require("../dist/auth/membership.service.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
const { DealsController, DocumentTemplatesController } = require("../dist/operations/operations.controller.js");
const { OperationsService } = require("../dist/operations/operations.service.js");

const testBand = "test-band";
const secondBand = "second-test-band";
const outsideBand = "outside-test-band";
const operator = { id: "test-operator", email: "operator@example.com" };
const request = { storyboardSession: { currentArtistId: testBand } };
const pitch = { kind: "pitch_first", name: "Test Band first pitch", bodyTemplate: "Hello {{contactName}}, from {{artistName}}." };

function fixture(client = {}, audit) {
  const prisma = {
    client: {
      ...client,
      artistMembership: {
        findUnique: async ({ where: { operatorId_artistId } }) => {
          assert.equal(operatorId_artistId.operatorId, operator.id);
          if (operatorId_artistId.artistId === testBand) return { role: "owner" };
          if (operatorId_artistId.artistId === secondBand) return { role: "member" };
          return null;
        }
      }
    }
  };
  const operations = new OperationsService(prisma, audit);
  const membership = new MembershipService(prisma);
  const roles = new RolePolicyService(prisma);
  return {
    templates: new DocumentTemplatesController(operations, membership, roles),
    deals: new DealsController(operations, membership, roles)
  };
}

test("template routes deny an inaccessible artist header before reading or writing templates", async () => {
  const { templates } = fixture();
  await assert.rejects(() => templates.list(operator, request, outsideBand), { status: 403 });
  await assert.rejects(() => templates.latestPitch(operator, request, outsideBand), { status: 403 });
  await assert.rejects(() => templates.create(pitch, operator, request, outsideBand), { status: 403 });
});

test("an owner cannot activate another band's template by ID", async () => {
  const id = "second-test-pitch";
  const { templates } = fixture({
    documentTemplate: {
      findUnique: async (query) => {
        assert.deepEqual(query, { where: { id, artistId: testBand } });
        return null;
      }
    }
  });
  await assert.rejects(() => templates.activate(id, operator, request), { status: 404 });
});

test("an owner cannot activate a first-pitch version in their own band", async () => {
  const id = "test-pitch-v1";
  const { templates } = fixture({
    documentTemplate: {
      findUnique: async ({ where }) => {
        assert.deepEqual(where, { id, artistId: testBand });
        return { ...pitch, id, artistId: testBand, version: 1, active: false };
      }
    }
  });
  await assert.rejects(() => templates.activate(id, operator, request), {
    status: 400,
    message: "First-pitch templates use the latest version automatically."
  });
});

test("an owner can still activate an agreement template in their own band", async () => {
  const id = "test-agreement";
  const where = { id, artistId: testBand };
  const template = { ...where, kind: "agreement", version: 2, active: false };
  const activeTemplate = { ...template, active: true };
  const writes = [];
  const { templates } = fixture({
    $transaction: (queries) => Promise.all(queries),
    documentTemplate: {
      findUnique: async (query) => {
        assert.deepEqual(query, { where });
        return template;
      },
      updateMany: async (query) => writes.push(query),
      update: async (query) => writes.push(query),
      findUniqueOrThrow: async (query) => {
        assert.deepEqual(query, { where });
        return activeTemplate;
      }
    }
  }, { log: async ({ artistId, action }) => writes.push({ artistId, action }) });
  assert.deepEqual(await templates.activate(id, operator, request), activeTemplate);
  assert.deepEqual(writes, [
    { where: { artistId: testBand, kind: "agreement" }, data: { active: false } },
    { where, data: { active: true } },
    { artistId: testBand, action: "document_template.activated" }
  ]);
});

test("a member cannot create a pitch in the selected band even when they own the session band", async () => {
  const { templates } = fixture();
  await assert.rejects(() => templates.create(pitch, operator, request, secondBand), { status: 403, message: "Owner only" });
});

test("an owner cannot create a first-pitch template with an unknown variable", async () => {
  const { templates } = fixture();
  await assert.rejects(
    () => templates.create({ ...pitch, bodyTemplate: "Hello {{buyerName}}." }, operator, request),
    (error) => {
      assert.equal(error.status, 400);
      assert.deepEqual(error.getResponse().fieldErrors, {
        bodyTemplate: ["Unknown template variable: buyerName"]
      });
      return true;
    }
  );
});

test("an owner can save a valid new first-pitch version in the session band", async () => {
  const template = { ...pitch, id: "test-pitch-v2", artistId: testBand, version: 2 };
  const events = [];
  const { templates } = fixture({
    documentTemplate: {
      aggregate: async (query) => {
        assert.deepEqual(query, { where: { artistId: testBand, kind: "pitch_first" }, _max: { version: true } });
        return { _max: { version: 1 } };
      },
      create: async ({ data }) => {
        assert.deepEqual(data, { artistId: testBand, ...pitch, version: 2 });
        return template;
      }
    }
  }, { log: async (event) => events.push(event) });
  assert.deepEqual(await templates.create(pitch, operator, request), template);
  assert.deepEqual(events, [{
    artistId: testBand,
    aggregateType: "DocumentTemplate",
    aggregateId: template.id,
    action: "document_template.created",
    actorLabel: operator.email,
    actorOperatorId: operator.id,
    metadata: { kind: "pitch_first", version: 2 }
  }]);
});

test("legacy templates exclude pitches and the pitch lookup reads only the newest version for the selected band", async () => {
  const agreement = { id: "second-test-agreement", artistId: secondBand, kind: "agreement", version: 1 };
  const newestPitch = { ...pitch, id: "second-test-pitch-v2", artistId: secondBand, version: 2, active: false };
  const pitchReads = [];
  const { templates } = fixture({
    documentTemplate: {
      findMany: async (query) => {
        assert.deepEqual(query, {
          where: { artistId: secondBand, kind: { not: "pitch_first" } },
          orderBy: [{ kind: "asc" }, { version: "desc" }]
        });
        return [agreement];
      },
      findFirst: async (query) => {
        pitchReads.push(query);
        return query.where.artistId === secondBand ? newestPitch : null;
      }
    }
  });
  assert.deepEqual(await templates.list(operator, request, secondBand), [agreement]);
  assert.deepEqual(await templates.latestPitch(operator, request, secondBand), newestPitch);
  assert.equal(await templates.latestPitch(operator, request), null);
  assert.deepEqual(pitchReads, [secondBand, testBand].map((artistId) => ({
    where: { artistId, kind: "pitch_first" }, orderBy: { version: "desc" }
  })));
});

test("agreement generation rejects explicit active pitch and foreign agreement templates", async () => {
  const dealId = "test-deal";
  const rows = [
    { ...pitch, id: "test-active-pitch", artistId: testBand, active: true, bodyTemplate: "Test Band is available for your next show." },
    { id: "second-test-agreement", artistId: secondBand, kind: "agreement", active: true }
  ];
  const { deals } = fixture({
    dealOffer: {
      findFirst: async ({ where }) => {
        assert.deepEqual(where, { id: dealId, artistId: testBand });
        return { id: dealId };
      },
      findUniqueOrThrow: async ({ where }) => {
        assert.deepEqual(where, { id: dealId, artistId: testBand });
        return { id: dealId, artist: { name: "Test Band" }, title: "Example Hall show" };
      }
    },
    documentTemplate: {
      findFirst: async ({ where }) => {
        assert.equal(where.artistId, testBand);
        return rows.find((row) =>
          row.id === where.id && row.artistId === where.artistId && row.active === where.active && row.kind !== where.kind?.not
        ) ?? null;
      }
    }
  });
  for (const template of rows) {
    await assert.rejects(() => deals.generate(dealId, { templateId: template.id }, operator, request), {
      status: 400,
      message: "An owner-reviewed active agreement template is required"
    });
  }
});

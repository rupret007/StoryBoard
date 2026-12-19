import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { MembershipService } = require("../dist/auth/membership.service.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
const { DealsController, DocumentTemplatesController } = require("../dist/operations/operations.controller.js");
const { OperationsService } = require("../dist/operations/operations.service.js");
const { renderBookingTemplate, splitPitchTemplate } = require("@storyboard/shared");

const testBand = "test-band";
const secondBand = "second-test-band";
const viewBand = "view-test-band";
const outsideBand = "outside-test-band";
const operator = { id: "test-operator", email: "operator@example.com" };
const request = { storyboardSession: { currentArtistId: testBand } };
const pitch = { kind: "pitch_first", name: "Test Band first pitch", bodyTemplate: "Hello {{contactName}}, from {{artistName}}." };
const followUp = { kind: "pitch_followup", name: "Test Band follow-up", bodyTemplate: "Subject: Following up with {{prospectName}}\r\n\r\nHello {{contactName}}, from {{artistName}}." };
const previewValues = {
  artistName: "Test Band", prospectName: "Example Hall", contactName: "Example Booker",
  market: "Example City", bookingPitch: "We play original songs.", pressKitUrl: "https://example.com/press-kit"
};

function fixture(client = {}, audit) {
  const prisma = {
    client: {
      ...client,
      artistMembership: {
        findUnique: async ({ where: { operatorId_artistId } }) => {
          assert.equal(operatorId_artistId.operatorId, operator.id);
          if (operatorId_artistId.artistId === testBand) return { role: "owner" };
          if (operatorId_artistId.artistId === secondBand) return { role: "member" };
          if (operatorId_artistId.artistId === viewBand) return { role: "viewer" };
          return null;
        }
      }
    }
  };
  const operations = new OperationsService(prisma, audit);
  const membership = new MembershipService(prisma);
  const roles = new RolePolicyService(prisma);
  return {
    operations,
    templates: new DocumentTemplatesController(operations, membership, roles),
    deals: new DealsController(operations, membership, roles)
  };
}

test("template routes deny an inaccessible artist header before reading or writing templates", async () => {
  const { templates } = fixture();
  await assert.rejects(() => templates.list(operator, request, outsideBand), { status: 403 });
  await assert.rejects(() => templates.list(operator, request, outsideBand, "pitch_followup"), { status: 403 });
  await assert.rejects(() => templates.latestPitch(operator, request, outsideBand), { status: 403 });
  await assert.rejects(() => templates.create(pitch, operator, request, outsideBand), { status: 403 });
  await assert.rejects(() => templates.addStarterPitches(operator, request, outsideBand), { status: 403 });
});

test("a viewer cannot list or write pitch templates in the selected band", async () => {
  const { templates } = fixture();
  for (const kind of ["pitch_first", "pitch_followup"]) {
    await assert.rejects(() => templates.list(operator, request, viewBand, kind), { status: 403 });
    await assert.rejects(() => templates.create({ ...pitch, kind }, operator, request, viewBand), { status: 403 });
  }
  await assert.rejects(() => templates.latestPitch(operator, request, viewBand), { status: 403 });
  await assert.rejects(() => templates.addStarterPitches(operator, request, viewBand), { status: 403 });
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

test("an owner cannot activate either pitch kind in their own band", async () => {
  const id = "test-pitch-v1";
  for (const input of [pitch, followUp]) {
    const { templates } = fixture({
      documentTemplate: {
        findUnique: async ({ where }) => {
          assert.deepEqual(where, { id, artistId: testBand });
          return { ...input, id, artistId: testBand, version: 1, active: false };
        }
      }
    });
    await assert.rejects(() => templates.activate(id, operator, request), {
      status: 400,
      message: "Pitch templates use the latest version automatically."
    });
  }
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

test("the service validates a follow-up subject and body before writing", async () => {
  const { operations } = fixture();
  await assert.rejects(() => operations.createTemplate(testBand, {
    ...followUp, bodyTemplate: "Subject: {{venue}}\n\nHi {{booker}}."
  }, operator.email, operator.id), (error) => {
    assert.equal(error.status, 400);
    assert.deepEqual(error.getResponse().fieldErrors.bodyTemplate, [
      "Unknown template variable: venue", "Unknown template variable: booker"
    ]);
    return true;
  });
});

test("pitch rendering splits stored headers, supports legacy bodies, and flags unknown variables", () => {
  const { subjectTemplate, bodyTemplate } = splitPitchTemplate(followUp.kind, followUp.bodyTemplate);
  assert.equal(renderBookingTemplate(subjectTemplate, previewValues), "Following up with Example Hall");
  assert.equal(renderBookingTemplate(bodyTemplate, previewValues), "Hello Example Booker, from Test Band.");
  assert.deepEqual(splitPitchTemplate(pitch.kind, pitch.bodyTemplate), {
    subjectTemplate: "Booking inquiry from {{artistName}}",
    bodyTemplate: pitch.bodyTemplate
  });
  assert.throws(() => renderBookingTemplate("Hi {{booker}}.", previewValues), { message: "Unknown template variable: booker" });
});

for (const input of [pitch, followUp]) test(`an owner saves a scoped, audited new ${input.kind} version atomically`, async () => {
  const template = { ...input, id: "test-pitch-v2", artistId: testBand, version: 2 };
  const events = [];
  const tx = {
    documentTemplate: {
      aggregate: async (query) => {
        assert.deepEqual(query, { where: { artistId: testBand, kind: input.kind }, _max: { version: true } });
        return { _max: { version: 1 } };
      },
      create: async ({ data }) => {
        assert.deepEqual(data, { artistId: testBand, ...input, version: 2 });
        return template;
      }
    }
  };
  const { templates } = fixture({
    $transaction: async (write, options) => {
      assert.deepEqual(options, { isolationLevel: "Serializable" });
      return write(tx);
    }
  }, { log: async (event, client) => {
    assert.equal(client, tx);
    events.push(event);
  } });
  assert.deepEqual(await templates.create(input, operator, request), template);
  assert.deepEqual(events, [{
    artistId: testBand,
    aggregateType: "DocumentTemplate",
    aggregateId: template.id,
    action: "document_template.created",
    actorLabel: operator.email,
    actorOperatorId: operator.id,
    metadata: { kind: input.kind, version: 2 }
  }]);
});

test("legacy templates exclude pitches and the pitch lookup reads only the newest version for the selected band", async () => {
  const agreement = { id: "second-test-agreement", artistId: secondBand, kind: "agreement", version: 1 };
  const newestPitch = { ...pitch, id: "second-test-pitch-v2", artistId: secondBand, version: 2, active: false };
  const newestFollowUp = { ...followUp, id: "second-test-followup-v1", artistId: secondBand, version: 1, active: false };
  const pitchReads = [];
  const { templates } = fixture({
    documentTemplate: {
      findMany: async (query) => {
        assert.equal(query.where.artistId, secondBand);
        assert.deepEqual(query.orderBy, [{ kind: "asc" }, { version: "desc" }]);
        if (query.where.kind === "pitch_first") return [newestPitch];
        if (query.where.kind === "pitch_followup") return [newestFollowUp];
        assert.deepEqual(query.where.kind, { notIn: ["pitch_first", "pitch_followup"] });
        return [agreement];
      },
      findFirst: async (query) => {
        pitchReads.push(query);
        return query.where.artistId === secondBand ? newestPitch : null;
      }
    }
  });
  assert.deepEqual(await templates.list(operator, request, secondBand), [agreement]);
  assert.deepEqual(await templates.list(operator, request, secondBand, "pitch_first"), [newestPitch]);
  assert.deepEqual(await templates.list(operator, request, secondBand, "pitch_followup"), [newestFollowUp]);
  await assert.rejects(() => templates.list(operator, request, secondBand, "invalid-kind"), { status: 400 });
  assert.deepEqual(await templates.latestPitch(operator, request, secondBand), newestPitch);
  assert.equal(await templates.latestPitch(operator, request), null);
  assert.deepEqual(pitchReads, [secondBand, testBand].map((artistId) => ({
    where: { artistId, kind: "pitch_first" }, orderBy: { version: "desc" }
  })));
});

test("starter creation is a single audited, artist-scoped write even with concurrent or repeated requests", async () => {
  let rows = [{ ...pitch, id: "test-existing", artistId: testBand, version: 1 }];
  const auditEvents = [];
  const { templates } = fixture({
    $transaction: async (write, options) => {
      assert.deepEqual(options, { isolationLevel: "Serializable" });
      const snapshot = rows;
      const pending = [];
      const pendingAudits = [];
      const result = await write({
        pendingAudits,
        documentTemplate: {
          count: async ({ where }) => snapshot.filter((row) => row.artistId === where.artistId && where.kind.in.includes(row.kind)).length,
          aggregate: async ({ where }) => ({ _max: { version: snapshot.find((row) => row.artistId === where.artistId && row.kind === where.kind)?.version ?? null } }),
          create: async ({ data }) => {
            const row = { ...data, id: `test-starter-${data.kind}` };
            pending.push(row);
            return row;
          }
        }
      });
      if (pending.length && snapshot !== rows) throw Object.assign(new Error("Concurrent write"), { code: "P2034" });
      if (pending.length) rows = [...rows, ...pending];
      auditEvents.push(...pendingAudits);
      return result;
    }
  }, { log: async (event, tx) => tx.pendingAudits.push(event) });

  const attempts = await Promise.all([1, 2].map(() => templates.addStarterPitches(operator, request, secondBand)));
  assert.deepEqual(attempts.map((created) => created.length).sort(), [0, 2]);
  assert.deepEqual(await templates.addStarterPitches(operator, request, secondBand), []);
  assert.deepEqual(await templates.addStarterPitches(operator, request), []);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.slice(1).map(({ artistId, kind, version }) => [artistId, kind, version]), [
    [secondBand, "pitch_first", 1], [secondBand, "pitch_followup", 1]
  ]);
  assert.deepEqual(auditEvents.map(({ artistId, aggregateId, action }) => [artistId, aggregateId, action]),
    rows.slice(1).map(({ id }) => [secondBand, id, "document_template.created"]));
  for (const row of rows.slice(1)) {
    const parsed = splitPitchTemplate(row.kind, row.bodyTemplate);
    assert.match(renderBookingTemplate(parsed.subjectTemplate, previewValues), /Test Band/);
    assert.match(renderBookingTemplate(parsed.bodyTemplate, previewValues), /Example Booker/);
  }
});

test("agreement generation rejects explicit active pitch and foreign agreement templates", async () => {
  const dealId = "test-deal";
  const rows = [
    { ...pitch, id: "test-active-pitch", artistId: testBand, active: true, bodyTemplate: "Test Band is available for your next show." },
    { ...followUp, id: "test-active-followup", artistId: testBand, active: true },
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
          row.id === where.id && row.artistId === where.artistId && row.active === where.active && !where.kind?.notIn.includes(row.kind)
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

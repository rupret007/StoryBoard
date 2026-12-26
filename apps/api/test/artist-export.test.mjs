import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ArtistExportService } from "../dist/artists/artist-export.service.js";
import exportTablesMod from "../dist/artists/artist-export-tables.js";

const { ARTIST_EXPORT_TABLES, ARTIST_EXPORT_CHILD_TABLES, artistExportDelegate } = exportTablesMod;
import { ArtistsController } from "../dist/artists/artists.controller.js";
import { ArtistsService } from "../dist/artists/artists.service.js";
import { MembershipService } from "../dist/auth/membership.service.js";
import { RolePolicyService } from "../dist/auth/role-policy.service.js";

const artistId = "test-band";
const otherBand = "example-band";
const operator = { id: "test-operator", email: "owner@example.com", name: null };

function schemaArtistModels() {
  const source = readFileSync(new URL("../../../prisma/schema.prisma", import.meta.url), "utf8");
  return [...source.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)]
    .filter(([, , body]) => /^\s+artistId\s+/m.test(body))
    .map(([, name]) => name)
    .sort();
}

function zipText(buffer) {
  return Buffer.from(buffer).toString("utf8");
}

function fixture({ role = "owner" } = {}) {
  const rows = Object.fromEntries([...ARTIST_EXPORT_TABLES, ...ARTIST_EXPORT_CHILD_TABLES.map((child) => child.model)].map((model) => [model, []]));
  rows.BandLlmCredential = [{ artistId, suffix: "Q7XZ", encryptedPayload: "sealed-provider-key" }];
  rows.BookingReply = [{ artistId, answerRecord: { binding: "private-report-binding", reports: [{ draft: "private-draft-reference" }] } }];
  rows.Venue = [
    { id: "venue-a", artistId, name: "Band A Hall", encryptedSecrets: undefined },
    { id: "venue-b", artistId: otherBand, name: "Band B Hall" }
  ];
  rows.Contact = [
    { id: "contact-a", artistId, fullName: "Band A Contact" },
    { id: "contact-b", artistId: otherBand, fullName: "Band B Contact" }
  ];
  rows.Song = [
    { id: "song-a", artistId, title: "Band A Song" },
    { id: "song-b", artistId: otherBand, title: "Band B Song" }
  ];
  rows.CalendarFeedToken = [
    { id: "feed-a", artistId, tokenHash: "secret-a" },
    { id: "feed-b", artistId: otherBand, tokenHash: "secret-b" }
  ];
  const audits = [];
  const client = {
    artist: {
      findUnique: async ({ where }) => where.id === artistId
        ? { id: artistId, name: "Test Band", slug: "test-band" }
        : where.id === otherBand
          ? { id: otherBand, name: "Example Band", slug: "example-band" }
          : null
    },
    artistMembership: {
      findUnique: async ({ where: { operatorId_artistId: where } }) =>
        where.operatorId === operator.id && where.artistId === artistId ? { role } : null
    }
  };
  for (const model of Object.keys(rows)) {
    const key = artistExportDelegate(model);
    client[key] = {
      ...(client[key] ?? {}),
      findMany: async () => rows[model]
    };
  }
  const prisma = { client };
  const service = new ArtistExportService(prisma, { log: async (entry) => { audits.push(entry); } });
  const controller = new ArtistsController(
    new ArtistsService(prisma),
    new MembershipService(prisma),
    new RolePolicyService(prisma),
    service,
    {}
  );
  return { service, controller, audits, rows };
}

test("export tables include every artist-scoped model except BandLlmCredential", () => {
  assert.deepEqual([...ARTIST_EXPORT_TABLES].sort(), schemaArtistModels().filter(name => name !== "BandLlmCredential"));
});

test("owner export contains only the requesting band across artistId tables", async () => {
  const { service, audits } = fixture();
  const zip = await service.exportZip(artistId, operator);
  const text = zipText(zip);
  assert.doesNotMatch(text, /BandLlmCredential|Q7XZ|sealed-provider-key/);
  assert.match(text, /Band A Hall/);
  assert.match(text, /Band A Contact/);
  assert.match(text, /Band A Song/);
  assert.doesNotMatch(text, /Band B Hall|Band B Contact|Band B Song|example-band|secret-b/);
  assert.match(text, /\[redacted\]/);
  assert.doesNotMatch(text, /secret-a/);
  assert.doesNotMatch(text, /private-report-binding|private-draft-reference/);
  assert.equal(audits[0].action, "artist.exported");
  assert.equal(audits[0].artistId, artistId);
  for (const model of ARTIST_EXPORT_TABLES) {
    assert.equal(audits[0].metadata.counts[model] ?? 0, ["Venue", "Contact", "Song", "CalendarFeedToken", "BookingReply"].includes(model) ? 1 : 0);
  }
});

test("export and deletion routes are owner-only and reject a foreign band", async () => {
  const owner = fixture();
  const member = fixture({ role: "member" });
  const reply = { headers() {}, type() {} };
  const req = { storyboardSession: { currentArtistId: artistId } };
  await owner.controller.exportZip(undefined, operator, req, reply, artistId);
  await assert.rejects(member.controller.exportZip(undefined, operator, req, reply, artistId), { status: 403 });
  await assert.rejects(owner.controller.exportZip(undefined, operator, req, reply, otherBand), { status: 403 });
  await assert.rejects(member.controller.deletionStatus(operator, req, artistId), { status: 403 });
  await assert.rejects(owner.controller.deletionStatus(operator, req, otherBand), { status: 403 });
  await assert.rejects(owner.controller.requestDeletion(operator, req, otherBand), { status: 403 });
  await assert.rejects(owner.controller.cancelDeletion(operator, req, otherBand), { status: 403 });
});

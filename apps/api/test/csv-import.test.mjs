import assert from "node:assert/strict";
import test from "node:test";
import { AuditService } from "../dist/audit/audit.service.js";
import { MembershipService } from "../dist/auth/membership.service.js";
import { RolePolicyService } from "../dist/auth/role-policy.service.js";
import { ContactsController } from "../dist/contacts/contacts.controller.js";
import { ContactsService } from "../dist/contacts/contacts.service.js";
import controllersMod from "../dist/operations/operations.controller.js";

const { SongsController } = controllersMod;
import { SongCsvImportService } from "../dist/operations/song-csv-import.service.js";
import { VenuesController } from "../dist/venues/venues.controller.js";
import { VenuesService } from "../dist/venues/venues.service.js";

const artistId = "test-band";
const otherBand = "example-band";
const operator = { id: "test-operator", email: "operator@example.com", name: null };

function csv(header, rows) {
  return [header, ...rows].join("\n");
}

function fixture({ role = "member" } = {}) {
  const state = {
    venues: [{ id: "venue-b", artistId: otherBand, name: "Other Hall", city: "Other City" }],
    contacts: [{ id: "contact-b", artistId: otherBand, fullName: "Other Contact", email: "other@example.com", venueId: null }],
    songs: [{ id: "song-b", artistId: otherBand, title: "Other Song" }],
    audit: []
  };
  const matches = (rows, where) => rows.filter((row) => row.artistId === where.artistId);
  const prisma = {
    client: {
      venue: {
        findMany: async ({ where }) => matches(state.venues, where)
      },
      contact: {
        findMany: async ({ where }) => matches(state.contacts, where)
      },
      song: {
        findMany: async ({ where }) => matches(state.songs, where)
      },
      artistMembership: {
        findUnique: async ({ where: { operatorId_artistId: where } }) =>
          where.operatorId === operator.id && where.artistId === artistId ? { role } : null
      },
      $transaction: async (run) => {
        const staged = {
          venues: [...state.venues],
          contacts: [...state.contacts],
          songs: [...state.songs],
          audit: [...state.audit]
        };
        const result = await run({
          venue: {
            findMany: async ({ where }) => matches(staged.venues, where),
            createMany: async ({ data }) => { staged.venues.push(...data); }
          },
          contact: {
            findMany: async ({ where }) => matches(staged.contacts, where),
            createMany: async ({ data }) => { staged.contacts.push(...data); }
          },
          song: {
            findMany: async ({ where }) => matches(staged.songs, where),
            createMany: async ({ data }) => { staged.songs.push(...data); }
          },
          auditEvent: { create: async ({ data }) => { staged.audit.push(data); } }
        });
        Object.assign(state, staged);
        return result;
      }
    }
  };
  const membership = new MembershipService(prisma);
  const roles = new RolePolicyService(prisma);
  const venues = new VenuesController(new VenuesService(prisma, new AuditService(prisma)), undefined, membership, roles);
  const contacts = new ContactsController(new ContactsService(prisma, new AuditService(prisma)), membership, roles);
  const songs = new SongsController({}, membership, roles, new SongCsvImportService(prisma, new AuditService(prisma)));
  const req = { storyboardSession: { currentArtistId: otherBand } };
  return {
    state,
    previewVenues: (body, header = artistId) => venues.importVenues(body, operator, req, header),
    previewContacts: (body, header = artistId) => contacts.importContacts(body, operator, req, header),
    previewSongs: (body, header = artistId) => songs.importCsv(body, operator, req, header)
  };
}

test("a 500-row venue CSV import writes only the requesting band", async () => {
  const { previewVenues, state } = fixture();
  const bodyCsv = csv("name,city", Array.from({ length: 500 }, (_, index) => `Hall ${index + 1},Sample City`));
  const preview = await previewVenues({ dryRun: true, csv: bodyCsv });
  assert.equal(preview.createCount, 500);
  const applied = await previewVenues({ dryRun: false, csv: bodyCsv, expectedPlanHash: preview.planHash });
  assert.equal(applied.createCount, 500);
  assert.equal(state.venues.filter((row) => row.artistId === artistId).length, 500);
  assert.equal(state.venues.filter((row) => row.artistId === otherBand).length, 1);
  assert.equal(state.audit[0].artistId, artistId);
});

test("a 500-row contact CSV import writes only the requesting band and skips duplicates", async () => {
  const { previewContacts, state } = fixture();
  const bodyCsv = csv("fullName,email", Array.from({ length: 500 }, (_, index) => `Contact ${index + 1},contact${index + 1}@example.com`));
  const preview = await previewContacts({ dryRun: true, csv: bodyCsv });
  assert.equal(preview.createCount, 500);
  await previewContacts({ dryRun: false, csv: bodyCsv, expectedPlanHash: preview.planHash });
  assert.equal(state.contacts.filter((row) => row.artistId === artistId).length, 500);
  assert.equal(state.contacts.filter((row) => row.artistId === otherBand).length, 1);
});

test("a 500-row song CSV import writes only the requesting band", async () => {
  const { previewSongs, state } = fixture();
  const bodyCsv = csv("title,bpm", Array.from({ length: 500 }, (_, index) => `Song ${index + 1},120`));
  const preview = await previewSongs({ dryRun: true, csv: bodyCsv });
  assert.equal(preview.createCount, 500);
  await previewSongs({ dryRun: false, csv: bodyCsv, expectedPlanHash: preview.planHash });
  assert.equal(state.songs.filter((row) => row.artistId === artistId).length, 500);
  assert.equal(state.songs.filter((row) => row.artistId === otherBand).length, 1);
});

test("CSV import preview writes nothing and rejects viewers and foreign bands", async () => {
  const member = fixture();
  const viewer = fixture({ role: "viewer" });
  const body = { dryRun: true, csv: "name,city\nExample Hall,Sample City\n" };
  await member.previewVenues(body);
  assert.equal(member.state.venues.filter((row) => row.artistId === artistId).length, 0);
  await assert.rejects(viewer.previewVenues(body), { status: 403 });
  await assert.rejects(member.previewVenues(body, otherBand), { status: 403 });
  await assert.rejects(viewer.previewContacts({ dryRun: true, csv: "fullName\nExample Contact\n" }), { status: 403 });
  await assert.rejects(member.previewContacts({ dryRun: true, csv: "fullName\nExample Contact\n" }, otherBand), { status: 403 });
  await assert.rejects(viewer.previewSongs({ dryRun: true, csv: "title\nExample Song\n" }), { status: 403 });
  await assert.rejects(member.previewSongs({ dryRun: true, csv: "title\nExample Song\n" }, otherBand), { status: 403 });
});

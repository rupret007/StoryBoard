import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";

const require = createRequire(import.meta.url);
const built = existsSync(new URL("../dist/artists/artist-export.service.js", import.meta.url));
const tables = built ? require("../dist/artists/artist-export-tables.js") : require("../src/artists/artist-export-tables.ts");
const csv = built ? require("../dist/common/csv.js") : require("../src/common/csv.ts");
const { ARTIST_EXPORT_TABLES, artistExportDelegate } = tables;
const CHILD_MODELS = ["SetlistItem", "EventParticipant", "EventScheduleItem"];
const ArtistExportService = built ? require("../dist/artists/artist-export.service.js").ArtistExportService : loadSourceService();

// In a fresh checkout there is no Nest build or generated Prisma client.
// Supply the real table, CSV and ZIP helpers without loading the Nest container.
function loadSourceService() {
  const file = new URL("../src/artists/artist-export.service.ts", import.meta.url);
  const source = readFileSync(file, "utf8")
    .replace(/^import [^;]+;/gm, "")
    .replace("@Injectable()", "")
    .replace("export class ArtistExportService", "class ArtistExportService");
  const body = stripTypeScriptTypes(source, { mode: "transform" });
  return compileFunction(`${body}\nreturn ArtistExportService;`, [], {
    filename: file.pathname,
    contextExtensions: [{ ...tables, ...csv, ...require("../src/common/zip-store.ts") }]
  })();
}

const artistId = "test-band";
const otherBand = "example-band";
const operator = { id: "test-operator", email: "owner@example.com", name: null };

/** Read the stored (uncompressed) entries out of the export ZIP. */
function zipEntries(buffer) {
  const entries = {};
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString("utf8", offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + extraLength;
    entries[name] = buffer.toString("utf8", start, start + size);
    offset = start + size;
  }
  return entries;
}

function fixture() {
  const rows = Object.fromEntries([...ARTIST_EXPORT_TABLES, ...CHILD_MODELS].map((model) => [model, []]));
  rows.Song = [
    { id: "song-1", artistId, title: "Opening Number" },
    { id: "song-2", artistId, title: "Middle Tune" },
    { id: "song-3", artistId, title: "Closer" },
    { id: "song-other", artistId: otherBand, title: "Other Band Song" }
  ];
  rows.Setlist = [
    { id: "setlist-a", artistId, name: "Friday Set" },
    { id: "setlist-b", artistId: otherBand, name: "Other Band Set" }
  ];
  rows.BandMember = [
    { id: "member-a", artistId, name: "Ada Bass" },
    { id: "member-other", artistId: otherBand, name: "Other Drummer" }
  ];
  rows.BandEvent = [
    { id: "event-a", artistId, title: "Friday Show" },
    { id: "event-b", artistId: otherBand, title: "Other Band Show" }
  ];
  // Deliberately out of order and mixed with the other band: the export must sort and scope.
  rows.SetlistItem = [
    { id: "item-3", setlistId: "setlist-a", songId: "song-3", sortOrder: 3, itemType: "song" },
    { id: "item-other", setlistId: "setlist-b", songId: "song-other", sortOrder: 1, itemType: "song" },
    { id: "item-1", setlistId: "setlist-a", songId: "song-1", sortOrder: 1, itemType: "song" },
    { id: "item-2", setlistId: "setlist-a", songId: "song-2", sortOrder: 2, itemType: "song" }
  ];
  rows.EventParticipant = [
    { id: "part-a", eventId: "event-a", bandMemberId: "member-a", response: "going" },
    { id: "part-other", eventId: "event-b", bandMemberId: "member-other", response: "going" }
  ];
  rows.EventScheduleItem = [
    { id: "sched-2", eventId: "event-a", title: "Stage time", startsAt: new Date("2026-07-03T21:00:00Z"), sortOrder: 2 },
    { id: "sched-other", eventId: "event-b", title: "Other load-in", startsAt: new Date("2026-07-04T18:00:00Z"), sortOrder: 1 },
    { id: "sched-1", eventId: "event-a", title: "Load-in", startsAt: new Date("2026-07-03T18:00:00Z"), sortOrder: 1 }
  ];
  const client = {
    artist: {
      findUnique: async ({ where }) => where.id === artistId ? { id: artistId, name: "Test Band" } : null
    }
  };
  for (const model of Object.keys(rows)) {
    client[artistExportDelegate(model)] = { findMany: async () => rows[model] };
  }
  const audits = [];
  const service = new ArtistExportService({ client }, { log: async (entry) => { audits.push(entry); } });
  return { service, audits };
}

test("band export lists setlist songs in order and each show's people and day schedule, with nothing from another band", async () => {
  const { service, audits } = fixture();
  const entries = zipEntries(await service.exportZip(artistId, operator));

  for (const model of CHILD_MODELS) assert.ok(entries[`${model}.csv`], `${model}.csv is missing from the export ZIP`);
  const songs = csv.csvObjects(entries["SetlistItem.csv"]).rows;
  assert.deepEqual(songs.map(({ setlistId, songTitle, sortOrder }) => [setlistId, songTitle, sortOrder]), [
    ["setlist-a", "Opening Number", "1"],
    ["setlist-a", "Middle Tune", "2"],
    ["setlist-a", "Closer", "3"]
  ]);

  const people = csv.csvObjects(entries["EventParticipant.csv"]).rows;
  assert.deepEqual(people.map(({ eventId, bandMemberName }) => [eventId, bandMemberName]), [["event-a", "Ada Bass"]]);

  const schedule = csv.csvObjects(entries["EventScheduleItem.csv"]).rows;
  assert.deepEqual(schedule.map(({ eventId, title, startsAt }) => [eventId, title, startsAt]), [
    ["event-a", "Load-in", "2026-07-03T18:00:00.000Z"],
    ["event-a", "Stage time", "2026-07-03T21:00:00.000Z"]
  ]);

  const everything = Object.values(entries).join("\n");
  assert.doesNotMatch(everything, /Other Band Song|Other Band Set|Other Drummer|Other Band Show|Other load-in|example-band/);
  assert.deepEqual(
    ["SetlistItem", "EventParticipant", "EventScheduleItem"].map((model) => audits[0].metadata.counts[model]),
    [3, 1, 2]
  );
});

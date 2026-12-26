import assert from "node:assert/strict";
import test from "node:test";
import { ArtistExportService } from "../dist/artists/artist-export.service.js";
import exportTablesMod from "../dist/artists/artist-export-tables.js";

const { ARTIST_EXPORT_TABLES, artistExportDelegate } = exportTablesMod;
const CHILD_MODELS = ["SetlistItem", "EventParticipant", "EventScheduleItem"];
import csvMod from "../dist/common/csv.js";
const { parseCsv } = csvMod;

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
  const setlistRows = parseCsv(entries["SetlistItem.csv"]);
  const header = setlistRows[0];
  const titleAt = header.indexOf("songTitle");
  const orderAt = header.indexOf("sortOrder");
  assert.ok(titleAt >= 0 && orderAt >= 0, "SetlistItem.csv needs songTitle and sortOrder columns");
  assert.deepEqual(
    setlistRows.slice(1).map((row) => [row[titleAt], row[orderAt]]),
    [["Opening Number", "1"], ["Middle Tune", "2"], ["Closer", "3"]]
  );

  const participantRows = parseCsv(entries["EventParticipant.csv"]);
  const nameAt = participantRows[0].indexOf("bandMemberName");
  assert.deepEqual(participantRows.slice(1).map((row) => row[nameAt]), ["Ada Bass"]);

  const scheduleRows = parseCsv(entries["EventScheduleItem.csv"]);
  assert.deepEqual(scheduleRows.slice(1).map((row) => row[scheduleRows[0].indexOf("title")]), ["Load-in", "Stage time"]);

  const everything = Object.values(entries).join("\n");
  assert.doesNotMatch(everything, /Other Band Song|Other Band Set|Other Drummer|Other Band Show|Other load-in|example-band/);
  assert.deepEqual(
    ["SetlistItem", "EventParticipant", "EventScheduleItem"].map((model) => audits[0].metadata.counts[model]),
    [3, 1, 2]
  );
});

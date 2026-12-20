import assert from "node:assert/strict";
import test from "node:test";
import {
  countExtract,
  emptyCatalogLike,
  extractBand,
  parseBandDrillArgs,
  restoreBand,
  verifyBandIsolation,
  verifyParity
} from "../band-extract-restore.mjs";

function catalog() {
  return {
    tables: {
      Operator: {
        columns: ["id", "email"],
        primaryKey: ["id"],
        foreignKeys: [],
        rows: [
          { id: "op-a", email: "a@example.test" },
          { id: "op-b", email: "b@example.test" },
          { id: "op-shared", email: "shared@example.test" }
        ]
      },
      Artist: {
        columns: ["id", "name"],
        primaryKey: ["id"],
        foreignKeys: [],
        rows: [
          { id: "band-a", name: "Band A" },
          { id: "band-b", name: "Band B" }
        ]
      },
      ArtistMembership: {
        columns: ["id", "artistId", "operatorId"],
        primaryKey: ["id"],
        foreignKeys: [
          { columns: ["artistId"], referencedTable: "Artist", referencedColumns: ["id"] },
          { columns: ["operatorId"], referencedTable: "Operator", referencedColumns: ["id"] }
        ],
        rows: [
          { id: "m-a", artistId: "band-a", operatorId: "op-a" },
          { id: "m-shared-a", artistId: "band-a", operatorId: "op-shared" },
          { id: "m-b", artistId: "band-b", operatorId: "op-b" },
          { id: "m-shared-b", artistId: "band-b", operatorId: "op-shared" }
        ]
      },
      Setlist: {
        columns: ["id", "artistId", "name"],
        primaryKey: ["id"],
        foreignKeys: [{ columns: ["artistId"], referencedTable: "Artist", referencedColumns: ["id"] }],
        rows: [
          { id: "set-a", artistId: "band-a", name: "A set" },
          { id: "set-b", artistId: "band-b", name: "B set" }
        ]
      },
      SetlistItem: {
        columns: ["id", "setlistId", "sortOrder"],
        primaryKey: ["id"],
        foreignKeys: [{ columns: ["setlistId"], referencedTable: "Setlist", referencedColumns: ["id"] }],
        rows: [
          { id: "item-a", setlistId: "set-a", sortOrder: 1 },
          { id: "item-b", setlistId: "set-b", sortOrder: 1 }
        ]
      },
      BandEvent: {
        columns: ["id", "artistId", "title"],
        primaryKey: ["id"],
        foreignKeys: [{ columns: ["artistId"], referencedTable: "Artist", referencedColumns: ["id"] }],
        rows: [
          { id: "gig-a", artistId: "band-a", title: "A show" },
          { id: "gig-b", artistId: "band-b", title: "B show" }
        ]
      },
      PersonalGoogleConnection: {
        columns: ["artistId", "operatorId", "status"],
        primaryKey: ["artistId", "operatorId"],
        foreignKeys: [
          { columns: ["artistId"], referencedTable: "Artist", referencedColumns: ["id"] },
          { columns: ["operatorId"], referencedTable: "Operator", referencedColumns: ["id"] }
        ],
        rows: [
          { artistId: "band-a", operatorId: "op-a", status: "connected" },
          { artistId: "band-b", operatorId: "op-b", status: "connected" }
        ]
      }
    }
  };
}

test("one band extract restores exact row counts and zero rows from any other band", () => {
  const source = catalog();
  const extracted = extractBand(source, "band-a");
  const sourceCounts = countExtract(extracted);
  assert.equal(sourceCounts.Artist, 1);
  assert.equal(sourceCounts.Setlist, 1);
  assert.equal(sourceCounts.SetlistItem, 1);
  assert.equal(sourceCounts.BandEvent, 1);
  assert.equal(sourceCounts.ArtistMembership, 2);
  assert.equal(sourceCounts.PersonalGoogleConnection, 1);
  assert.equal(extracted.SetlistItem[0].id, "item-a");
  assert.equal(extracted.ArtistMembership.some((row) => row.artistId === "band-b"), false);
  assert.equal(extracted.PersonalGoogleConnection.some((row) => row.artistId === "band-b"), false);
  assert.equal(extracted.Operator.some((row) => row.id === "op-b"), false);

  const scratch = restoreBand(emptyCatalogLike(source), extracted);
  const restoredCounts = countExtract(
    Object.fromEntries(Object.entries(scratch.tables).map(([table, meta]) => [table, meta.rows]))
  );
  assert.deepEqual(verifyParity(sourceCounts, restoredCounts), []);
  assert.deepEqual(verifyBandIsolation(scratch, "band-a"), []);
  assert.equal(scratch.tables.Artist.rows.length, 1);
  assert.equal(scratch.tables.BandEvent.rows.every((row) => row.artistId === "band-a"), true);
  assert.equal(scratch.tables.SetlistItem.rows.some((row) => row.id === "item-b"), false);
});

test("drill arguments refuse a missing artist id and never accept a connection URL", () => {
  assert.throws(() => parseBandDrillArgs([]), /artist-id/);
  assert.throws(() => parseBandDrillArgs(["--artist-id", "band-a", "--database-url", "postgres://x"]), /Invalid option/);
});

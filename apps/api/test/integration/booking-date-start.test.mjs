import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

test("booking date migration only hides audited date placeholders without a later start", async (t) => {
  const db = new pg.Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  t.after(() => db.end());
  // Shadow the live tables with just the pre-migration columns this upgrade uses.
  await db.query(`
    CREATE TEMP TABLE "BandEvent" AS SELECT id, "artistId", "opportunityId", "startsAt", "bookingAgentHoldReplyId" FROM "BandEvent" WITH NO DATA;
    CREATE TEMP TABLE "BookingOpportunity" AS SELECT id, "artistId", "targetDate" FROM "BookingOpportunity" WITH NO DATA;
    CREATE TEMP TABLE "AuditEvent" AS SELECT "artistId", "aggregateType", "aggregateId", action, metadata FROM "AuditEvent" WITH NO DATA;

    INSERT INTO "BookingOpportunity"
      SELECT id, 'band', timestamp '2031-06-21 00:00'
      FROM unnest(ARRAY['copied','explicit','unknown','booked','held','edited-hold']) id;
    INSERT INTO "BandEvent"
      SELECT id, "artistId", id, "targetDate", NULL FROM "BookingOpportunity";
    UPDATE "BandEvent" SET "startsAt" = '2031-06-21 17:00', "bookingAgentHoldReplyId" = 'reply-' || id
      WHERE id IN ('held','edited-hold');
    INSERT INTO "AuditEvent"
      SELECT 'band', 'BandEvent', id, 'event.created_from_opportunity', jsonb_build_object('opportunityId', id)
      FROM "BandEvent" WHERE id IN ('copied','explicit','booked');
    INSERT INTO "AuditEvent"
      SELECT 'band', 'booking_agent', id, 'hold_placed',
        jsonb_build_object('eventId', id, 'replyId', "bookingAgentHoldReplyId", 'date', '2031-06-21')
      FROM "BandEvent" WHERE "bookingAgentHoldReplyId" IS NOT NULL;
    INSERT INTO "AuditEvent" VALUES
      ('band','BandEvent','explicit','event.updated','{"fields":["startsAt"]}'),
      ('band','BandEvent','edited-hold','event.updated','{"fields":["startsAt"]}'),
      ('band','BookingOpportunity','booked','booking.booked','{}');
  `);
  const migration = new URL("../../../../prisma/migrations/20261231114500_booking_date_start/migration.sql", import.meta.url);
  await db.query(readFileSync(migration, "utf8"));
  const { rows } = await db.query('SELECT id FROM "BandEvent" WHERE "startIsBookingDate" ORDER BY id');
  assert.deepEqual(rows.map(({ id }) => id), ["copied", "held"]);
});

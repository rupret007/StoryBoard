-- Down-migration: move nurture bookings back to conversation.
--
-- prisma/migrations/20261214010000_booking_stage_nurture adds the BookingStage
-- value `nurture`. Postgres cannot drop one enum value in place, and this
-- script does not try. It only puts the rows back on the stage they used
-- before that migration.
--
-- Venue.nextContactAt and Venue.nextContactNote may still hold the re-pitch
-- day. This script leaves those columns alone. Clear them in a follow-up
-- only if a person has decided the reminder should go too.
--
-- Run against the target database after a backup. Nothing is sent.

UPDATE "BookingOpportunity"
SET "stage" = 'conversation'
WHERE "stage" = 'nurture';

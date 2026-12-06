-- Store every date the reader found in a reply, so the booking inbox can
-- offer a direct hold on each of them. Nullable; existing rows keep their
-- single `proposedDate` and get no backfill.
ALTER TABLE "BookingReply" ADD COLUMN "proposedDates" JSONB;

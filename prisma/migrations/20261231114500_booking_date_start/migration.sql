ALTER TABLE "BandEvent" ADD COLUMN "startIsBookingDate" BOOLEAN NOT NULL DEFAULT false;

-- Only the direct conversion audit proves a target was copied. A later
-- explicit start (even the very same instant) or booked action takes priority.
UPDATE "BandEvent" AS e
SET "startIsBookingDate" = true
FROM "BookingOpportunity" AS o
WHERE o.id = e."opportunityId" AND o."artistId" = e."artistId"
  AND e."startsAt" = o."targetDate"
  AND o."targetDate"::time IN ('00:00', '12:00')
  AND EXISTS (
    SELECT 1 FROM "AuditEvent" a
    WHERE a."artistId" = e."artistId" AND a."aggregateType" = 'BandEvent'
      AND a."aggregateId" = e.id AND a.action = 'event.created_from_opportunity'
      AND a.metadata->>'opportunityId' = o.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM "AuditEvent" a
    WHERE a."artistId" = e."artistId" AND a."aggregateType" = 'BandEvent'
      AND a."aggregateId" = e.id AND a.action = 'event.updated'
      AND a.metadata->'fields' ? 'startsAt'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "AuditEvent" a
    WHERE a."artistId" = e."artistId" AND a."aggregateType" = 'BookingOpportunity'
      AND a."aggregateId" = o.id AND a.action = 'booking.booked'
  );

-- Per-band venue relationship: tier, our person there, and a history of touches and show outcomes (additive).
CREATE TYPE "VenueRelationshipTier" AS ENUM ('new', 'warm', 'regular', 'cold');
CREATE TYPE "VenueTouchKind" AS ENUM ('note', 'call', 'in_person', 'show_outcome');

ALTER TABLE "Venue" ADD COLUMN "relationshipTier" "VenueRelationshipTier";
ALTER TABLE "Venue" ADD COLUMN "primaryContactId" TEXT;
ALTER TABLE "Venue" ADD CONSTRAINT "Venue_primaryContactId_fkey" FOREIGN KEY ("primaryContactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "VenueTouch" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "venueId" TEXT NOT NULL,
    "kind" "VenueTouchKind" NOT NULL,
    "occurredOn" DATE NOT NULL,
    "summary" VARCHAR(500) NOT NULL,
    "eventId" TEXT,
    "paidAsAgreed" BOOLEAN,
    "wouldRebook" VARCHAR(10),
    "createdByOperatorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VenueTouch_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "VenueTouch_eventId_kind_key" ON "VenueTouch"("eventId", "kind");
CREATE INDEX "VenueTouch_artistId_venueId_occurredOn_idx" ON "VenueTouch"("artistId", "venueId", "occurredOn");
ALTER TABLE "VenueTouch" ADD CONSTRAINT "VenueTouch_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VenueTouch" ADD CONSTRAINT "VenueTouch_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VenueTouch" ADD CONSTRAINT "VenueTouch_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "BandEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

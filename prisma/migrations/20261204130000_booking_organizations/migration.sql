-- Promoters, venue groups, festivals and agencies that book several rooms (per band).
CREATE TYPE "BookingOrganizationKind" AS ENUM ('promoter', 'venue_group', 'festival', 'agency', 'other');

CREATE TABLE "BookingOrganization" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "kind" "BookingOrganizationKind" NOT NULL DEFAULT 'promoter',
    "notes" VARCHAR(1000),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BookingOrganization_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BookingOrganization_artistId_name_key" ON "BookingOrganization"("artistId", "name");

ALTER TABLE "BookingOrganization" ADD CONSTRAINT "BookingOrganization_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Additive: existing venues keep a null organization.
ALTER TABLE "Venue" ADD COLUMN "organizationId" TEXT;

CREATE INDEX "Venue_organizationId_idx" ON "Venue"("organizationId");

ALTER TABLE "Venue" ADD CONSTRAINT "Venue_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "BookingOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

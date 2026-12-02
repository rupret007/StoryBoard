CREATE TYPE "FanSource" AS ENUM ('show', 'website', 'social', 'import', 'other');

CREATE TABLE "Fan" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" VARCHAR(120),
    "city" VARCHAR(80),
    "source" "FanSource" NOT NULL DEFAULT 'other',
    "eventId" TEXT,
    "consent" BOOLEAN NOT NULL,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "unsubscribedAt" TIMESTAMP(3),
    "notes" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Fan_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Fan_consent_required" CHECK ("consent")
);

CREATE UNIQUE INDEX "Fan_artistId_email_key" ON "Fan"("artistId", "email");
CREATE INDEX "Fan_artistId_createdAt_idx" ON "Fan"("artistId", "createdAt");

ALTER TABLE "Fan" ADD CONSTRAINT "Fan_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Fan" ADD CONSTRAINT "Fan_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "BandEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

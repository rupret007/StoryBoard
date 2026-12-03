-- Band booking rules: one row per band, empty until the band sets them (additive).
CREATE TABLE "BandBookingRules" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "feeFloorMinor" INTEGER,
    "maxDriveMinutes" INTEGER,
    "preferredNights" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "setLengthMinutes" INTEGER,
    "backlineNotes" TEXT,
    "merchCutPercent" INTEGER,
    "showsPerMonthGoal" INTEGER,
    "regions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "playbook" JSONB NOT NULL DEFAULT '[]',
    "approvedAt" TIMESTAMP(3),
    "approvedByOperatorId" TEXT,
    "updatedByOperatorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BandBookingRules_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BandBookingRules_artistId_key" ON "BandBookingRules"("artistId");

ALTER TABLE "BandBookingRules" ADD CONSTRAINT "BandBookingRules_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

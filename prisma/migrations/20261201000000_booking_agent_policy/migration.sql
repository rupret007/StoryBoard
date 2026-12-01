CREATE TYPE "BookingAgentAutonomyLevel" AS ENUM ('draft_only', 'approve_each', 'auto_within_limits');
CREATE TYPE "BookingOptOutKind" AS ENUM ('email', 'domain');
CREATE TYPE "BookingOptOutSource" AS ENUM ('manual', 'reply');

CREATE TABLE "BookingAgentSettings" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "killSwitchEngaged" BOOLEAN NOT NULL DEFAULT true,
    "autonomyLevel" "BookingAgentAutonomyLevel" NOT NULL DEFAULT 'draft_only',
    "dailySendCap" INTEGER NOT NULL DEFAULT 10,
    "minFeeMinor" INTEGER,
    "maxDistanceKm" INTEGER,
    "blackoutDates" JSONB NOT NULL DEFAULT '[]',
    "maxFollowUps" INTEGER NOT NULL DEFAULT 2,
    "followUpDays" JSONB NOT NULL DEFAULT '[7,14]',
    "quietHoursStart" INTEGER NOT NULL DEFAULT 9,
    "quietHoursEnd" INTEGER NOT NULL DEFAULT 17,
    "timeZone" TEXT NOT NULL DEFAULT 'America/Chicago',
    "updatedByOperatorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BookingAgentSettings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BookingAgentSettings_dailySendCap_check" CHECK ("dailySendCap" BETWEEN 0 AND 50)
);

CREATE TABLE "BookingOptOut" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "kind" "BookingOptOutKind" NOT NULL,
    "value" TEXT NOT NULL,
    "reason" TEXT,
    "source" "BookingOptOutSource" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingOptOut_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BookingOptOut_value_normalized" CHECK ("value" = lower(btrim("value")) AND "value" <> '')
);

CREATE UNIQUE INDEX "BookingAgentSettings_artistId_key" ON "BookingAgentSettings"("artistId");
CREATE UNIQUE INDEX "BookingOptOut_artistId_kind_value_key" ON "BookingOptOut"("artistId", "kind", "value");
ALTER TABLE "BookingAgentSettings" ADD CONSTRAINT "BookingAgentSettings_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BookingAgentSettings" ADD CONSTRAINT "BookingAgentSettings_updatedByOperatorId_fkey" FOREIGN KEY ("updatedByOperatorId") REFERENCES "Operator"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "BookingOptOut" ADD CONSTRAINT "BookingOptOut_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

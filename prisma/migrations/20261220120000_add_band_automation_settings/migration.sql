-- Controlled Automation: additive only. Every band reads as APPROVE_FIRST until an owner changes it.
CREATE TYPE "AutomationLevel" AS ENUM ('DRAFT_ONLY', 'APPROVE_FIRST', 'AUTO_WITHIN_RULES');

CREATE TABLE "BandAutomationSettings" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "pausedAll" BOOLEAN NOT NULL DEFAULT false,
    "minConfidenceScore" INTEGER NOT NULL DEFAULT 85,
    "bookingEmailRepliesLevel" "AutomationLevel" NOT NULL DEFAULT 'APPROVE_FIRST',
    "bookingEmailDailyCap" INTEGER NOT NULL DEFAULT 10,
    "socialPostsLevel" "AutomationLevel" NOT NULL DEFAULT 'APPROVE_FIRST',
    "socialPostsDailyCap" INTEGER NOT NULL DEFAULT 5,
    "socialRepliesLevel" "AutomationLevel" NOT NULL DEFAULT 'APPROVE_FIRST',
    "socialRepliesDailyCap" INTEGER NOT NULL DEFAULT 15,
    "quietHoursStart" INTEGER NOT NULL DEFAULT 22,
    "quietHoursEnd" INTEGER NOT NULL DEFAULT 8,
    "timeZone" TEXT NOT NULL DEFAULT 'America/Chicago',
    "updatedByOperatorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BandAutomationSettings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BandAutomationSettings_artistId_key" ON "BandAutomationSettings"("artistId");

ALTER TABLE "BandAutomationSettings" ADD CONSTRAINT "BandAutomationSettings_artistId_fkey"
    FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BandAutomationSettings" ADD CONSTRAINT "BandAutomationSettings_updatedByOperatorId_fkey"
    FOREIGN KEY ("updatedByOperatorId") REFERENCES "Operator"("id") ON DELETE SET NULL ON UPDATE CASCADE;

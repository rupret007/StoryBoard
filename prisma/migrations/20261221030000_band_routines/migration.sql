BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- CreateTable
CREATE TABLE "BandRoutine" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" VARCHAR(20) NOT NULL DEFAULT 'preview',
    "sourceText" VARCHAR(280) NOT NULL,
    "grammarVersion" VARCHAR(40) NOT NULL,
    "ruleJson" JSONB NOT NULL,
    "campaignId" TEXT,
    "campaignArtistId" TEXT,
    "timeZone" TEXT NOT NULL,
    "weekday" INTEGER NOT NULL,
    "hour" INTEGER NOT NULL,
    "minute" INTEGER NOT NULL,
    "dailyCap" INTEGER NOT NULL,
    "stopConditions" JSONB NOT NULL,
    "nextOccurrenceAt" TIMESTAMP(3),
    "evidenceHash" CHAR(64) NOT NULL,
    "createdByOperatorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BandRoutine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BandRoutineRun" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "routineId" TEXT NOT NULL,
    "routineVersion" INTEGER NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "evidenceHash" CHAR(64) NOT NULL,
    "qualifiedCount" INTEGER NOT NULL,
    "skippedCount" INTEGER NOT NULL,
    "scannedCount" INTEGER NOT NULL,
    "resultJson" JSONB NOT NULL,
    "createdByOperatorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BandRoutineRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BandRoutineDailyUsage" (
    "artistId" TEXT NOT NULL,
    "day" VARCHAR(10) NOT NULL,
    "trialCount" INTEGER NOT NULL DEFAULT 0,
    "compileCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "BandRoutineDailyUsage_pkey" PRIMARY KEY ("artistId","day")
);

-- CreateTable
CREATE TABLE "BandRoutineProcessedItem" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "routineId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "itemKey" VARCHAR(80) NOT NULL,
    "outcome" VARCHAR(20) NOT NULL,
    "reason" VARCHAR(120) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BandRoutineProcessedItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BandRoutine_artistId_updatedAt_idx" ON "BandRoutine"("artistId", "updatedAt");

-- CreateIndex
CREATE INDEX "BandRoutine_campaignId_idx" ON "BandRoutine"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "BandRoutine_artistId_id_key" ON "BandRoutine"("artistId", "id");

-- CreateIndex
CREATE INDEX "BandRoutineRun_artistId_createdAt_idx" ON "BandRoutineRun"("artistId", "createdAt");

-- CreateIndex
CREATE INDEX "BandRoutineRun_routineId_createdAt_idx" ON "BandRoutineRun"("routineId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BandRoutineRun_artistId_routineId_id_key" ON "BandRoutineRun"("artistId", "routineId", "id");

-- CreateIndex
CREATE INDEX "BandRoutineProcessedItem_artistId_itemKey_idx" ON "BandRoutineProcessedItem"("artistId", "itemKey");

-- CreateIndex
CREATE UNIQUE INDEX "BandRoutineProcessedItem_artistId_routineId_runId_itemKey_key" ON "BandRoutineProcessedItem"("artistId", "routineId", "runId", "itemKey");

-- CreateIndex
CREATE UNIQUE INDEX "BookingCampaign_artistId_id_key" ON "BookingCampaign"("artistId", "id");

-- AddForeignKey
ALTER TABLE "BandRoutine" ADD CONSTRAINT "BandRoutine_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandRoutine" ADD CONSTRAINT "BandRoutine_campaignArtistId_campaignId_fkey" FOREIGN KEY ("campaignArtistId", "campaignId") REFERENCES "BookingCampaign"("artistId", "id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandRoutineRun" ADD CONSTRAINT "BandRoutineRun_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandRoutineRun" ADD CONSTRAINT "BandRoutineRun_artistId_routineId_fkey" FOREIGN KEY ("artistId", "routineId") REFERENCES "BandRoutine"("artistId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandRoutineDailyUsage" ADD CONSTRAINT "BandRoutineDailyUsage_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandRoutineProcessedItem" ADD CONSTRAINT "BandRoutineProcessedItem_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandRoutineProcessedItem" ADD CONSTRAINT "BandRoutineProcessedItem_artistId_routineId_fkey" FOREIGN KEY ("artistId", "routineId") REFERENCES "BandRoutine"("artistId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandRoutineProcessedItem" ADD CONSTRAINT "BandRoutineProcessedItem_artistId_routineId_runId_fkey" FOREIGN KEY ("artistId", "routineId", "runId") REFERENCES "BandRoutineRun"("artistId", "routineId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddCheck
ALTER TABLE "BandRoutine" ADD CONSTRAINT "BandRoutine_preview_only" CHECK ("status" = 'preview' AND "version" >= 1 AND "weekday" BETWEEN 0 AND 6 AND "hour" BETWEEN 0 AND 23 AND "minute" BETWEEN 0 AND 59 AND "dailyCap" >= 0);

-- AddCheck
ALTER TABLE "BandRoutineRun" ADD CONSTRAINT "BandRoutineRun_trial_counts" CHECK ("kind" = 'trial' AND "routineVersion" >= 1 AND "qualifiedCount" >= 0 AND "skippedCount" >= 0 AND "scannedCount" >= 0);

-- AddCheck
ALTER TABLE "BandRoutineDailyUsage" ADD CONSTRAINT "BandRoutineDailyUsage_nonnegative" CHECK ("trialCount" >= 0 AND "compileCount" >= 0);

ALTER TABLE "BandRoutine" ADD CONSTRAINT "BandRoutine_campaign_scope" CHECK (
  ("campaignId" IS NULL AND "campaignArtistId" IS NULL) OR
  ("campaignId" IS NOT NULL AND "campaignArtistId" IS NOT NULL AND "campaignArtistId" = "artistId")
);

COMMIT;

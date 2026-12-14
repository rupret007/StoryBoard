-- Show money v1: nullable, additive columns only. No defaults, no rewrites of
-- existing rows. Safe to re-run.
ALTER TABLE "BandEvent"
  ADD COLUMN IF NOT EXISTS "dealType" "SettlementDealType",
  ADD COLUMN IF NOT EXISTS "doorSplitBasisPoints" INTEGER,
  ADD COLUMN IF NOT EXISTS "expectedDoorGrossMinor" INTEGER,
  ADD COLUMN IF NOT EXISTS "bonusMinor" INTEGER,
  ADD COLUMN IF NOT EXISTS "agentCommissionBasisPoints" INTEGER,
  ADD COLUMN IF NOT EXISTS "merchHouseCutBasisPoints" INTEGER,
  ADD COLUMN IF NOT EXISTS "depositReceivedMinor" INTEGER,
  ADD COLUMN IF NOT EXISTS "depositReceivedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "balanceReceivedMinor" INTEGER,
  ADD COLUMN IF NOT EXISTS "balanceReceivedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "BandEvent_artistId_depositDueAt_idx" ON "BandEvent"("artistId", "depositDueAt");
CREATE INDEX IF NOT EXISTS "Expense_artistId_eventId_idx" ON "Expense"("artistId", "eventId");

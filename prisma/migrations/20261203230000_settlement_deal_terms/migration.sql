-- Show-night settlement sheet: the deal terms a settlement gross is worked out from (additive, nullable).
CREATE TYPE "SettlementDealType" AS ENUM ('guarantee', 'door_split', 'guarantee_vs_door', 'guarantee_plus_door');
ALTER TABLE "Settlement" ADD COLUMN "dealType" "SettlementDealType";
ALTER TABLE "Settlement" ADD COLUMN "guaranteeMinor" INTEGER;
ALTER TABLE "Settlement" ADD COLUMN "doorGrossMinor" INTEGER;
ALTER TABLE "Settlement" ADD COLUMN "doorCostsMinor" INTEGER;
ALTER TABLE "Settlement" ADD COLUMN "doorSplitBasisPoints" INTEGER;
ALTER TABLE "Settlement" ADD COLUMN "depositReceivedMinor" INTEGER;

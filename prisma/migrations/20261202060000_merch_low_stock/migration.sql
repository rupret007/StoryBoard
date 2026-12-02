ALTER TABLE "MerchItem"
    ADD COLUMN "lowStockAt" INTEGER,
    ADD CONSTRAINT "MerchItem_lowStockAt_range"
        CHECK ("lowStockAt" IS NULL OR "lowStockAt" BETWEEN 0 AND 100000);

-- Server-side record of how much show merch is already included in a settlement's gross.
ALTER TABLE "Settlement"
    ADD COLUMN "merchAppliedMinor" INTEGER NOT NULL DEFAULT 0,
    ADD CONSTRAINT "Settlement_merchAppliedMinor_nonneg" CHECK ("merchAppliedMinor" >= 0);

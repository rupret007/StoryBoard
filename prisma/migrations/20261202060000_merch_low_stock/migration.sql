ALTER TABLE "MerchItem"
    ADD COLUMN "lowStockAt" INTEGER,
    ADD CONSTRAINT "MerchItem_lowStockAt_range"
        CHECK ("lowStockAt" IS NULL OR "lowStockAt" BETWEEN 0 AND 100000);

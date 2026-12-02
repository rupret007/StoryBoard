-- CreateTable
CREATE TABLE "MerchItem" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "variant" TEXT,
    "priceMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "onHand" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MerchItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MerchSale" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "eventId" TEXT,
    "quantity" INTEGER NOT NULL,
    "unitPriceMinor" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MerchSale_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MerchItem_artistId_active_idx" ON "MerchItem"("artistId", "active");

-- CreateIndex
CREATE INDEX "MerchSale_artistId_eventId_idx" ON "MerchSale"("artistId", "eventId");

-- AddForeignKey
ALTER TABLE "MerchItem" ADD CONSTRAINT "MerchItem_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchSale" ADD CONSTRAINT "MerchSale_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchSale" ADD CONSTRAINT "MerchSale_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "MerchItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchSale" ADD CONSTRAINT "MerchSale_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "BandEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Guard rails the service also enforces (stock never negative, money and quantities sane).
ALTER TABLE "MerchItem" ADD CONSTRAINT "MerchItem_priceMinor_nonnegative" CHECK ("priceMinor" >= 0);
ALTER TABLE "MerchItem" ADD CONSTRAINT "MerchItem_onHand_nonnegative" CHECK ("onHand" >= 0);
ALTER TABLE "MerchSale" ADD CONSTRAINT "MerchSale_quantity_positive" CHECK ("quantity" >= 1);
ALTER TABLE "MerchSale" ADD CONSTRAINT "MerchSale_unitPriceMinor_nonnegative" CHECK ("unitPriceMinor" >= 0);

ALTER TABLE "ArtistBookingProfile" ADD COLUMN "activePromoTitle" TEXT;
ALTER TABLE "ArtistBookingProfile" ADD COLUMN "activePromoUrl" TEXT;
ALTER TABLE "ArtistBookingProfile" ADD COLUMN "showSwapMarket" TEXT;
ALTER TABLE "ArtistBookingProfile" ADD COLUMN "setLengthMinutes" INTEGER;
ALTER TABLE "ArtistBookingProfile" ADD COLUMN "changeoverMinutes" INTEGER;
ALTER TABLE "ArtistBookingProfile" ADD COLUMN "outreachWritingRules" JSONB;

ALTER TABLE "ArtistBookingProfile"
ADD COLUMN "preferredShowDays" INTEGER[] NOT NULL DEFAULT ARRAY[4, 5, 6]::INTEGER[],
ADD COLUMN "typicalDraw" INTEGER;

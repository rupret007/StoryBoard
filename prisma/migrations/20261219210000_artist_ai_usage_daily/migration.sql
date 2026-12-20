CREATE TABLE "ArtistAiUsageDaily" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "feature" TEXT NOT NULL,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ArtistAiUsageDaily_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ArtistAiUsageDaily_artistId_fkey" FOREIGN KEY ("artistId")
        REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ArtistAiUsageDaily_artistId_day_feature_key"
    ON "ArtistAiUsageDaily"("artistId", "day", "feature");

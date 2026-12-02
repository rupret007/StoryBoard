CREATE TYPE "BandAssetKind" AS ENUM ('stage_plot', 'input_list', 'logo', 'rider', 'photo', 'other');

CREATE TABLE "BandAsset" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "kind" "BandAssetKind" NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "filename" VARCHAR(200) NOT NULL,
    "mimeType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "uploadedByOperatorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BandAsset_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BandAsset_byteSize_limit" CHECK ("byteSize" > 0 AND "byteSize" <= 10485760),
    CONSTRAINT "BandAsset_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "BandAsset_artistId_kind_createdAt_idx" ON "BandAsset"("artistId", "kind", "createdAt");

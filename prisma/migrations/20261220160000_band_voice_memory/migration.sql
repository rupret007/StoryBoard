-- CreateTable
CREATE TABLE "BandVoicePreferences" (
    "artistId" TEXT NOT NULL,
    "writingVoice" TEXT NOT NULL DEFAULT 'friendly',
    "noDashes" BOOLEAN NOT NULL DEFAULT true,
    "thingsToAvoid" TEXT NOT NULL DEFAULT '',
    "defaultSignOff" TEXT NOT NULL DEFAULT '',
    "minimumPay" INTEGER NOT NULL DEFAULT 0,
    "blackoutDays" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "targetCities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "targetGenres" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BandVoicePreferences_pkey" PRIMARY KEY ("artistId")
);

-- CreateTable
CREATE TABLE "BandMemoryRule" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "text" VARCHAR(280) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdByOperatorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BandMemoryRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BandMemoryRule_artistId_enabled_idx" ON "BandMemoryRule"("artistId", "enabled");

-- AddForeignKey
ALTER TABLE "BandVoicePreferences" ADD CONSTRAINT "BandVoicePreferences_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandMemoryRule" ADD CONSTRAINT "BandMemoryRule_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;


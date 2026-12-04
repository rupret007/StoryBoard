-- Who signs answers to venue replies, and how they sound (owner-set).
CREATE TABLE "BandReplyVoice" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "signerOperatorId" TEXT NOT NULL,
    "signerName" TEXT NOT NULL,
    "signOff" TEXT NOT NULL DEFAULT 'vary',
    "tone" TEXT NOT NULL DEFAULT 'casual',
    "updatedByOperatorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BandReplyVoice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BandReplyVoice_artistId_key" ON "BandReplyVoice"("artistId");

ALTER TABLE "BandReplyVoice" ADD CONSTRAINT "BandReplyVoice_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

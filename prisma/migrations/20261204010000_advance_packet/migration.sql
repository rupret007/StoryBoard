-- CreateEnum
CREATE TYPE "AdvancePacketStatus" AS ENUM ('draft', 'approved');

-- CreateTable
CREATE TABLE "AdvancePacket" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "status" "AdvancePacketStatus" NOT NULL DEFAULT 'draft',
    "content" JSONB NOT NULL,
    "generatedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdvancePacket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdvancePacket_eventId_key" ON "AdvancePacket"("eventId");

-- CreateIndex
CREATE INDEX "AdvancePacket_artistId_status_idx" ON "AdvancePacket"("artistId", "status");

-- AddForeignKey
ALTER TABLE "AdvancePacket" ADD CONSTRAINT "AdvancePacket_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdvancePacket" ADD CONSTRAINT "AdvancePacket_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "BandEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

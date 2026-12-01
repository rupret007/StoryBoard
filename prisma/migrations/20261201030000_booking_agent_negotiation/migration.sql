ALTER TYPE "BookingAgentReplyStatus" ADD VALUE 'pending_negotiation';
ALTER TYPE "BookingAgentReplyStatus" ADD VALUE 'confirmed';
ALTER TYPE "BookingAgentReplyStatus" ADD VALUE 'hold_released';

ALTER TABLE "BookingAgentReply"
    ADD COLUMN "receivedAt" TIMESTAMP(3),
    ADD COLUMN "affirmativeLine" TEXT,
    ADD COLUMN "rfcMessageId" TEXT;
CREATE UNIQUE INDEX "BookingAgentReply_id_artistId_key" ON "BookingAgentReply"("id", "artistId");

ALTER TABLE "BandEvent" ADD COLUMN "bookingAgentHoldReplyId" TEXT;
CREATE UNIQUE INDEX "BandEvent_bookingAgentHoldReplyId_artistId_key" ON "BandEvent"("bookingAgentHoldReplyId", "artistId");
ALTER TABLE "BandEvent" ADD CONSTRAINT "BandEvent_bookingAgentHoldReplyId_artistId_fkey"
    FOREIGN KEY ("bookingAgentHoldReplyId", "artistId") REFERENCES "BookingAgentReply"("id", "artistId")
    ON DELETE NO ACTION ON UPDATE NO ACTION;

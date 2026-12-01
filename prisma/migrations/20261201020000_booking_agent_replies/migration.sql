ALTER TABLE "BookingAgentAction" ADD COLUMN "providerThreadId" TEXT;
CREATE UNIQUE INDEX "BookingAgentAction_id_artistId_key" ON "BookingAgentAction"("id", "artistId");

CREATE TYPE "BookingAgentReplyClassification" AS ENUM ('yes', 'no', 'counter_offer', 'needs_info', 'offered_date', 'opt_out', 'out_of_office', 'unknown');
CREATE TYPE "BookingAgentReplyStatus" AS ENUM ('new', 'auto_answered', 'answer_drafted', 'approval_requested', 'escalated', 'opted_out', 'ignored');

CREATE TABLE "BookingAgentReply" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "providerMessageId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "actionId" TEXT,
    "fromEmail" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "snippet" TEXT NOT NULL,
    "classification" "BookingAgentReplyClassification" NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "extractedDates" JSONB NOT NULL,
    "escalated" BOOLEAN NOT NULL DEFAULT false,
    "escalationReason" TEXT,
    "status" "BookingAgentReplyStatus" NOT NULL DEFAULT 'new',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingAgentReply_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BookingAgentReply_fromEmail_normalized" CHECK ("fromEmail" = lower(btrim("fromEmail")) AND "fromEmail" <> ''),
    CONSTRAINT "BookingAgentReply_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BookingAgentReply_action_fkey" FOREIGN KEY ("actionId", "artistId") REFERENCES "BookingAgentAction"("id", "artistId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "BookingAgentReply_artistId_providerMessageId_key" ON "BookingAgentReply"("artistId", "providerMessageId");
CREATE INDEX "BookingAgentReply_artistId_createdAt_id_idx" ON "BookingAgentReply"("artistId", "createdAt", "id");
CREATE INDEX "BookingAgentReply_actionId_artistId_idx" ON "BookingAgentReply"("actionId", "artistId");

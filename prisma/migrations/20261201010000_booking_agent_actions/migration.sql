CREATE TYPE "BookingAgentActionKind" AS ENUM ('first_pitch', 'follow_up', 'reply');
CREATE TYPE "BookingAgentActionStatus" AS ENUM ('planned', 'drafted', 'approval_requested', 'sent', 'blocked');
CREATE TYPE "BookingAgentActionDecision" AS ENUM ('block', 'draft', 'request_approval', 'send');

CREATE TABLE "BookingAgentAction" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "kind" "BookingAgentActionKind" NOT NULL,
    "prospectId" TEXT,
    "recipientId" TEXT,
    "targetEmail" TEXT NOT NULL,
    "venueKey" TEXT NOT NULL,
    "status" "BookingAgentActionStatus" NOT NULL,
    "decision" "BookingAgentActionDecision" NOT NULL,
    "reasons" JSONB NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "providerMessageId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BookingAgentAction_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BookingAgentAction_targetEmail_normalized" CHECK ("targetEmail" = lower(btrim("targetEmail")) AND "targetEmail" <> '')
);

CREATE UNIQUE INDEX "BookingAgentAction_artistId_idempotencyKey_key" ON "BookingAgentAction"("artistId", "idempotencyKey");
CREATE INDEX "BookingAgentAction_artistId_createdAt_id_idx" ON "BookingAgentAction"("artistId", "createdAt", "id");
CREATE INDEX "BookingAgentAction_artistId_status_updatedAt_idx" ON "BookingAgentAction"("artistId", "status", "updatedAt");
ALTER TABLE "BookingAgentAction" ADD CONSTRAINT "BookingAgentAction_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

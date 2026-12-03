-- Ask Grok Bot escalations (outbound signed webhook, inbound answers as notes or pending approvals)
ALTER TYPE "WorkflowNotificationKind" ADD VALUE 'grokbot_answer_received';

CREATE TYPE "GrokBotEscalationKind" AS ENUM ('call', 'negotiate', 'research', 'other');
CREATE TYPE "GrokBotEscalationStatus" AS ENUM ('not_configured', 'sent', 'failed', 'in_progress', 'answered', 'declined');

CREATE TABLE "GrokBotEscalation" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "kind" "GrokBotEscalationKind" NOT NULL,
    "status" "GrokBotEscalationStatus" NOT NULL,
    "venueId" TEXT,
    "opportunityId" TEXT,
    "replyId" TEXT,
    "summary" TEXT NOT NULL,
    "deepLink" TEXT NOT NULL,
    "requestedByOperatorId" TEXT NOT NULL,
    "suggestedByApp" BOOLEAN NOT NULL DEFAULT false,
    "payload" JSONB NOT NULL,
    "lastError" TEXT,
    "responseNote" TEXT,
    "responseApprovalId" TEXT,
    "respondedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GrokBotEscalation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GrokBotEscalation_artistId_createdAt_idx" ON "GrokBotEscalation"("artistId", "createdAt");

ALTER TABLE "GrokBotEscalation" ADD CONSTRAINT "GrokBotEscalation_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

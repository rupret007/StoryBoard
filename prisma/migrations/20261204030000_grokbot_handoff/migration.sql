-- AlterEnum
ALTER TYPE "GrokBotEscalationStatus" ADD VALUE 'awaiting_approval';
ALTER TYPE "GrokBotEscalationStatus" ADD VALUE 'cancelled';

-- AlterTable
ALTER TABLE "GrokBotEscalation" ADD COLUMN "briefing" JSONB,
ADD COLUMN "approvedByOperatorId" TEXT,
ADD COLUMN "approvedAt" TIMESTAMP(3),
ADD COLUMN "result" JSONB;

ALTER TYPE "BookingOptOutSource" ADD VALUE 'bounce';
ALTER TYPE "BookingAgentActionStatus" ADD VALUE 'bounced';
ALTER TYPE "BookingAgentActionStatus" ADD VALUE 'send_uncertain';
ALTER TYPE "BookingAgentActionStatus" ADD VALUE 'send_failed';
ALTER TYPE "BookingAgentReplyClassification" ADD VALUE 'auto_reply';
ALTER TYPE "BookingAgentReplyClassification" ADD VALUE 'bounce_hard';
ALTER TYPE "BookingAgentReplyClassification" ADD VALUE 'bounce_soft';
ALTER TYPE "BookingAgentReplyClassification" ADD VALUE 'unknown_empty';
ALTER TABLE "BookingAgentAction" ADD COLUMN "rfcMessageId" TEXT;

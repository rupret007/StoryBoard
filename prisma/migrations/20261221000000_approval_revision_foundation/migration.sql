BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- CreateEnum
CREATE TYPE "ApprovalSurface" AS ENUM ('web_chat', 'web_approvals', 'web_quick', 'telegram', 'routine', 'automation');

-- CreateEnum
CREATE TYPE "ApprovalDecisionKind" AS ENUM ('execute', 'approve', 'approve_and_send', 'reject', 'edit');

-- CreateEnum
CREATE TYPE "ApprovalDecisionOutcome" AS ENUM ('applied', 'duplicate', 'stale_revision', 'content_mismatch', 'guardrail_blocked', 'not_pending', 'forbidden', 'execution_unknown', 'revision_required', 'idempotency_conflict');

-- CreateEnum
CREATE TYPE "ApprovalExecutionState" AS ENUM ('failed', 'none', 'pending', 'attempted', 'confirmed', 'unknown');

-- AlterTable
ALTER TABLE "ApprovalRequest" ADD COLUMN     "approvedSnapshot" JSONB,
ADD COLUMN     "contentHash" CHAR(64),
ADD COLUMN     "executionClaimId" TEXT,
ADD COLUMN     "executionState" "ApprovalExecutionState" NOT NULL DEFAULT 'none',
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "ApprovalDecision" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "approvalId" TEXT NOT NULL,
    "idempotencyKey" VARCHAR(100) NOT NULL,
    "requestFingerprint" CHAR(64) NOT NULL,
    "surface" "ApprovalSurface" NOT NULL,
    "resultRevision" INTEGER,
    "resultHash" CHAR(64),
    "kind" "ApprovalDecisionKind" NOT NULL,
    "actorOperatorId" TEXT,
    "actorTelegramId" BIGINT,
    "expectedRevision" INTEGER NOT NULL,
    "contentHash" CHAR(64) NOT NULL,
    "outcome" "ApprovalDecisionOutcome" NOT NULL,
    "overrideCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "overrideReason" VARCHAR(300),
    "guardrailReportId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovalDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ApprovalDecision_approvalId_createdAt_idx" ON "ApprovalDecision"("approvalId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalDecision_artistId_idempotencyKey_key" ON "ApprovalDecision"("artistId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "ApprovalDecision" ADD CONSTRAINT "ApprovalDecision_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalDecision" ADD CONSTRAINT "ApprovalDecision_approvalId_fkey" FOREIGN KEY ("approvalId", "artistId") REFERENCES "ApprovalRequest"("id", "artistId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Null means unbound. Only the canonical application serializer initializes it.
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_revision_positive" CHECK ("revision" >= 1) NOT VALID;
CREATE UNIQUE INDEX "ApprovalDecision_one_applied_approve_per_revision"
  ON "ApprovalDecision" ("approvalId", "expectedRevision")
  WHERE "outcome" = 'applied' AND "kind" IN ('approve', 'approve_and_send');

COMMIT;

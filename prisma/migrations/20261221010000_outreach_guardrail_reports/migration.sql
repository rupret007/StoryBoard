-- CreateEnum
CREATE TYPE "BillCommitmentStatus" AS ENUM ('asked', 'tentative', 'confirmed', 'declined');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ContactKind" ADD VALUE 'festival';
ALTER TYPE "ContactKind" ADD VALUE 'press_radio';
ALTER TYPE "ContactKind" ADD VALUE 'fan';
ALTER TYPE "ContactKind" ADD VALUE 'local_band';

-- CreateTable
CREATE TABLE "BillCommitment" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "opportunityId" TEXT,
    "eventId" TEXT,
    "connectionId" TEXT NOT NULL,
    "status" "BillCommitmentStatus" NOT NULL DEFAULT 'asked',
    "evidenceTouchId" TEXT,
    "confirmedByOperatorId" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillCommitment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutreachGuardrailReport" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "approvalId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "contentHash" CHAR(64) NOT NULL,
    "policyVersion" VARCHAR(40) NOT NULL,
    "evidenceHash" CHAR(64) NOT NULL,
    "evidenceVersions" JSONB NOT NULL,
    "evaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verdict" VARCHAR(8) NOT NULL,
    "findings" JSONB NOT NULL,
    "critique" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutreachGuardrailReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BillCommitment_artistId_status_idx" ON "BillCommitment"("artistId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "BillCommitment_artistId_connectionId_opportunityId_key" ON "BillCommitment"("artistId", "connectionId", "opportunityId");

-- CreateIndex
CREATE INDEX "OutreachGuardrailReport_artistId_verdict_createdAt_idx" ON "OutreachGuardrailReport"("artistId", "verdict", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "guardrail_snapshot_key" ON "OutreachGuardrailReport"("approvalId", "revision", "policyVersion", "evidenceHash");

-- AddForeignKey
ALTER TABLE "BillCommitment" ADD CONSTRAINT "BillCommitment_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillCommitment" ADD CONSTRAINT "BillCommitment_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "NetworkConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillCommitment" ADD CONSTRAINT "BillCommitment_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "BookingOpportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillCommitment" ADD CONSTRAINT "BillCommitment_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "BandEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillCommitment" ADD CONSTRAINT "BillCommitment_evidenceTouchId_fkey" FOREIGN KEY ("evidenceTouchId") REFERENCES "NetworkTouch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachGuardrailReport" ADD CONSTRAINT "OutreachGuardrailReport_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachGuardrailReport" ADD CONSTRAINT "OutreachGuardrailReport_approvalId_artistId_fkey" FOREIGN KEY ("approvalId", "artistId") REFERENCES "ApprovalRequest"("id", "artistId") ON DELETE CASCADE ON UPDATE RESTRICT;


ALTER TABLE "OutreachGuardrailReport" ADD CONSTRAINT "guardrail_verdict"
  CHECK ("verdict" IN ('pass', 'warn', 'block'));

CREATE FUNCTION guardrail_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (
      NOT EXISTS (SELECT FROM "Artist" WHERE id = OLD."artistId")
      OR current_setting('storyboard.allow_band_delete', true) = 'on'
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Guardrail reports are immutable';
END;
$$;
CREATE TRIGGER guardrail_immutable BEFORE UPDATE OR DELETE ON "OutreachGuardrailReport"
  FOR EACH ROW EXECUTE FUNCTION guardrail_immutable();

CREATE FUNCTION bill_commitment_same_band() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "NetworkConnection" WHERE id = NEW."connectionId"
      AND "artistId" = NEW."artistId" AND kind IN ('band', 'promoter'))
    OR (NEW."opportunityId" IS NOT NULL AND NOT EXISTS (SELECT FROM "BookingOpportunity"
      WHERE id = NEW."opportunityId" AND "artistId" = NEW."artistId"))
    OR (NEW."eventId" IS NOT NULL AND NOT EXISTS (SELECT FROM "BandEvent"
      WHERE id = NEW."eventId" AND "artistId" = NEW."artistId"
      AND (NEW."opportunityId" IS NULL OR "opportunityId" = NEW."opportunityId")))
    OR (NEW."evidenceTouchId" IS NOT NULL AND NOT EXISTS (SELECT FROM "NetworkTouch"
      WHERE id = NEW."evidenceTouchId" AND "artistId" = NEW."artistId"
      AND "connectionId" = NEW."connectionId" AND kind = 'reply_logged'))
    OR (NEW."confirmedByOperatorId" IS NOT NULL AND NOT EXISTS (SELECT FROM "ArtistMembership"
      WHERE "operatorId" = NEW."confirmedByOperatorId" AND "artistId" = NEW."artistId" AND role IN ('owner', 'member')))
  THEN RAISE EXCEPTION 'Invalid bill commitment or different band';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bill_commitment_same_band BEFORE INSERT OR UPDATE ON "BillCommitment"
  FOR EACH ROW EXECUTE FUNCTION bill_commitment_same_band();

-- Preserve envelope safety signals without storing additional addresses.
ALTER TABLE "BookingReply" ADD COLUMN "replyToMismatch" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "hadCc" BOOLEAN NOT NULL DEFAULT false;

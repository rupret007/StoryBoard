-- Per-band publish opt-in, expiring Meta Page choices, and Metricool handoff state.
-- Existing rows stay mock. New enum values are not used in this migration.

CREATE TYPE "SocialAdapterMode" AS ENUM ('mock', 'real');

ALTER TABLE "Artist"
ADD COLUMN "socialAdapterMode" "SocialAdapterMode" NOT NULL DEFAULT 'mock',
ADD COLUMN "socialMetadata" JSONB;

ALTER TABLE "SocialAccount"
ADD COLUMN "adapterMode" "SocialAdapterMode" NOT NULL DEFAULT 'mock';

ALTER TABLE "SocialPost"
ADD COLUMN "metricoolPostId" TEXT;

ALTER TYPE "SocialPostStatus" ADD VALUE 'scheduled_in_metricool';
ALTER TYPE "SocialTargetStatus" ADD VALUE 'scheduled_in_metricool';
ALTER TYPE "SocialAnalyticsSource" ADD VALUE 'metricool';

CREATE TABLE "SocialPageSelection" (
  "id" TEXT NOT NULL,
  "artistId" TEXT NOT NULL,
  "operatorId" TEXT NOT NULL,
  "encryptedPayload" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SocialPageSelection_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SocialPageSelection_artistId_operatorId_expiresAt_idx"
ON "SocialPageSelection"("artistId", "operatorId", "expiresAt");

ALTER TABLE "SocialPageSelection"
ADD CONSTRAINT "SocialPageSelection_artistId_fkey"
FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

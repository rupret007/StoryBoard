-- Additive only. Existing rows stay null, which means private. Nothing is published or changed on YouTube.
ALTER TABLE "SocialPostTarget"
  ADD COLUMN "youtubeRelease" JSONB,
  ADD COLUMN "youtubeReceipt" JSONB,
  ADD COLUMN "youtubeSourceTargetId" TEXT;

CREATE UNIQUE INDEX "SocialPostTarget_youtubeSourceTargetId_key" ON "SocialPostTarget"("youtubeSourceTargetId");

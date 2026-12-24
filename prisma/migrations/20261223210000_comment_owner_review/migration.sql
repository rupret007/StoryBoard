-- Owner-touched comments stay outside automation even after the source changes.
SET lock_timeout = '3s';
ALTER TABLE "SocialInboxItem" ADD COLUMN "ownerReviewOnly" BOOLEAN NOT NULL DEFAULT false;
RESET lock_timeout;

-- Pasted analytics can come from GoatCounter. Publishing stays on SocialPlatform.
CREATE TYPE "SocialAnalyticsSource" AS ENUM ('goatcounter', 'facebook', 'instagram', 'youtube', 'tiktok');

ALTER TABLE "SocialAnalyticsSnapshot"
  ALTER COLUMN "platform" TYPE "SocialAnalyticsSource"
  USING ("platform"::text::"SocialAnalyticsSource");

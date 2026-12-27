BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE "BandProgressEvent" (
    "artistId" TEXT NOT NULL REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "event" TEXT NOT NULL,
    PRIMARY KEY ("artistId", "event")
);

-- Existing work should never look like a new band's first save. No events are sent here.
INSERT INTO "BandProgressEvent" ("artistId", "event")
SELECT "artistId", 'setup_completed' FROM "ArtistOperatingProfile" WHERE "intakeCompletedAt" IS NOT NULL
UNION
SELECT "artistId", 'first_social_draft' FROM "SocialPost"
UNION
SELECT "artistId", 'first_campaign_plan' FROM "SocialWeeklyPlan"
UNION
SELECT "artistId", 'first_campaign_plan' FROM "SocialPost" WHERE starts_with("id", 'guide_')
UNION
SELECT "artistId", 'first_booking_draft' FROM "BookingCampaign";

COMMIT;

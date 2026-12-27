BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Show promotion drafts and pitches Duder drafted count as first drafts from now on.
-- Mark the bands that already have one, so older work never looks new. No events are sent here.
INSERT INTO "BandProgressEvent" ("artistId", "event")
SELECT DISTINCT "artistId", 'first_social_draft' FROM "ApprovalRequest" WHERE "actionType" = 'show_promotion_review'
UNION
SELECT DISTINCT "artistId", 'first_booking_draft' FROM "ApprovalRequest"
WHERE "actionType" = 'outbound_email_batch' AND "payload" ->> 'proposedInCommand' = 'true'
  AND "payload" -> 'drafts' -> 0 IS NOT NULL
ON CONFLICT ("artistId", "event") DO NOTHING;

COMMIT;

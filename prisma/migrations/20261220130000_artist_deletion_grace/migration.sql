-- Additive grace-period fields for owner-requested band deletion.
ALTER TABLE "Artist" ADD COLUMN "deletionRequestedAt" TIMESTAMP(3);
ALTER TABLE "Artist" ADD COLUMN "deletionScheduledFor" TIMESTAMP(3);
CREATE INDEX "Artist_deletionScheduledFor_idx" ON "Artist"("deletionScheduledFor");

-- Usage events stay append-only during ordinary writes. Band deletion sets a
-- transaction-local flag so the existing Artist cascade can remove the journal.
CREATE OR REPLACE FUNCTION prevent_usage_event_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' AND (
        NOT EXISTS (SELECT 1 FROM "Artist" WHERE id = OLD."artistId")
        OR current_setting('storyboard.allow_band_delete', true) = 'on'
    ) THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Usage events are append-only';
END;
$$;

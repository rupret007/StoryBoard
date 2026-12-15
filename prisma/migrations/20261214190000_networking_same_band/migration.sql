-- Same-band integrity for networking rows, plus the human send snapshot.
-- Composite FKs with ON DELETE SET NULL are not used: Prisma would also null the
-- required artistId, and it has no column-list SET NULL. BEFORE INSERT/UPDATE
-- triggers raise instead, and they can compare NetworkConnectionVenue through
-- the connection and venue rows (that table has no artistId of its own).

ALTER TABLE "NetworkTouch" ADD COLUMN "sentAt" TIMESTAMP(3),
ADD COLUMN "sentTo" VARCHAR(254),
ADD COLUMN "outcome" VARCHAR(40),
ADD COLUMN "reopensSequence" BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION network_connection_same_band()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."contactId" IS NOT NULL THEN
    PERFORM 1 FROM "Contact" c
    WHERE c.id = NEW."contactId" AND c."artistId" = NEW."artistId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NetworkConnection contactId belongs to a different band';
    END IF;
  END IF;
  IF NEW."introducedById" IS NOT NULL THEN
    PERFORM 1 FROM "NetworkConnection" intro
    WHERE intro.id = NEW."introducedById" AND intro."artistId" = NEW."artistId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NetworkConnection introducedById belongs to a different band';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER network_connection_same_band
BEFORE INSERT OR UPDATE ON "NetworkConnection"
FOR EACH ROW EXECUTE FUNCTION network_connection_same_band();

CREATE OR REPLACE FUNCTION network_connection_venue_same_band()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  connection_artist TEXT;
  venue_artist TEXT;
BEGIN
  SELECT "artistId" INTO connection_artist FROM "NetworkConnection" WHERE id = NEW."connectionId";
  SELECT "artistId" INTO venue_artist FROM "Venue" WHERE id = NEW."venueId";
  IF connection_artist IS NULL OR venue_artist IS NULL OR connection_artist IS DISTINCT FROM venue_artist THEN
    RAISE EXCEPTION 'NetworkConnectionVenue connection and venue belong to different bands';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER network_connection_venue_same_band
BEFORE INSERT OR UPDATE ON "NetworkConnectionVenue"
FOR EACH ROW EXECUTE FUNCTION network_connection_venue_same_band();

CREATE OR REPLACE FUNCTION network_touch_same_band()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1 FROM "NetworkConnection" c
  WHERE c.id = NEW."connectionId" AND c."artistId" = NEW."artistId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NetworkTouch connectionId belongs to a different band';
  END IF;
  IF NEW."approvalRequestId" IS NOT NULL THEN
    PERFORM 1 FROM "ApprovalRequest" a
    WHERE a.id = NEW."approvalRequestId" AND a."artistId" = NEW."artistId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NetworkTouch approvalRequestId belongs to a different band';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER network_touch_same_band
BEFORE INSERT OR UPDATE ON "NetworkTouch"
FOR EACH ROW EXECUTE FUNCTION network_touch_same_band();

CREATE OR REPLACE FUNCTION network_ledger_same_band()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1 FROM "NetworkConnection" c
  WHERE c.id = NEW."connectionId" AND c."artistId" = NEW."artistId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NetworkLedgerEntry connectionId belongs to a different band';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER network_ledger_same_band
BEFORE INSERT OR UPDATE ON "NetworkLedgerEntry"
FOR EACH ROW EXECUTE FUNCTION network_ledger_same_band();

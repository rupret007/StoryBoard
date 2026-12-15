-- Parent-side same-band checks. The child triggers from
-- 20261214190000_networking_same_band stop a networking row from pointing at
-- another band's row. These stop the parent from changing bands underneath
-- rows that already point at it. Only an UPDATE of "artistId" fires them.

CREATE OR REPLACE FUNCTION network_connection_artist_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."artistId" IS DISTINCT FROM OLD."artistId" THEN
    RAISE EXCEPTION 'NetworkConnection artistId cannot change: touches, ledger and venue links belong to this band';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER network_connection_artist_immutable
BEFORE UPDATE OF "artistId" ON "NetworkConnection"
FOR EACH ROW EXECUTE FUNCTION network_connection_artist_immutable();

CREATE OR REPLACE FUNCTION network_contact_artist_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."artistId" IS DISTINCT FROM OLD."artistId"
    AND EXISTS (SELECT 1 FROM "NetworkConnection" c WHERE c."contactId" = OLD.id) THEN
    RAISE EXCEPTION 'Contact artistId cannot change while a network connection uses it (different band)';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER network_contact_artist_guard
BEFORE UPDATE OF "artistId" ON "Contact"
FOR EACH ROW EXECUTE FUNCTION network_contact_artist_guard();

CREATE OR REPLACE FUNCTION network_venue_artist_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."artistId" IS DISTINCT FROM OLD."artistId"
    AND EXISTS (SELECT 1 FROM "NetworkConnectionVenue" l WHERE l."venueId" = OLD.id) THEN
    RAISE EXCEPTION 'Venue artistId cannot change while a network connection links it (different band)';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER network_venue_artist_guard
BEFORE UPDATE OF "artistId" ON "Venue"
FOR EACH ROW EXECUTE FUNCTION network_venue_artist_guard();

CREATE OR REPLACE FUNCTION network_approval_artist_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."artistId" IS DISTINCT FROM OLD."artistId"
    AND EXISTS (SELECT 1 FROM "NetworkTouch" t WHERE t."approvalRequestId" = OLD.id) THEN
    RAISE EXCEPTION 'ApprovalRequest artistId cannot change while a network touch uses it (different band)';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER network_approval_artist_guard
BEFORE UPDATE OF "artistId" ON "ApprovalRequest"
FOR EACH ROW EXECUTE FUNCTION network_approval_artist_guard();

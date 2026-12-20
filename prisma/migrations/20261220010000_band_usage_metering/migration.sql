CREATE TABLE "UsageEvent" (
    "id" TEXT PRIMARY KEY,
    "artistId" TEXT NOT NULL REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "kind" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL CHECK ("quantity" >= 0),
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT NOT NULL
);

CREATE UNIQUE INDEX "UsageEvent_idempotencyKey_key" ON "UsageEvent"("idempotencyKey");
CREATE INDEX "UsageEvent_artistId_occurredAt_id_idx" ON "UsageEvent"("artistId", "occurredAt", "id");

CREATE TABLE "ArtistPlan" (
    "artistId" TEXT PRIMARY KEY REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "plan" TEXT NOT NULL DEFAULT 'pilot',
    "limits" JSONB NOT NULL DEFAULT '{}'
);

-- Protect the journal while retaining the existing band deletion lifecycle.
CREATE FUNCTION prevent_usage_event_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "Artist" WHERE id = OLD."artistId") THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Usage events are append-only';
END;
$$;

CREATE TRIGGER usage_event_append_only BEFORE UPDATE OR DELETE ON "UsageEvent"
FOR EACH ROW EXECUTE FUNCTION prevent_usage_event_mutation();

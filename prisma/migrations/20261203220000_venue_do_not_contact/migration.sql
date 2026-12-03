-- Per-band venue do-not-contact flag (additive; existing venues stay contactable).
ALTER TABLE "Venue" ADD COLUMN "doNotContact" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Venue" ADD COLUMN "doNotContactReason" VARCHAR(300);
ALTER TABLE "Venue" ADD COLUMN "doNotContactAt" TIMESTAMP(3);

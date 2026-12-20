-- Per-band kill switches on ArtistPlan. Additive only; existing rows stay enabled.
ALTER TABLE "ArtistPlan" ADD COLUMN "aiDisabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ArtistPlan" ADD COLUMN "jobsPaused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ArtistPlan" ADD COLUMN "integrationsPaused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ArtistPlan" ADD COLUMN "killSwitchReason" TEXT;
ALTER TABLE "ArtistPlan" ADD COLUMN "killSwitchUpdatedAt" TIMESTAMP(3);

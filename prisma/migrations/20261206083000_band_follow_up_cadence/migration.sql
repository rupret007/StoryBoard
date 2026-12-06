-- Per-band campaign follow-up cadence. Defaults stay 7 then 14 days; still at most two follow-ups.
ALTER TABLE "Artist"
    ADD COLUMN "followUpFirstDays" INTEGER NOT NULL DEFAULT 7,
    ADD COLUMN "followUpSecondDays" INTEGER NOT NULL DEFAULT 14;

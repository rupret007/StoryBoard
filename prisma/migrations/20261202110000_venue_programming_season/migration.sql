-- Pattern adapted from MioPalco (MIT) — reimplemented, no code copied.
ALTER TABLE "Venue"
    ADD COLUMN "programmingMonths" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    ADD COLUMN "seasonNotes" TEXT,
    ADD COLUMN "nextContactAt" TIMESTAMP(3),
    ADD COLUMN "nextContactNote" TEXT;

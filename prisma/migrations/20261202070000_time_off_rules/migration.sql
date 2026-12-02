CREATE TYPE "TimeOffFrequency" AS ENUM ('weekly', 'monthly');

CREATE TABLE "MemberUnavailabilityRule" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "bandMemberId" TEXT NOT NULL,
    "frequency" "TimeOffFrequency" NOT NULL,
    "weekday" INTEGER,
    "dayOfMonth" INTEGER,
    "startsOn" DATE NOT NULL,
    "untilOn" DATE,
    "note" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MemberUnavailabilityRule_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MemberUnavailabilityRule_frequency_check" CHECK (
        ("frequency" = 'weekly' AND "weekday" IS NOT NULL AND "weekday" BETWEEN 0 AND 6 AND "dayOfMonth" IS NULL)
        OR ("frequency" = 'monthly' AND "dayOfMonth" IS NOT NULL AND "dayOfMonth" BETWEEN 1 AND 31 AND "weekday" IS NULL)
    ),
    CONSTRAINT "MemberUnavailabilityRule_dates_check" CHECK ("untilOn" IS NULL OR "untilOn" >= "startsOn"),
    CONSTRAINT "MemberUnavailabilityRule_artistId_fkey" FOREIGN KEY ("artistId")
        REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MemberUnavailabilityRule_bandMemberId_artistId_fkey" FOREIGN KEY ("bandMemberId", "artistId")
        REFERENCES "BandMember"("id", "artistId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "MemberUnavailabilityRule_artistId_bandMemberId_idx"
    ON "MemberUnavailabilityRule"("artistId", "bandMemberId");

CREATE UNIQUE INDEX "BandMember_id_artistId_key" ON "BandMember"("id", "artistId");

CREATE TABLE "MemberUnavailability" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "bandMemberId" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "note" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MemberUnavailability_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MemberUnavailability_date_range_check" CHECK ("endsOn" - "startsOn" BETWEEN 0 AND 365),
    CONSTRAINT "MemberUnavailability_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MemberUnavailability_bandMemberId_artistId_fkey" FOREIGN KEY ("bandMemberId", "artistId") REFERENCES "BandMember"("id", "artistId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "MemberUnavailability_artistId_startsOn_idx" ON "MemberUnavailability"("artistId", "startsOn");

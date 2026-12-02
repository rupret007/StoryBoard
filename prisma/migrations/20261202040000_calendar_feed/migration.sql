CREATE TABLE "CalendarFeedToken" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "CalendarFeedToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CalendarFeedToken_tokenHash_key" ON "CalendarFeedToken"("tokenHash");
CREATE INDEX "CalendarFeedToken_operatorId_artistId_idx" ON "CalendarFeedToken"("operatorId", "artistId");
-- Preserve revoked history while enforcing one active credential per operator and band.
CREATE UNIQUE INDEX "CalendarFeedToken_one_active" ON "CalendarFeedToken"("operatorId", "artistId") WHERE "revokedAt" IS NULL;

ALTER TABLE "CalendarFeedToken" ADD CONSTRAINT "CalendarFeedToken_operatorId_fkey"
    FOREIGN KEY ("operatorId") REFERENCES "Operator"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CalendarFeedToken" ADD CONSTRAINT "CalendarFeedToken_artistId_fkey"
    FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

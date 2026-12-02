CREATE TYPE "MemberLedgerKind" AS ENUM ('payment', 'reimbursement', 'advance', 'adjustment');

-- Also created by the member time-off migration; IF NOT EXISTS keeps either merge order safe.
CREATE UNIQUE INDEX IF NOT EXISTS "BandMember_id_artistId_key" ON "BandMember"("id", "artistId");

CREATE TABLE "MemberLedgerEntry" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "bandMemberId" TEXT NOT NULL,
    "kind" "MemberLedgerKind" NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "occurredOn" DATE NOT NULL,
    "note" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdByOperatorId" TEXT,

    CONSTRAINT "MemberLedgerEntry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MemberLedgerEntry_amount_by_kind_check" CHECK (
        ("kind" = 'adjustment' AND "amountMinor" <> 0) OR ("kind" <> 'adjustment' AND "amountMinor" > 0)
    ),
    CONSTRAINT "MemberLedgerEntry_artistId_fkey" FOREIGN KEY ("artistId")
        REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MemberLedgerEntry_bandMemberId_artistId_fkey" FOREIGN KEY ("bandMemberId", "artistId")
        REFERENCES "BandMember"("id", "artistId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "MemberLedgerEntry_artistId_bandMemberId_occurredOn_idx"
    ON "MemberLedgerEntry"("artistId", "bandMemberId", "occurredOn");

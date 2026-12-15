-- CreateEnum
CREATE TYPE "NetworkConnectionKind" AS ENUM ('band', 'promoter', 'venue_staff', 'scene');

-- CreateEnum
CREATE TYPE "NetworkConnectionStatus" AS ENUM ('suggested', 'active', 'archived');

-- CreateEnum
CREATE TYPE "NetworkAsk" AS ENUM ('hello', 'co_bill', 'show_trade', 'opener', 'feature');

-- CreateEnum
CREATE TYPE "NetworkTouchKind" AS ENUM ('starter_drafted', 'nudge_drafted', 'reply_logged', 'met_in_person', 'played_together', 'note');

-- CreateEnum
CREATE TYPE "NetworkLedgerDirection" AS ENUM ('we_owe', 'they_owe');

-- CreateTable
CREATE TABLE "NetworkConnection" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "kind" "NetworkConnectionKind" NOT NULL,
    "status" "NetworkConnectionStatus" NOT NULL DEFAULT 'active',
    "name" VARCHAR(120) NOT NULL,
    "nameKey" VARCHAR(120) NOT NULL,
    "sceneRole" VARCHAR(40),
    "contactId" TEXT,
    "homeCity" VARCHAR(120),
    "genres" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reach" INTEGER,
    "link" VARCHAR(500),
    "introducedById" TEXT,
    "introducedByNote" VARCHAR(200),
    "notes" VARCHAR(1000),
    "sourceMetadata" JSONB,
    "doNotContact" BOOLEAN NOT NULL DEFAULT false,
    "doNotContactReason" VARCHAR(300),
    "doNotContactAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NetworkConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NetworkConnectionVenue" (
    "connectionId" TEXT NOT NULL,
    "venueId" TEXT NOT NULL,
    "relation" VARCHAR(20) NOT NULL,
    "lastSeenOn" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NetworkConnectionVenue_pkey" PRIMARY KEY ("connectionId","venueId")
);

-- CreateTable
CREATE TABLE "NetworkTouch" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "kind" "NetworkTouchKind" NOT NULL,
    "ask" "NetworkAsk",
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "summary" VARCHAR(500) NOT NULL,
    "approvalRequestId" TEXT,
    "createdByOperatorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NetworkTouch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NetworkLedgerEntry" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "direction" "NetworkLedgerDirection" NOT NULL,
    "what" VARCHAR(200) NOT NULL,
    "openedOn" DATE NOT NULL,
    "settledOn" DATE,
    "createdByOperatorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NetworkLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NetworkConnection_artistId_status_updatedAt_idx" ON "NetworkConnection"("artistId", "status", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "NetworkConnection_artistId_kind_nameKey_key" ON "NetworkConnection"("artistId", "kind", "nameKey");

-- CreateIndex
CREATE INDEX "NetworkConnectionVenue_venueId_idx" ON "NetworkConnectionVenue"("venueId");

-- CreateIndex
CREATE UNIQUE INDEX "NetworkTouch_approvalRequestId_key" ON "NetworkTouch"("approvalRequestId");

-- CreateIndex
CREATE INDEX "NetworkTouch_artistId_connectionId_occurredAt_idx" ON "NetworkTouch"("artistId", "connectionId", "occurredAt");

-- CreateIndex
CREATE INDEX "NetworkLedgerEntry_artistId_connectionId_settledOn_idx" ON "NetworkLedgerEntry"("artistId", "connectionId", "settledOn");

-- AddForeignKey
ALTER TABLE "NetworkConnection" ADD CONSTRAINT "NetworkConnection_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkConnection" ADD CONSTRAINT "NetworkConnection_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkConnection" ADD CONSTRAINT "NetworkConnection_introducedById_fkey" FOREIGN KEY ("introducedById") REFERENCES "NetworkConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkConnectionVenue" ADD CONSTRAINT "NetworkConnectionVenue_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "NetworkConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkConnectionVenue" ADD CONSTRAINT "NetworkConnectionVenue_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkTouch" ADD CONSTRAINT "NetworkTouch_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkTouch" ADD CONSTRAINT "NetworkTouch_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "NetworkConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkTouch" ADD CONSTRAINT "NetworkTouch_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkLedgerEntry" ADD CONSTRAINT "NetworkLedgerEntry_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkLedgerEntry" ADD CONSTRAINT "NetworkLedgerEntry_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "NetworkConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

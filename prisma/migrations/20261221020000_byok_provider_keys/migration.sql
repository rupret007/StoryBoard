-- CreateTable
CREATE TABLE "BandLlmCredential" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "encryptedPayload" TEXT NOT NULL,
    "suffix" VARCHAR(4) NOT NULL,
    "checkedAt" TIMESTAMP(3),
    "checkStatus" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BandLlmCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BandLlmPolicy" (
    "artistId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "BandLlmPolicy_pkey" PRIMARY KEY ("artistId")
);

-- CreateTable
CREATE TABLE "BandLlmRoute" (
    "artistId" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,

    CONSTRAINT "BandLlmRoute_pkey" PRIMARY KEY ("artistId","task")
);

-- CreateTable
CREATE TABLE "BandLlmCooldown" (
    "artistId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BandLlmCooldown_pkey" PRIMARY KEY ("artistId","provider")
);

-- CreateTable
CREATE TABLE "BandLlmReceipt" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BandLlmReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BandLlmCredential_artistId_provider_key" ON "BandLlmCredential"("artistId", "provider");

-- CreateIndex
CREATE INDEX "BandLlmReceipt_artistId_createdAt_idx" ON "BandLlmReceipt"("artistId", "createdAt");

-- AddForeignKey
ALTER TABLE "BandLlmCredential" ADD CONSTRAINT "BandLlmCredential_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandLlmPolicy" ADD CONSTRAINT "BandLlmPolicy_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandLlmRoute" ADD CONSTRAINT "BandLlmRoute_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandLlmCooldown" ADD CONSTRAINT "BandLlmCooldown_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BandLlmReceipt" ADD CONSTRAINT "BandLlmReceipt_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

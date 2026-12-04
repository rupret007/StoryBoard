-- CreateEnum
CREATE TYPE "TodayFeedbackState" AS ENUM ('done', 'snoozed', 'never');

-- CreateTable
CREATE TABLE "ManagerTodayFeedback" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "itemKey" VARCHAR(200) NOT NULL,
    "state" "TodayFeedbackState" NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "hideUntil" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ManagerTodayFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ManagerTodayFeedback_artistId_itemKey_key" ON "ManagerTodayFeedback"("artistId", "itemKey");

-- AddForeignKey
ALTER TABLE "ManagerTodayFeedback" ADD CONSTRAINT "ManagerTodayFeedback_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Additive only: a new enum value and a new table. No existing column is dropped or altered.
ALTER TYPE "InviteDeliveryChannel" ADD VALUE IF NOT EXISTS 'system_mail';

CREATE TABLE "NotificationPreference" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "productUpdates" BOOLEAN NOT NULL DEFAULT true,
    "weeklyDigest" BOOLEAN NOT NULL DEFAULT true,
    "unsubscribeTokenHash" TEXT NOT NULL,
    "tokenVersion" INTEGER NOT NULL DEFAULT 1,
    "unsubscribedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "NotificationPreference_operatorId_fkey" FOREIGN KEY ("operatorId")
        REFERENCES "Operator"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "NotificationPreference_operatorId_key" ON "NotificationPreference"("operatorId");
CREATE UNIQUE INDEX "NotificationPreference_unsubscribeTokenHash_key" ON "NotificationPreference"("unsubscribeTokenHash");

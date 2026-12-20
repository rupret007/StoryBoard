ALTER TABLE "ArtistPlan"
  ADD COLUMN "stripeCustomerId" TEXT,
  ADD COLUMN "stripeSubscriptionId" TEXT,
  ADD COLUMN "stripePriceId" TEXT,
  ADD COLUMN "billingStatus" TEXT NOT NULL DEFAULT 'waitlist_beta',
  ADD COLUMN "currentPeriodEnd" TIMESTAMP(3),
  ADD COLUMN "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "ArtistPlan_stripeCustomerId_key" ON "ArtistPlan"("stripeCustomerId");
CREATE UNIQUE INDEX "ArtistPlan_stripeSubscriptionId_key" ON "ArtistPlan"("stripeSubscriptionId");

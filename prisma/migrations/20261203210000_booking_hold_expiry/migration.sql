-- Tentative holds: the last day a hold stands (additive, nullable).
ALTER TABLE "BookingOpportunity" ADD COLUMN "holdExpiresOn" DATE;

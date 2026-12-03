-- Follow-up cadence: how many follow-ups went out and when the last one did.
ALTER TABLE "BookingCampaignRecipient"
    ADD COLUMN "followUpCount" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "lastFollowUpAt" TIMESTAMP(3);

-- A user-reported send is separate from provider delivery evidence.
ALTER TABLE "BookingCampaignRecipient" ADD COLUMN "manualSendReportedAt" TIMESTAMP(3);

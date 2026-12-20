-- Token-health reads for stored integration credentials. Additive only.
ALTER TABLE "IntegrationConnection" ADD COLUMN "healthStatus" TEXT;
ALTER TABLE "IntegrationConnection" ADD COLUMN "healthCheckedAt" TIMESTAMP(3);
ALTER TABLE "IntegrationConnection" ADD COLUMN "healthDetail" TEXT;

CREATE INDEX "IntegrationConnection_status_provider_idx" ON "IntegrationConnection"("status", "provider");

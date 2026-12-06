-- Prisma @updatedAt supplies the timestamp on write. The leftover
-- CURRENT_TIMESTAMP default came from adding a NOT NULL column to existing
-- rows and would hide a missing updatedAt on raw inserts.
ALTER TABLE "SocialMediaAsset"
ALTER COLUMN "updatedAt" DROP DEFAULT;

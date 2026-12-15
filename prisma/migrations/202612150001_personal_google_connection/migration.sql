CREATE TABLE "PersonalGoogleConnection" (
  "artistId" TEXT NOT NULL REFERENCES "Artist"("id") ON DELETE CASCADE,
  "operatorId" TEXT NOT NULL REFERENCES "Operator"("id") ON DELETE CASCADE,
  "accountLabel" TEXT,
  "status" TEXT NOT NULL,
  "scopes" TEXT[] NOT NULL,
  "encryptedSecrets" JSONB NOT NULL,
  "useForSending" BOOLEAN NOT NULL DEFAULT true,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("artistId", "operatorId")
);

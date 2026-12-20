CREATE TABLE "waitlist_cohorts" (
    "id" TEXT PRIMARY KEY,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "cohort_invite_codes" (
    "id" TEXT PRIMARY KEY,
    "codeHash" TEXT NOT NULL,
    "maxUses" INTEGER NOT NULL DEFAULT 1,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cohortId" TEXT NOT NULL REFERENCES "waitlist_cohorts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "waitlistSignupId" TEXT REFERENCES "waitlist_signups"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "cohort_invite_codes_usage_check" CHECK ("maxUses" > 0 AND "usedCount" BETWEEN 0 AND "maxUses")
);

CREATE UNIQUE INDEX "cohort_invite_codes_codeHash_key" ON "cohort_invite_codes"("codeHash");
CREATE INDEX "cohort_invite_codes_cohortId_idx" ON "cohort_invite_codes"("cohortId");
CREATE INDEX "cohort_invite_codes_waitlistSignupId_idx" ON "cohort_invite_codes"("waitlistSignupId");

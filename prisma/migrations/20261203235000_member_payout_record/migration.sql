-- Per-member payout record on a settlement split (additive, nullable). Record only; no money movement.
CREATE TYPE "MemberPayoutMethod" AS ENUM ('cash', 'bank_transfer', 'payment_app', 'check', 'other');
ALTER TABLE "MemberSplit" ADD COLUMN "paidMethod" "MemberPayoutMethod";
ALTER TABLE "MemberSplit" ADD COLUMN "paidNote" VARCHAR(200);
ALTER TABLE "MemberSplit" ADD COLUMN "paidByOperatorId" TEXT;

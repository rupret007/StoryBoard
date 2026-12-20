import type { Prisma } from "../generated/prisma/client";

type Usage = {
  artistId: string;
  kind: "ai_tokens" | "draft_created" | "approval_executed" | "active_member";
  feature: string;
  quantity: number;
  idempotencyKey: string;
  occurredAt?: Date;
};

/** Claim once in the same transaction as the work or counter increment. */
export async function appendUsage(tx: Prisma.TransactionClient, event: Usage) {
  const result = await tx.usageEvent.createMany({
    data: { ...event, idempotencyKey: JSON.stringify([event.artistId, event.kind, event.feature, event.idempotencyKey]) },
    skipDuplicates: true
  });
  return result.count === 1;
}

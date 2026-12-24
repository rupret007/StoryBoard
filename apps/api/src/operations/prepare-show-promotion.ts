import type { ApprovalsService } from "../approvals/approvals.service";
import type { AuditService } from "../audit/audit.service";
import type { PrismaService } from "../prisma/prisma.service";

export async function prepareShowPromotionIfReady(
  prisma: PrismaService,
  approvals: ApprovalsService | undefined,
  audit: AuditService,
  artistId: string,
  eventId: string | null | undefined,
  actorId: string | null | undefined,
  actorEmail: string | null | undefined
) {
  if (!approvals || !eventId || !actorId || !actorEmail) return;
  try {
    const { ShowPromotionService } = await import("./show-promotion.service");
    await new ShowPromotionService(prisma, approvals, audit).prepareIfReady(
      artistId, eventId, { id: actorId, email: actorEmail, name: null }
    );
  } catch {
    // The show stays saved. Promote this show can still request approval.
  }
}

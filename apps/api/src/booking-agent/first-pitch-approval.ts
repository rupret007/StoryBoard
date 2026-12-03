import type { ApprovalsService } from "../approvals/approvals.service";
import type { RequestOperator } from "../auth/request-operator";
import type { BookingAgentAction, Prisma } from "../generated/prisma/client";
import type { GmailDraft } from "../integrations/adapters/adapter.types";

export async function requestFirstPitchApproval(tx: Prisma.TransactionClient, approvals: ApprovalsService,
  action: BookingAgentAction, prospectId: string, contactId: string, message: GmailDraft, day: string, actor?: RequestOperator) {
  const { artistId } = action;
  const name = `Agent batch ${day}`;
  // One recipient per approval gives the reviewer a separate decision for each pitch.
  const campaign = await tx.bookingCampaign.create({
    data: {
      artistId, name, status: "active", deliveryMode: "draft_only",
      subjectTemplate: message.subject, bodyTemplate: action.body,
      recipients: { create: { prospectId, contactId, status: "approval_requested" } }
    },
    include: { recipients: { select: { id: true } } }
  });
  const recipientId = campaign.recipients[0]!.id;
  // The Approvals UI can review this immediately. A2 does not enqueue provider notifications.
  const [approval] = await approvals.createMany(artistId, [{
    title: `Draft pitch — ${name}`, actionType: "outbound_email_batch",
    proposedBy: actor?.email ?? "Booking agent", actorOperatorId: actor?.id ?? null,
    payload: { drafts: [{ message }],
      ...((message.body !== action.body || message.headers) && { bookingAgentCompliance: true }),
      campaign: {
      campaignId: campaign.id, deliveryMode: "draft_only",
      recipients: [{
        recipientId,
        followUpDueAt: new Date(action.createdAt.getTime() + campaign.defaultFollowUpDays * 86_400_000).toISOString()
      }]
    } }
  }], { tx });
  if (!approval) throw new Error("Campaign approval could not be prepared");
  await tx.bookingCampaign.update({ where: { artistId, id: campaign.id }, data: { approvalRequestId: approval.id } });
  await tx.bookingCampaignDelivery.create({ data: { artistId, approvalId: approval.id, recipientId } });
  return recipientId;
}

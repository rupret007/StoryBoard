import { isBookingOptedOut, type BookingAgentSettings } from "@storyboard/shared";
import type { BookingAgentAction, Prisma } from "../generated/prisma/client";
import { pitchProspectInclude } from "./first-pitch";

export function followUpHistory(tx: Prisma.TransactionClient, artistId: string, venueKey?: string) {
  return tx.bookingAgentAction.findMany({
    where: { artistId, ...(venueKey ? { venueKey } : {}),
      kind: { in: ["first_pitch", "follow_up"] } },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
  });
}

export async function dueFollowUp(tx: Prisma.TransactionClient, first: BookingAgentAction,
  history: BookingAgentAction[], settings: BookingAgentSettings, now: Date, claimId?: string) {
  const { artistId, venueKey, targetEmail, providerThreadId } = first;
  const followUps = history.filter((action) => action.kind === "follow_up" && action.id !== claimId);
  const active = followUps.filter((action) => action.status !== "blocked");
  const followUpsSent = active.length;
  const spacing = settings.followUpDays[followUpsSent];
  if (followUpsSent >= settings.maxFollowUps || spacing === undefined) return;
  const latest = active[0] ?? first;
  const receipt = latest.status === "approval_requested" && latest.recipientId
    ? await tx.bookingCampaignDelivery.findFirst({
      where: { artistId, recipientId: latest.recipientId, status: "drafted", approval: { artistId },
        recipient: { campaign: { artistId, deliveryMode: "draft_only" }, prospect: { artistId } } },
      select: { updatedAt: true }
    }) : null;
  if (latest.status !== "sent" && latest.status !== "drafted" && !receipt) return;
  const lastSentAt = receipt?.updatedAt ?? latest.updatedAt;
  if (now.getTime() - lastSentAt.getTime() < spacing * 86_400_000) return;
  const idempotencyKey = `follow_up:${venueKey}:${followUpsSent + 1}`;
  if (followUps.some((action) => action.idempotencyKey === idempotencyKey)) return;
  const threads = history.flatMap((action) => action.providerThreadId ? [action.providerThreadId] : []);
  const autoReplies = ["auto_reply", "out_of_office"] as const;
  const cutoff = new Date(now.getTime() - 3 * 86_400_000);
  const [reply, prospect, optOutHistory] = await Promise.all([
    tx.bookingAgentReply.findFirst({ where: { artistId, OR: [
      { action: { artistId, OR: [{ venueKey }, { targetEmail }] } },
      { threadId: { in: threads } }
    ], AND: [{ OR: [
      { classification: { notIn: [...autoReplies, "bounce_soft", "unknown_empty"] } },
      { classification: { in: [...autoReplies] }, OR: [
        { receivedAt: { gt: cutoff } }, { receivedAt: null, createdAt: { gt: cutoff } }
      ] }
    ] }] }, select: { id: true } }),
    tx.bookingProspect.findFirst({
      where: { artistId, id: first.prospectId ?? "", status: { in: ["qualified", "converted"] },
        contact: { artistId }, AND: [
          { OR: [{ venueId: null }, { venue: { artistId } }] },
          { OR: [{ opportunityId: null }, { opportunity: { artistId, stage: { notIn: ["confirmed", "closed"] } } }] }
        ],
        campaignRecipients: { none: { campaign: { artistId }, status: { in: ["replied", "declined", "booked"] } } }
      }, include: pitchProspectInclude
    }),
    // A corrected manual suppression must not restart a sequence stopped after its first pitch.
    tx.auditEvent.findMany({ where: { artistId, aggregateType: "booking_agent", action: "opt_out_added",
      createdAt: { gte: first.createdAt } }, select: { metadata: true } })
  ]);
  if (reply || !prospect || (venueKey !== prospect.id && venueKey !== prospect.venueId) ||
    prospect.contact?.email?.trim().toLowerCase() !== targetEmail) return;
  if (optOutHistory.some(({ metadata }) => metadata && typeof metadata === "object" && !Array.isArray(metadata) &&
    (metadata.kind === "email" || metadata.kind === "domain") && typeof metadata.value === "string" &&
    isBookingOptedOut(targetEmail, [{ kind: metadata.kind, value: metadata.value }]))) return;
  return { prospect, followUpsSent, lastSentAt, idempotencyKey, threadId: latest.providerThreadId ?? providerThreadId };
}

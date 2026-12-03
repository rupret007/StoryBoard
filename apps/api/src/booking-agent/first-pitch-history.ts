import { instantToDateTimeLocal, outboundEmailBatchPayloadSchema } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import type { PitchIdentity } from "./first-pitch";

export function localDay(now: Date, zone: string) {
  const local = instantToDateTimeLocal(now, zone);
  if (!local.ok) throw new Error(local.message);
  return local.value.slice(0, 10);
}

export async function countReservedSends(tx: Prisma.TransactionClient, artistId: string, now: Date, zone: string, excludeId?: string) {
  const day = localDay(now, zone);
  // Read a bounded UTC range, then match calendar dates in the artist's zone.
  const midnight = Date.parse(day + "T00:00:00Z");
  const rows = await tx.bookingAgentAction.findMany({
    where: {
      artistId, ...(excludeId ? { id: { not: excludeId } } : {}),
      OR: [{ status: { in: ["sent", "send_uncertain"] } }, { status: { in: ["planned", "bounced"] }, decision: "send" }],
      updatedAt: { gte: new Date(midnight - 86_400_000), lt: new Date(midnight + 2 * 86_400_000) }
    }, select: { updatedAt: true }
  });
  return rows.filter((row) => localDay(row.updatedAt, zone) === day).length;
}

export async function firstPitchHistory(tx: Prisma.TransactionClient, artistId: string): Promise<PitchIdentity[]> {
  const deliveries = {
    artistId, approval: { artistId },
    status: { in: ["drafted", "sent", "sending", "unknown"] }
  } satisfies Prisma.BookingCampaignDeliveryWhereInput;
  const [actions, recipients] = await Promise.all([
    tx.bookingAgentAction.findMany({
      where: { artistId, kind: "first_pitch", status: { not: "blocked" } },
      select: { venueKey: true, targetEmail: true, prospectId: true }
    }),
    tx.bookingCampaignRecipient.findMany({
      where: {
        campaign: { artistId }, prospect: { artistId },
        AND: [
          { OR: [{ contactId: null }, { contact: { artistId } }] },
          { OR: [{ status: { in: ["drafted", "sent", "replied", "declined", "booked"] } }, { deliveries: { some: deliveries } }] }
        ]
      },
      select: {
        id: true, prospectId: true, prospect: { select: { venueId: true } },
        contact: { select: { email: true } },
        deliveries: { where: deliveries, select: { approval: { select: { payload: true } } } }
      }
    })
  ]);
  const history: PitchIdentity[] = [];
  const add = (email: string, venueId: string, prospectId: string | null) => {
    history.push({ email, venueId });
    if (prospectId && prospectId !== venueId) history.push({ email, venueId: prospectId });
  };
  for (const row of actions) add(row.targetEmail, row.venueKey, row.prospectId);
  for (const row of recipients) {
    const venueId = row.prospect.venueId ?? row.prospectId;
    add(row.contact?.email ?? "", venueId, row.prospectId);
    for (const delivery of row.deliveries) {
      const payload = outboundEmailBatchPayloadSchema.safeParse(delivery.approval.payload);
      if (!payload.success) continue;
      const index = payload.data.campaign?.recipients.findIndex((recipient) => recipient.recipientId === row.id) ?? -1;
      const email = payload.data.drafts[index]?.message.to;
      if (email) add(email, venueId, row.prospectId);
    }
  }
  return history;
}

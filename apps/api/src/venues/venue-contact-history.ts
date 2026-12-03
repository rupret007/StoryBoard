// Pattern adapted from MioPalco (MIT) — reimplemented, no code copied.
import { isValidIanaTimeZone } from "@storyboard/shared";
import type { PrismaClient } from "../generated/prisma/client";

export async function venueTimeZone(db: PrismaClient, artistId: string) {
  const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
  return settings?.timezone && isValidIanaTimeZone(settings.timezone) ? settings.timezone : "UTC";
}

export async function venueContactHistory(db: PrismaClient, artistId: string, venueIds: string[]) {
  const latest = new Map<string, Date>();
  const record = (venueId: string | null | undefined, date: Date | null) => {
    if (venueId && date && date.getTime() > (latest.get(venueId)?.getTime() ?? -Infinity)) latest.set(venueId, date);
  };
  const [opportunities, prospects, deliveries, agentSends] = await Promise.all([
    db.bookingOpportunity.findMany({ where: { artistId, venueId: { in: venueIds } }, select: { id: true, venueId: true } }),
    db.bookingProspect.findMany({ where: { artistId, venueId: { in: venueIds } }, select: { id: true, venueId: true } }),
    db.bookingCampaignDelivery.findMany({
      where: { artistId, status: "sent", recipient: { campaign: { artistId }, prospect: { artistId }, OR: [
        { prospect: { artistId, venueId: { in: venueIds } } },
        { opportunity: { artistId, venueId: { in: venueIds } } }
      ] } },
      select: { sentAt: true, recipient: { select: {
        prospect: { select: { venueId: true } },
        opportunity: { select: { artistId: true, venueId: true } }
      } } }
    }),
    db.bookingAgentAction.findMany({
      where: { artistId, status: "sent", kind: { in: ["first_pitch", "follow_up"] }, venueKey: { in: venueIds } },
      select: { venueKey: true, updatedAt: true }
    })
  ]);
  const venueByOpportunity = new Map(opportunities.map(({ id, venueId }) => [id, venueId]));
  if (venueByOpportunity.size) {
    const outreach = await db.auditEvent.findMany({
      where: { artistId, aggregateType: "BookingOpportunity", aggregateId: { in: [...venueByOpportunity.keys()] }, OR: [
        { action: "booking.created", metadata: { path: ["stage"], equals: "outreach" } },
        { action: "booking.stage_changed", metadata: { path: ["to"], equals: "outreach" } }
      ] },
      select: { aggregateId: true, createdAt: true }
    });
    for (const { aggregateId, createdAt } of outreach) record(venueByOpportunity.get(aggregateId), createdAt);
  }
  for (const { sentAt, recipient } of deliveries) {
    record(recipient.prospect.venueId, sentAt);
    if (recipient.opportunity?.artistId === artistId) record(recipient.opportunity.venueId, sentAt);
  }
  for (const send of agentSends) record(send.venueKey, send.updatedAt);
  if (prospects.length) {
    const venueByProspect = new Map(prospects.map(({ id, venueId }) => [id, venueId]));
    const sends = await db.bookingAgentAction.findMany({
      where: { artistId, status: "sent", kind: { in: ["first_pitch", "follow_up"] }, venueKey: { in: [...venueByProspect.keys()] } },
      select: { venueKey: true, updatedAt: true }
    });
    for (const send of sends) record(venueByProspect.get(send.venueKey), send.updatedAt);
  }
  return latest;
}

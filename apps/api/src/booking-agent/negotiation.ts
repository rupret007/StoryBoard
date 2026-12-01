import { dateTimeLocalToIso, evaluateBookingAgentDates, instantToDateTimeLocal, type BookingAgentSettings } from "@storyboard/shared";
import type { BookingAgentAction, BookingAgentReply, Prisma } from "../generated/prisma/client";

export const replyDates = (reply: BookingAgentReply) => Array.isArray(reply.extractedDates)
  ? reply.extractedDates.filter((date): date is string => typeof date === "string") : [];
const activeStatuses = ["hold", "confirmed"] as const;
const utcDay = (date: Date | null | undefined) => date?.toISOString().slice(0, 10);
const dateInZone = (date: Date, timeZone: string) => {
  const local = instantToDateTimeLocal(date, timeZone);
  return local.ok ? local.value.slice(0, 10) : utcDay(date)!;
};

export async function occupiedDates(tx: Prisma.TransactionClient, artistId: string, zone: string, excludeOpportunity?: string) {
  const [events, opportunities] = await Promise.all([
    tx.bandEvent.findMany({
      where: { artistId, status: { in: [...activeStatuses] }, startsAt: { not: null },
        ...(excludeOpportunity ? { OR: [{ opportunityId: null }, { opportunityId: { not: excludeOpportunity } }] } : {}) },
      select: { startsAt: true, endsAt: true, timezone: true }
    }),
    tx.bookingOpportunity.findMany({
      where: { artistId, stage: { in: [...activeStatuses] }, targetDate: { not: null },
        ...(excludeOpportunity ? { id: { not: excludeOpportunity } } : {}) },
      select: { targetDate: true }
    })
  ]);
  return [
    ...events.flatMap(({ startsAt, endsAt, timezone }) => {
      if (!startsAt) return [];
      const range = (tz: string) => ({ start: dateInZone(startsAt, tz), end: endsAt ? dateInZone(endsAt, tz) : undefined });
      // Opportunity confirmations historically stored date-only values at UTC midnight.
      if (!timezone && !endsAt && startsAt.toISOString().endsWith("T00:00:00.000Z")) return [range("UTC")];
      return timezone ? [range(timezone), range(zone)] : [range("UTC"), range(zone)];
    }),
    ...opportunities.flatMap(({ targetDate }) => targetDate ? [{ start: utcDay(targetDate)!, end: undefined }] : [])
  ];
}

export async function bookingContext(tx: Prisma.TransactionClient, action: BookingAgentAction) {
  const { artistId, prospectId, recipientId, venueKey } = action;
  const prospect = prospectId && await tx.bookingProspect.findFirst({
    where: { artistId, id: prospectId, contact: { artistId }, AND: [
      { OR: [{ venueId: null }, { venue: { artistId } }] },
      { OR: [{ marketSprintId: null }, { marketSprint: { artistId } }] }
    ] },
    include: { contact: { select: { email: true } }, marketSprint: { select: {
      targetDateWindowStart: true, targetDateWindowEnd: true
    } } }
  });
  if (!prospect || (prospect.venueId ?? prospect.id) !== venueKey ||
    prospect.contact?.email?.trim().toLowerCase() !== action.targetEmail) return null;
  const recipient = recipientId && await tx.bookingCampaignRecipient.findFirst({
    where: { id: recipientId, prospectId: prospect.id, prospect: { artistId }, campaign: { artistId } },
    include: { campaign: { select: { dateWindowStart: true, dateWindowEnd: true } } }
  });
  if (recipientId && !recipient) return null;
  const opportunityId = (recipient && recipient.opportunityId) || prospect.opportunityId;
  const opportunity = opportunityId ? await tx.bookingOpportunity.findFirst({
    where: { id: opportunityId, artistId, venueId: prospect.venueId, OR: [{ event: null }, { event: { artistId } }] },
    include: { event: { select: { id: true } }, deals: {
      where: { artistId, status: { in: ["draft", "proposed", "negotiating"] } }, select: { id: true }, take: 1
    } }
  }) : null;
  if (opportunityId && !opportunity) return null;
  const sprint = prospect.marketSprint;
  return { prospect, opportunity, window: {
    start: utcDay((recipient && recipient.campaign.dateWindowStart) || sprint?.targetDateWindowStart),
    end: utcDay((recipient && recipient.campaign.dateWindowEnd) || sprint?.targetDateWindowEnd)
  } };
}

export async function pendingTerms(tx: Prisma.TransactionClient, action: BookingAgentAction,
  opportunity: NonNullable<Awaited<ReturnType<typeof bookingContext>>>["opportunity"]) {
  if (opportunity?.paymentTerms || opportunity?.negotiationConditions || opportunity?.depositDueAt || opportunity?.deals.length) return true;
  const escalations = await tx.bookingAgentReply.findMany({
    where: { artistId: action.artistId, action: { artistId: action.artistId, venueKey: action.venueKey },
      escalationReason: { in: ["money_or_contract", "fee_unknown", "minimum_fee"] } },
    select: { id: true }
  });
  return escalations.length > 0 && Boolean(await tx.task.findFirst({ where: {
    artistId: action.artistId, status: { not: "done" }, sourceKey: { in: escalations.map(({ id }) => `booking_agent_reply:${id}`) }
  }, select: { id: true } }));
}

export async function prepareDateReply(tx: Prisma.TransactionClient, reply: BookingAgentReply,
  action: BookingAgentAction, settings: BookingAgentSettings, now: Date) {
  const context = await bookingContext(tx, action);
  if (!context || context.prospect.status === "disqualified") return { reason: "target_changed" } as const;
  const { opportunity, window } = context;
  if (await pendingTerms(tx, action, opportunity)) return { reason: "money_or_contract" } as const;
  if (reply.classification !== "offered_date" || !replyDates(reply).length) return { reason: reply.classification } as const;
  if (opportunity && (["hold", "confirmed", "closed"].includes(opportunity.stage) || opportunity.event)) {
    return { reason: "opportunity_already_advanced" } as const;
  }
  const feeMinor = opportunity?.proposedFeeMinor ?? undefined;
  if (feeMinor !== undefined && feeMinor < (settings.minFeeMinor ?? 0)) return { reason: "minimum_fee" } as const;
  const occupied = await occupiedDates(tx, action.artistId, settings.timeZone);
  const { acceptable: [date], proposal } = evaluateBookingAgentDates({
    settings, now, occupied, offeredDates: replyDates(reply), window, feeMinor
  });
  if (date && feeMinor === undefined) return { reason: "fee_unknown" } as const;
  const proposedDate = date ?? proposal[0];
  if (!proposedDate) return { reason: "no_acceptable_dates" } as const;
  const startsAt = date ? dateTimeLocalToIso(`${date}T12:00`, settings.timeZone) : null;
  if (startsAt && !startsAt.ok) return { reason: "invalid_hold_date" } as const;
  return {
    body: date ? `We can hold ${date}. Please confirm.` : `Would any of these dates work for you? ${proposal.join(", ")}.`,
    proposal: { date: proposedDate, ...(feeMinor !== undefined ? { feeMinor } : {}) },
    hold: date && startsAt?.ok && opportunity ? { date, startsAt: startsAt.value, opportunity } : null
  };
}

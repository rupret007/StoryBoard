import { BadRequestException } from "@nestjs/common";
import { isBookingOptedOut, venueDoNotContactRefusal } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";

type Db = Prisma.TransactionClient;
type Outcome = "Nothing was prepared." | "Nothing was sent.";

const present = (value: string | null | undefined): value is string => typeof value === "string" && value.length > 0;

/** This band's venues among `venueIds` that are marked do not contact, as id → name. */
export async function doNotContactVenues(db: Db, artistId: string, venueIds: readonly (string | null | undefined)[]) {
  const ids = [...new Set(venueIds.filter(present))];
  if (!ids.length) return new Map<string, string>();
  const rows = await db.venue.findMany({
    where: { artistId, id: { in: ids }, doNotContact: true },
    select: { id: true, name: true }
  });
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Every venue a campaign recipient points at: its prospect, its contact, and either linked booking. */
export async function recipientVenueIds(db: Db, artistId: string, recipientIds: readonly string[]) {
  const ids = [...new Set(recipientIds)];
  if (!ids.length) return new Map<string, string[]>();
  const rows = await db.bookingCampaignRecipient.findMany({
    where: { id: { in: ids }, campaign: { artistId } },
    select: {
      id: true,
      prospect: { select: { artistId: true, venueId: true, opportunity: { select: { artistId: true, venueId: true } } } },
      contact: { select: { artistId: true, venueId: true } },
      opportunity: { select: { artistId: true, venueId: true } }
    }
  });
  return new Map(rows.map((row) => [
    row.id,
    [row.prospect, row.contact, row.opportunity, row.prospect.opportunity]
      .flatMap((link) => (link?.artistId === artistId && present(link.venueId) ? [link.venueId] : []))
  ]));
}

/** Recipient id → venue name, for recipients whose venue is marked do not contact. */
export async function doNotContactRecipients(db: Db, artistId: string, recipientIds: readonly string[]) {
  const venues = await recipientVenueIds(db, artistId, recipientIds);
  const blocked = await doNotContactVenues(db, artistId, [...venues.values()].flat());
  const result = new Map<string, string>();
  for (const [recipientId, venueIds] of venues) {
    const hit = venueIds.find((venueId) => blocked.has(venueId));
    if (hit) result.set(recipientId, blocked.get(hit)!);
  }
  return result;
}

/** Refuse before anything is drafted when any of these venues is marked do not contact. */
export async function assertVenuesContactable(
  db: Db, artistId: string, venueIds: readonly (string | null | undefined)[], outcome: Outcome = "Nothing was prepared."
) {
  const blocked = await doNotContactVenues(db, artistId, venueIds);
  if (blocked.size) throw new BadRequestException(venueDoNotContactRefusal([...blocked.values()], outcome));
}

/** Refuse when any of these campaign recipients belongs to a do-not-contact venue. */
export async function assertRecipientsContactable(
  db: Db, artistId: string, recipientIds: readonly string[], outcome: Outcome = "Nothing was prepared."
) {
  const blocked = await doNotContactRecipients(db, artistId, recipientIds);
  if (blocked.size) throw new BadRequestException(venueDoNotContactRefusal([...blocked.values()], outcome));
}

/** Refuse when any address is on this band's booking opt-out list. Addresses are not echoed. */
export async function assertNotOptedOut(db: Db, artistId: string, emails: readonly string[], outcome: Outcome) {
  if (!emails.length) return;
  const optOuts = await db.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } });
  const count = emails.filter((email) => isBookingOptedOut(email, optOuts)).length;
  if (count) {
    throw new BadRequestException(
      `${count === 1 ? "One recipient has" : `${count} recipients have`} opted out of booking email. ${outcome}`
    );
  }
}

type OutboundContext = {
  drafts: { venueId?: string; message: { to: string } }[];
  campaign?: { recipients: { recipientId: string }[] } | undefined;
  followUp?: { recipients: { recipientId: string }[] } | undefined;
};

/**
 * Execute-time recheck for every outbound booking email, read in the claim's
 * own transaction before any provider call. A venue marked do not contact, an
 * address that opted out, or a booking that has since closed, after the
 * approval was prepared stops the whole approval; it stays unclaimed and
 * nothing is sent or drafted.
 */
export async function assertOutboundStillContactable(
  tx: Db,
  artistId: string,
  approval: { opportunityId: string | null; payload: unknown },
  outbound: OutboundContext
) {
  const payload = approval.payload && typeof approval.payload === "object" ? approval.payload as Record<string, unknown> : {};
  const replyId = typeof payload.bookingReplyId === "string" ? payload.bookingReplyId : null;
  const reply = replyId
    ? await tx.bookingReply.findFirst({ where: { id: replyId, artistId }, select: { recipientId: true, opportunityId: true } })
    : null;
  const recipientIds = [
    ...(outbound.campaign?.recipients ?? []),
    ...(outbound.followUp?.recipients ?? []),
    ...(reply ? [{ recipientId: reply.recipientId }] : [])
  ].map((row) => row.recipientId);
  const recipientRows = recipientIds.length
    ? await tx.bookingCampaignRecipient.findMany({
        where: { id: { in: recipientIds }, campaign: { artistId } },
        select: { opportunityId: true, prospect: { select: { opportunityId: true } } }
      })
    : [];
  const opportunityIds = [
    approval.opportunityId,
    reply?.opportunityId,
    ...recipientRows.map((row) => row.opportunityId ?? row.prospect.opportunityId)
  ].filter(present);
  const opportunities = opportunityIds.length
    ? await tx.bookingOpportunity.findMany({
        where: { artistId, id: { in: opportunityIds } },
        select: { venueId: true, stage: true }
      })
    : [];
  if (opportunities.some((row) => row.stage === "closed")) {
    throw new BadRequestException("This booking is closed. Nothing was sent.");
  }
  const recipientVenues = await recipientVenueIds(tx, artistId, recipientIds);
  const blocked = await doNotContactVenues(tx, artistId, [
    ...outbound.drafts.map((draft) => draft.venueId),
    ...opportunities.map((row) => row.venueId),
    ...[...recipientVenues.values()].flat()
  ]);
  if (blocked.size) throw new BadRequestException(venueDoNotContactRefusal([...blocked.values()], "Nothing was sent."));
  await assertNotOptedOut(tx, artistId, outbound.drafts.map((draft) => draft.message.to), "Nothing was sent.");
}

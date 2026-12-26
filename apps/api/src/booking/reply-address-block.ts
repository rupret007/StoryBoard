import { cancelCampaignFollowUps } from "./cancel-follow-ups";
import { normalizeBookingAddress } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { BookingOptOutKind, BookingOptOutSource } from "../generated/prisma/enums";

/**
 * One rule for a reply that asks not to be contacted, on Gmail and on a logged
 * call or text: the address goes on the opt-out list. A hard bounce uses the
 * same write with a different source. Nothing is sent.
 */
export async function blockReplyAddress(
  tx: Prisma.TransactionClient,
  artistId: string,
  input: { email: string; bookingReplyId: string; source: typeof BookingOptOutSource.reply | typeof BookingOptOutSource.bounce; actorLabel: string; actorOperatorId: string | null }
) {
  const value = normalizeBookingAddress(input.email);
  if (!value) return null;
  const entry = { artistId, kind: BookingOptOutKind.email, value };
  const row = await tx.bookingOptOut.upsert({
    where: { artistId_kind_value: entry },
    create: {
      ...entry,
      source: input.source,
      reason: input.source === BookingOptOutSource.bounce ? "Hard bounce on a campaign pitch" : "Asked not to be contacted in a reply"
    },
    update: {}
  });
  await cancelCampaignFollowUps(tx, artistId, { optOut: entry, reason: "opted_out" }, input);
  await tx.auditEvent.create({
    data: {
      artistId, aggregateType: "BookingOptOut", aggregateId: row.id, action: "booking_reply.address_blocked",
      actorLabel: input.actorLabel, actorOperatorId: input.actorOperatorId,
      metadata: { bookingReplyId: input.bookingReplyId, source: input.source }
    }
  });
  return row;
}

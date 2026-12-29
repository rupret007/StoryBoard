import { bookingStageNextAction, describeBookingTarget, opsWorkspaceHref, scrubCopiedField, selectOpenBookingWork } from "@storyboard/shared";
import type { BookingOpportunity } from "@/lib/types";
import { bookingStageLabel } from "@/lib/booking-stage-labels";

/** Fields already on a booking card. Ids, emails, and phone numbers stay off the clipboard. */
export type DealSummaryCopyInput = {
  title?: string | null;
  stage?: string | null;
  event?: BookingOpportunity["event"];
  campaignRecipients?: BookingOpportunity["campaignRecipients"];
  targetDate?: string | Date | null;
  proposedFeeMinor?: number | null;
  proposedCurrency?: string | null;
  negotiationConditions?: string | null;
  venue?: { name?: string | null; city?: string | null } | null;
};

export function bookingStatusLabel({ stage, event }: Pick<DealSummaryCopyInput, "stage" | "event">) {
  if (stage === "confirmed" && event?.status && event.status !== "confirmed") {
    return event.status === "hold" ? "On hold" : event.status.charAt(0).toUpperCase() + event.status.slice(1);
  }
  return bookingStageLabel(stage);
}

/** The booking list is newest first. A date-only confirmation has no gig start time yet. */
export function latestBookedShow(bookings: BookingOpportunity[]) {
  return bookings.find((row) => row.stage === "confirmed" && row.event?.id &&
    (!row.event.status || row.event.status === "confirmed") &&
    describeBookingTarget({ stage: row.stage, targetDate: row.targetDate }).timing !== "past");
}

/** The room a venue asked the band to come back to. The shared open-work list leaves it out. */
export function parkedBooking(bookings: BookingOpportunity[]) {
  return bookings.find(({ stage }) => stage === "nurture");
}

/** Open work first, then the booked show, then a room parked under Maybe later. */
export function leadBooking(bookings: BookingOpportunity[]) {
  return selectOpenBookingWork(bookings) ?? latestBookedShow(bookings) ?? parkedBooking(bookings);
}

export function bookingActionLink(booking: DealSummaryCopyInput & { id: string; stage: string }, canManage: boolean) {
  const { stage } = booking;
  if (stage === "confirmed" && booking.event) {
    const href = opsWorkspaceHref({ tab: "events", eventId: booking.event.id, focus: "details" });
    return { href, detail: null, label: bookingStatusLabel(booking) === bookingStageLabel(stage) ? "Check show details in Shows" : "View show in Shows" };
  }
  const { href } = bookingStageNextAction(stage);
  const recipient = booking.campaignRecipients?.[0];
  // A stage alone is no guarantee that Campaigns or Replies contains this pitch.
  const manualPitch = !recipient && (stage === "outreach" || stage === "conversation");
  // The next contact date is kept on a saved venue. Without one, Venues has nothing for this room.
  const unsavedRoom = stage === "nurture" && !booking.venue;
  if (href === "/booking" || stage === "offer" || manualPitch || unsavedRoom) {
    const id = encodeURIComponent(booking.id);
    return {
      href: `/booking?opportunity=${id}#opportunity-${id}`,
      detail: stage === "offer" ? null : dealNextStep(stage, canManage),
      label: stage === "offer" ? "Review offer" : stage === "hold" && canManage ? "Review and confirm show" : "View booking"
    };
  }
  return {
    href: stage === "outreach" && recipient ? `/booking?tab=campaigns#campaign-recipient-${encodeURIComponent(recipient.id)}` : href,
    detail: null,
    label: dealNextStep(stage, canManage, recipient).replace(/\.$/, "")
  };
}

export function dealNextStep(stage: string | null | undefined, canManage: boolean, recipient?: { id: string }): string {
  switch (stage) {
    case "hold":
      return canManage
        ? "You can record the confirmed show once the venue agrees to the date and terms."
        : "An owner or member can record the show once the venue agrees to the date and terms.";
    case "offer": return "Review terms with the venue before confirming.";
    case "conversation": return "Check for replies.";
    case "outreach": return recipient ? "Check the pitch in Campaigns." : "Check for a reply from the venue.";
    case "nurture": return "Check when the venue wants to hear from you again.";
    case "confirmed": return "Check show details in Shows.";
    case "closed": return "No further action needed.";
    default: return canManage
      ? "Mark this as Pitched after you contact the venue."
      : "An owner or member can mark this as Pitched after contacting the venue.";
  }
}

function termsLine(fee: number | null | undefined, currency: string | null | undefined): string | null {
  if (typeof fee !== "number" || !Number.isFinite(fee)) return null;
  const code = typeof currency === "string" && /^[A-Za-z]{3}$/.test(currency) ? currency.toUpperCase() : "USD";
  const sign = fee < 0 ? "-" : "";
  return `${sign}${code} ${(Math.abs(fee) / 100).toFixed(2)}`;
}

/**
 * Plain text for one deal card. Title, venue, UTC target date, terms, stage, and next step.
 * Nothing is sent.
 */
export function formatDealSummaryCopyText(
  deal: DealSummaryCopyInput | null | undefined,
  options: { canManage?: boolean; now?: Date } = {}
): string {
  const now = options.now ?? new Date();
  const stage = typeof deal?.stage === "string" && deal.stage.trim() ? deal.stage.trim() : "target";
  const title = scrubCopiedField(deal?.title) || "Deal";
  const venueName = scrubCopiedField(deal?.venue?.name);
  const city = scrubCopiedField(deal?.venue?.city);
  const venue = [venueName, city].filter(Boolean).join(" · ") || "No venue";
  const target = describeBookingTarget({ targetDate: deal?.targetDate ?? null, stage, now });
  const when = `${target.label}${target.note ? ` - ${target.note}` : ""}`;
  const terms = termsLine(deal?.proposedFeeMinor, deal?.proposedCurrency);
  const conditions = scrubCopiedField(deal?.negotiationConditions);
  const next = scrubCopiedField(dealNextStep(stage, options.canManage === true, deal?.campaignRecipients?.[0]));
  const lines = [
    "Deal summary",
    `Title: ${title}`,
    `Venue: ${venue}`,
    when,
    `Stage: ${bookingStatusLabel({ stage, event: deal?.event })}`,
    ...(terms ? [`Terms: ${terms}`] : []),
    ...(conditions ? [`Conditions: ${conditions}`] : []),
    `Next: ${next}`
  ];
  return lines.join("\n");
}

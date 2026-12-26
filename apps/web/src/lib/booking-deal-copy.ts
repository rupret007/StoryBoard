import { describeBookingTarget, scrubCopiedField } from "@storyboard/shared";
import { bookingStageLabel } from "@/lib/booking-stage-labels";

/** Fields already on a booking card. Ids, emails, and phone numbers stay off the clipboard. */
export type DealSummaryCopyInput = {
  title?: string | null;
  stage?: string | null;
  targetDate?: string | Date | null;
  proposedFeeMinor?: number | null;
  proposedCurrency?: string | null;
  negotiationConditions?: string | null;
  venue?: { name?: string | null; city?: string | null } | null;
};

/** A next step outside the booking card. Holds and new leads are reviewed on the card itself. */
export function dealWorkspaceLink(stage: string, eventId?: string) {
  switch (stage) {
    case "outreach":
    case "conversation":
    case "offer": return { href: "/booking?tab=replies", label: "Open replies" };
    case "nurture": return { href: "/venues", label: "Open venues" };
    case "confirmed": return eventId
      ? { href: `/operations/events/${encodeURIComponent(eventId)}`, label: "Open show" }
      : { href: "/operations", label: "Open Shows" };
    default: return null;
  }
}

export function dealNextStep(stage: string | null | undefined, canManage: boolean): string {
  if (stage === "hold") {
    return canManage
      ? "Once the venue agrees to the date and terms, record the confirmed show."
      : "An owner or member can record the show once the venue agrees to the date and terms.";
  }
  switch (stage) {
    case "outreach": return "Check for a reply from the venue.";
    case "conversation": return "Read the venue’s latest reply.";
    case "nurture": return "Follow up on the date the venue suggested.";
    case "offer": return "Review terms with the band before you answer the offer.";
    case "confirmed": return "Check the show details in Shows.";
    case "closed": return "No follow-up needed.";
    default: return canManage
      ? "Once you contact the venue, mark this as pitched."
      : "An owner or member can mark this as pitched after contacting the venue.";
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
  const next = scrubCopiedField(dealNextStep(stage, options.canManage === true));
  const lines = [
    "Deal summary",
    `Title: ${title}`,
    `Venue: ${venue}`,
    when,
    `Stage: ${bookingStageLabel(stage)}`,
    ...(terms ? [`Terms: ${terms}`] : []),
    ...(conditions ? [`Conditions: ${conditions}`] : []),
    `Next: ${next}`
  ];
  return lines.join("\n");
}

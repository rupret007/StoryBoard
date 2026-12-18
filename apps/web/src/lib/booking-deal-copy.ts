import { bookingStageNextAction, describeBookingTarget, scrubCopiedField } from "@storyboard/shared";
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

/** The next step shown on the card. Hold cards use the confirm-here sentence. */
export function dealNextStep(stage: string | null | undefined, canManage: boolean): string {
  if (stage === "hold") {
    return canManage
      ? "Once the venue agrees to the date and terms, record the confirmed show here."
      : "An owner or member can record the show once the venue agrees to the date and terms.";
  }
  return bookingStageNextAction(stage ?? "").nextAction;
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
  const when = `${target.label}${target.note ? ` — ${target.note}` : ""}`;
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

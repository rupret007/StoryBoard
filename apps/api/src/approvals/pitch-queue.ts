import { outboundEmailBatchPayloadSchema, type VenueFitScore } from "@storyboard/shared";
import { loadOutcomeLearning } from "../booking/outcome-learning";
import type { PrismaClient } from "../generated/prisma/client";
import { venueTimeZone } from "../venues/venue-contact-history";
import { scoreRecordedVenueFit, venueFitFields, venueFitProfileSelect } from "../venues/venue-fit-data";
import type { ApprovalLifecycleItem } from "./approval-lifecycle";

const pitchActionTypes = ["outbound_email_batch", "outbound_email_send_batch"];

type PitchFit = {
  score: number | null;
  venueCount: number;
  scoredVenueCount: number;
  reasons: string[];
};

function pitchPayload({ actionType, payload, campaignId }: Pick<ApprovalLifecycleItem, "actionType" | "payload" | "campaignId">) {
  if (!pitchActionTypes.includes(actionType) || !payload || typeof payload !== "object") return null;
  const fromCommand = "proposedInCommand" in payload && payload.proposedInCommand === true;
  if (!campaignId && !fromCommand) return null;
  const parsed = outboundEmailBatchPayloadSchema.safeParse(payload);
  if (!parsed.success || parsed.data.followUp || parsed.data.bookingReplyId) return null;
  if (parsed.data.campaign) return parsed.data.campaign.campaignId === campaignId ? parsed.data : null;
  return fromCommand ? parsed.data : null;
}

function summarizeFit(venueIds: (string | null)[], venueFits: ReadonlyMap<string, { name: string; fit: VenueFitScore }>): PitchFit {
  const linkedIds = [...new Set(venueIds.filter((id) => id !== null))];
  const venueCount = linkedIds.length + venueIds.filter((id) => id === null).length;
  const linked = linkedIds.flatMap((id) => {
    const venue = venueFits.get(id);
    return venue ? [venue] : [];
  });
  const scores = linked.flatMap(({ name, fit }) => fit.score === null ? [] : [{ name, score: fit.score,
    reasons: fit.factors.filter((factor) => factor.known).sort((a, b) => b.max - a.max).map(({ reason }) => reason) }]);
  const scoredVenueCount = scores.length;
  if (!scoredVenueCount) return { score: null, venueCount, scoredVenueCount,
    reasons: [linked.length ? `Too little information to score the ${venueCount === 1 ? "venue" : "venues"}` : "No venue is linked to this pitch"] };

  const score = Math.round(scores.reduce((total, item) => total + item.score, 0) / scoredVenueCount);
  const reasons = venueCount === 1 ? scores[0]!.reasons.slice(0, 3) : scores.slice(0, 3).map(({ name, reasons }) => `${name} · ${reasons[0]}`);
  return { score, venueCount, scoredVenueCount, reasons };
}

/** Rank pitches across pages while keeping the rest of the work queue in its usual order. */
export async function rankPendingPitches(
  db: PrismaClient,
  artistId: string,
  pending: ApprovalLifecycleItem[],
  observedAt: Date,
  loadPending: (ids: string[]) => Promise<ApprovalLifecycleItem[]>
): Promise<(ApprovalLifecycleItem & { pitchFit?: PitchFit })[]> {
  const pitchSlots = pending.filter((item) => pitchPayload(item));
  if (!pitchSlots.length) return pending;

  const rows = await db.approvalRequest.findMany({
    where: {
      artistId, status: { in: ["proposed", "pending"] }, actionType: { in: pitchActionTypes },
      OR: [{ bookingCampaign: { artistId } }, { payload: { path: ["proposedInCommand"], equals: true } }]
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true, actionType: true, payload: true, bookingCampaign: { select: { id: true, artistId: true } },
      campaignDeliveries: {
        where: { artistId, recipient: { campaign: { artistId }, prospect: { artistId } } },
        select: { recipient: { select: {
          id: true, campaignId: true, prospect: { select: { venueId: true } },
          opportunity: { select: { artistId: true, venueId: true } }, contact: { select: { artistId: true, venueId: true } }
        } } }
      }
    }
  });
  const pitches = rows.flatMap(({ id, actionType, payload, bookingCampaign, campaignDeliveries }) => {
    const campaignId = bookingCampaign?.artistId === artistId ? bookingCampaign.id : null;
    const pitch = pitchPayload({ actionType, payload, campaignId });
    if (!pitch) return [];
    if (!pitch.campaign) return [{ id, venueIds: pitch.drafts.map(({ venueId }) => venueId ?? null) }];
    const venueIdsByRecipient = new Map(campaignDeliveries.filter(({ recipient }) => recipient.campaignId === campaignId).map(({ recipient }) => {
      const { prospect, opportunity, contact } = recipient;
      return [recipient.id, prospect.venueId ?? (opportunity?.artistId === artistId ? opportunity.venueId : null) ??
        (contact?.artistId === artistId ? contact.venueId : null)];
    }));
    return [{ id, venueIds: pitch.campaign.recipients.map(({ recipientId }) => venueIdsByRecipient.get(recipientId) ?? null) }];
  });
  const venueIds = [...new Set(pitches.flatMap((pitch) => pitch.venueIds).filter((id) => id !== null))];
  const venueFits = new Map<string, { name: string; fit: VenueFitScore }>();
  if (venueIds.length) {
    const [venues, profile, rules, zone] = await Promise.all([
      db.venue.findMany({ where: { artistId, id: { in: venueIds } }, select: { id: true, name: true, ...venueFitFields(artistId, observedAt) } }),
      db.artistBookingProfile.findUnique({ where: { artistId }, select: venueFitProfileSelect }),
      db.bandBookingRules.findUnique({ where: { artistId }, select: { maxDriveMinutes: true } }),
      venueTimeZone(db, artistId)
    ]);
    const learning = venues.length ? await loadOutcomeLearning(db, artistId, zone) : null;
    for (const { id, name, ...venue } of venues) {
      venueFits.set(id, { name, fit: scoreRecordedVenueFit(venue, profile, rules?.maxDriveMinutes ?? null, learning) });
    }
  }

  // The stable sort breaks score ties with the same timestamp and ID order as the work queue.
  const ranked = pitches.map(({ id, venueIds }) => ({ id, pitchFit: summarizeFit(venueIds, venueFits) }))
    .sort((a, b) => (b.pitchFit.score ?? -1) - (a.pitchFit.score ?? -1));
  const bySlot = new Map(pitches.map(({ id }, index) => [id, ranked[index]!]));
  const selected = pitchSlots.flatMap(({ id }) => {
    const replacement = bySlot.get(id);
    return replacement ? [replacement] : [];
  });
  if (selected.length !== pitchSlots.length) return pending;

  const itemsById = new Map(pending.map((item) => [item.id, item]));
  const missing = selected.map(({ id }) => id).filter((id) => !itemsById.has(id));
  if (missing.length) {
    const replacements = await loadPending(missing);
    // A decision might have arrived after ranking. Keep the original page if it did.
    if (replacements.length !== missing.length) return pending;
    for (const item of replacements) itemsById.set(item.id, item);
  }
  return pending.map((item) => {
    const replacement = bySlot.get(item.id);
    return replacement ? { ...itemsById.get(replacement.id)!, pitchFit: replacement.pitchFit } : item;
  });
}

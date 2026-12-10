import { z } from "zod";
import { MONEY_MINOR_MAX } from "./money";
import { SETTLEMENT_SPLIT_BASIS_POINTS } from "./settlement-splits";

/**
 * Show-night settlement sheet: work the band's gross out from the deal terms.
 * Money is integer minor units (cents) throughout. Nothing here moves money; it
 * records what the night owes so the band can settle up and pay members.
 */
export const SETTLEMENT_DEAL_TYPES = ["guarantee", "door_split", "guarantee_vs_door", "guarantee_plus_door"] as const;
export type SettlementDealType = (typeof SETTLEMENT_DEAL_TYPES)[number];

export const SETTLEMENT_DEAL_TYPE_LABELS: Record<SettlementDealType, string> = {
  guarantee: "Flat guarantee",
  door_split: "Door split",
  guarantee_vs_door: "Guarantee versus door, whichever is more",
  guarantee_plus_door: "Guarantee plus a door split"
};

const usesGuarantee = (type: SettlementDealType) => type !== "door_split";
const usesDoor = (type: SettlementDealType) => type !== "guarantee";

const minor = z.number().int().min(0).max(MONEY_MINOR_MAX);

export const settlementDealSchema = z
  .object({
    type: z.enum(SETTLEMENT_DEAL_TYPES),
    guaranteeMinor: minor.nullable().optional(),
    bonusMinor: minor.nullable().optional(),
    doorGrossMinor: minor.nullable().optional(),
    doorCostsMinor: minor.nullable().optional(),
    doorSplitBasisPoints: z.number().int().min(0).max(SETTLEMENT_SPLIT_BASIS_POINTS).nullable().optional(),
    depositReceivedMinor: minor.nullable().optional()
  })
  .strict()
  .superRefine((deal, ctx) => {
    if (usesGuarantee(deal.type) && deal.guaranteeMinor == null) {
      ctx.addIssue({ code: "custom", path: ["guaranteeMinor"], message: "Enter the guarantee from the deal." });
    }
    if (usesDoor(deal.type) && deal.doorGrossMinor == null) {
      ctx.addIssue({ code: "custom", path: ["doorGrossMinor"], message: "Enter what the door took." });
    }
    if (usesDoor(deal.type) && deal.doorSplitBasisPoints == null) {
      ctx.addIssue({ code: "custom", path: ["doorSplitBasisPoints"], message: "Enter the band's share of the door." });
    }
  });

export type SettlementDeal = z.infer<typeof settlementDealSchema>;

/** The terms an owner confirms on an accepted deal. Show-night door totals are entered separately. */
export const settlementDealMemoSchema = z.object({
  type: z.enum(SETTLEMENT_DEAL_TYPES),
  doorSplitBasisPoints: z.number().int().min(0).max(SETTLEMENT_SPLIT_BASIS_POINTS).nullable(),
  bonusMinor: minor.nullable()
}).strict().superRefine((deal, ctx) => {
  if (usesDoor(deal.type) && deal.doorSplitBasisPoints == null) {
    ctx.addIssue({ code: "custom", path: ["doorSplitBasisPoints"], message: "Enter the band's share of the door." });
  }
  if (!usesDoor(deal.type) && deal.doorSplitBasisPoints != null) {
    ctx.addIssue({ code: "custom", path: ["doorSplitBasisPoints"], message: "A flat guarantee does not have a door share." });
  }
});

export type SettlementDealMemoInput = z.infer<typeof settlementDealMemoSchema>;


const splitSpec = z.object({ bandMemberId: z.string().trim().min(1), basisPoints: z.number().int().min(0).max(SETTLEMENT_SPLIT_BASIS_POINTS) }).strict();

export const settlementSheetSaveSchema = z
  .object({
    currency: z.string().trim().length(3).optional(),
    deal: settlementDealSchema,
    includeRecordedMerch: z.boolean().optional(),
    expectedUpdatedAt: z.iso.datetime({ offset: true }).nullable().optional(),
    /** Omit to use each active member's default split. */
    splits: z.array(splitSpec).max(50).optional(),
    notes: z.string().trim().max(3000).nullable().optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.splits?.length && value.splits.reduce((sum, split) => sum + split.basisPoints, 0) !== SETTLEMENT_SPLIT_BASIS_POINTS) {
      ctx.addIssue({ code: "custom", path: ["splits"], message: "Member split basis points must total 10000." });
    }
  });

export type SettlementSheetSaveInput = z.infer<typeof settlementSheetSaveSchema>;

export type SettlementDealResult =
  | {
      ok: true;
      /** Door take less house costs, never below zero. */
      doorNetMinor: number;
      /** The band's share of the door net, rounded down to the cent. */
      doorShareMinor: number;
      /** What the deal pays the band before expenses and merch. */
      dealGrossMinor: number;
      /** Which side of a versus deal paid out; null for other deals. */
      versusPaid: "guarantee" | "door" | null;
      /** Still to collect on the night after any deposit already received. */
      dueAtShowMinor: number;
      /** A deposit larger than the deal, to sort out with the buyer. */
      depositOverMinor: number;
    }
  | { ok: false; reason: string };

/** Work the band's gross out from deal terms. Pure, integer cents, no rounding up. */
export function settlementDealGross(deal: SettlementDeal): SettlementDealResult {
  const guarantee = usesGuarantee(deal.type) ? deal.guaranteeMinor ?? 0 : 0;
  const doorNetMinor = usesDoor(deal.type) ? Math.max(0, (deal.doorGrossMinor ?? 0) - (deal.doorCostsMinor ?? 0)) : 0;
  const doorShareMinor = usesDoor(deal.type)
    ? Math.floor((doorNetMinor * (deal.doorSplitBasisPoints ?? 0)) / SETTLEMENT_SPLIT_BASIS_POINTS)
    : 0;
  let dealGrossMinor: number;
  let versusPaid: "guarantee" | "door" | null = null;
  switch (deal.type) {
    case "guarantee": dealGrossMinor = guarantee; break;
    case "door_split": dealGrossMinor = doorShareMinor; break;
    case "guarantee_vs_door":
      versusPaid = doorShareMinor > guarantee ? "door" : "guarantee";
      dealGrossMinor = Math.max(guarantee, doorShareMinor);
      break;
    case "guarantee_plus_door": dealGrossMinor = guarantee + doorShareMinor; break;
  }
  dealGrossMinor += deal.bonusMinor ?? 0;
  if (!Number.isSafeInteger(dealGrossMinor) || dealGrossMinor > MONEY_MINOR_MAX) {
    return { ok: false, reason: "The deal total is larger than StoryBoard can record." };
  }
  const deposit = deal.depositReceivedMinor ?? 0;
  return {
    ok: true, doorNetMinor, doorShareMinor, dealGrossMinor, versusPaid,
    dueAtShowMinor: Math.max(0, dealGrossMinor - deposit),
    depositOverMinor: Math.max(0, deposit - dealGrossMinor)
  };
}

export type DefaultSplitMember = { id: string; active: boolean; defaultSplitBasisPoints: number | null };

/** Each active member's default split, only when they add up to exactly 100%. */
export function defaultMemberSplits(members: readonly DefaultSplitMember[]):
  | { ok: true; splits: { bandMemberId: string; basisPoints: number }[] }
  | { ok: false; reason: string } {
  const active = members.filter((member) => member.active);
  const withDefaults = active.filter((member) => (member.defaultSplitBasisPoints ?? 0) > 0);
  if (!withDefaults.length) return { ok: false, reason: "No active member has a default split yet. Choose the splits on this sheet." };
  const total = withDefaults.reduce((sum, member) => sum + (member.defaultSplitBasisPoints ?? 0), 0);
  if (total !== SETTLEMENT_SPLIT_BASIS_POINTS) {
    return { ok: false, reason: `Active members' default splits add up to ${total / 100}%, not 100%. Choose the splits on this sheet.` };
  }
  return { ok: true, splits: withDefaults.map((member) => ({ bandMemberId: member.id, basisPoints: member.defaultSplitBasisPoints! })) };
}

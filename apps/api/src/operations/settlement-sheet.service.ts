import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  MONEY_MINOR_MAX,
  allocateSettlementSplits,
  defaultMemberSplits,
  settlementDealGross,
  settlementDealMemoSchema,
  settlementDealSchema,
  type SettlementDealMemoInput,
  type SettlementDeal,
  type SettlementSheetSaveInput
} from "@storyboard/shared";
import { acceptedDealTotals } from "./accepted-deal-totals";
import type { Prisma } from "../generated/prisma/client";
import { BandEventStatus, DealStatus, SettlementStatus } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";

import { summarizeMerchSales } from "./merch.service";

type Db = Prisma.TransactionClient;
type Actor = { actorLabel: string; actorOperatorId: string };

function prismaErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
}

const DEAL_TERMS_KIND = "settlement_terms_v1";
const DEAL_CHANGED = "The deal terms changed while you were working. Reload the sheet and review them again.";

type DealTermsReview = {
  dealId: string;
  expectedUpdatedAt: string;
  expectedMemoVersion: number | null;
  terms: SettlementDealMemoInput;
};

const showEnded = (event: { status: BandEventStatus; endsAt: Date | null }, now: Date) =>
  event.status === "completed" || (event.status === "confirmed" && Boolean(event.endsAt && event.endsAt < now));

const STALE = "This settlement changed while you were working on it. Reload and try again.";

/**
 * Show-night settlement sheet. Works the band's gross out from the deal terms
 * (guarantee, door split, deposit), takes off this show's recorded expenses,
 * and splits the net across members. It records numbers only: nothing here
 * pays anyone or touches a payment provider.
 */
@Injectable()
export class SettlementSheetService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private db() {
    return this.prisma.client as unknown as Db;
  }

  private acceptedDeals(db: Db, artistId: string, eventId: string) {
    return db.dealOffer.findMany({
      where: { artistId, eventId, status: DealStatus.accepted, event: { artistId, type: "gig" } },
      orderBy: [{ acceptedAt: "desc" }, { id: "asc" }],
      select: {
        id: true, offerAmountMinor: true, currency: true, depositMinor: true, updatedAt: true, terms: true,
        memos: {
          where: { termsSnapshot: { path: ["kind"], equals: DEAL_TERMS_KIND } },
          orderBy: { version: "desc" }, take: 1, select: { version: true, termsSnapshot: true }
        }
      }
    });
  }

  private async showMerch(db: Db, artistId: string, eventId: string, currency: string) {
    const sales = await db.merchSale.findMany({
      where: { artistId, eventId, item: { artistId } },
      select: { itemId: true, quantity: true, unitPriceMinor: true, item: { select: { name: true, variant: true, currency: true } } }
    });
    return sales.some(({ item }) => item.currency.toUpperCase() !== currency)
      ? { grossMinor: 0, currencyMismatch: true }
      : { grossMinor: summarizeMerchSales(sales).grossMinor, currencyMismatch: false };
  }

  /** Preserve the accepted offer and record the owner's reviewed payout terms in its memo history. */
  async saveDealTerms(artistId: string, eventId: string, input: DealTermsReview, actor: Actor) {
    try {
      await this.prisma.client.$transaction(async (tx) => {
        const deals = await this.acceptedDeals(tx, artistId, eventId);
        const event = await tx.bandEvent.findFirst({
          where: { artistId, id: eventId }, select: { currency: true, settlement: { select: { currency: true } } }
        });
        const currency = (event?.settlement?.currency ?? event?.currency ?? "USD").toUpperCase();
        const [deal] = acceptedDealTotals(deals, currency).matching;
        if (!deal || deal.id !== input.dealId) throw new NotFoundException("Accepted deal not found");
        if (deal.updatedAt.toISOString() !== input.expectedUpdatedAt ||
            (deal.memos[0]?.version ?? null) !== input.expectedMemoVersion) throw new ConflictException(DEAL_CHANGED);
        if (input.terms.type !== "door_split" && deal.offerAmountMinor == null) {
          throw new BadRequestException("Record the agreed guarantee on the deal first.");
        }
        const latest = await tx.dealMemo.aggregate({ where: { dealOfferId: deal.id }, _max: { version: true } });
        const version = (latest._max.version ?? 0) + 1;
        await tx.dealMemo.create({ data: {
          dealOfferId: deal.id, version,
          termsSnapshot: { kind: DEAL_TERMS_KIND, reviewedDealUpdatedAt: input.expectedUpdatedAt, payout: input.terms }
        } });
        await this.audit.log({
          artistId, aggregateType: "DealOffer", aggregateId: deal.id, action: "deal.settlement_terms_reviewed",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: { eventId, version }
        }, tx);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      const code = prismaErrorCode(error);
      if (code === "P2034" || code === "P2002") throw new ConflictException(DEAL_CHANGED);
      throw error;
    }
    return this.sheet(artistId, eventId);
  }

  /** Saved settlement figures, with the deal calculation and current expenses for review. */
  async sheet(artistId: string, eventId: string, db: Db = this.db(), now = new Date()) {
    const event = await db.bandEvent.findFirst({
      where: { id: eventId, artistId },
      select: { id: true, title: true, type: true, status: true, startsAt: true, endsAt: true, timezone: true, currency: true, dealType: true, guaranteeMinor: true, bonusMinor: true, doorSplitBasisPoints: true, depositMinor: true, depositReceivedMinor: true, balanceReceivedMinor: true }
    });
    if (!event) throw new NotFoundException("Show not found");
    const [settlement, deals, members, expenses] = await Promise.all([
      db.settlement.findFirst({ where: { artistId, eventId }, include: { splits: true } }),
      this.acceptedDeals(db, artistId, eventId),
      db.bandMember.findMany({ where: { artistId }, select: { id: true, name: true, active: true, defaultSplitBasisPoints: true }, orderBy: [{ name: "asc" }, { id: "asc" }] }),
      db.expense.findMany({
        where: { artistId, eventId },
        select: { id: true, category: true, description: true, amountMinor: true, currency: true },
        orderBy: [{ incurredAt: "asc" }, { id: "asc" }]
      })
    ]);
    const currency = (settlement?.currency ?? event.currency ?? "USD").toUpperCase();
    const { matching, feeMinor, depositMinor, currencyReviewMessage } = acceptedDealTotals(deals, currency);
    const [deal] = matching;
    const sameCurrency = event.currency.toUpperCase() === currency;
    const guaranteeMinor = sameCurrency ? event.guaranteeMinor ?? feeMinor : feeMinor;
    const finalized = settlement?.status === SettlementStatus.finalized ? settlement : null;

    const stamp = deal?.updatedAt.toISOString();
    const lastMemo = deal?.memos[0] ?? null;
    const recorded = lastMemo?.termsSnapshot;
    const versionedTerms = recorded && typeof recorded === "object" && !Array.isArray(recorded) &&
      recorded.reviewedDealUpdatedAt === stamp ? settlementDealMemoSchema.safeParse(recorded.payout) : null;
    const reviewedTerms = versionedTerms?.success ? versionedTerms.data : null;
    const grossNeedsReview = Boolean(deal && !reviewedTerms && (lastMemo || /\b(?:door (?:deal|split|take|gross|share)|(?:vs\.?|versus|of the) door|bonus|ticket split)\b/i.test(deal.terms ?? "")));
    const showHasEnded = showEnded(event, now);

    let terms: SettlementDeal | null = null;
    let termsSource: "saved" | "deal" | "show" | null = null;
    if (settlement?.dealType) {
      terms = {
        type: settlement.dealType,
        guaranteeMinor: settlement.guaranteeMinor,
        ...(settlement.bonusMinor != null && { bonusMinor: settlement.bonusMinor }),
        doorGrossMinor: settlement.doorGrossMinor,
        doorCostsMinor: settlement.doorCostsMinor,
        doorSplitBasisPoints: settlement.doorSplitBasisPoints,
        depositReceivedMinor: settlement.depositReceivedMinor
      };
      termsSource = "saved";
    } else if (!finalized && !grossNeedsReview && !reviewedTerms && event.dealType && sameCurrency) {
      // Expected door sales are a projection. Ask for the actual take at load-out.
      terms = {
        type: event.dealType,
        guaranteeMinor,
        bonusMinor: event.bonusMinor,
        doorSplitBasisPoints: event.doorSplitBasisPoints
      };
      termsSource = event.guaranteeMinor == null && feeMinor != null && event.dealType === "guarantee" ? "deal" : "show";
    } else if (!finalized && !grossNeedsReview) {
      if (reviewedTerms) {
        terms = { ...reviewedTerms, guaranteeMinor: reviewedTerms.type === "door_split" ? null : guaranteeMinor, depositReceivedMinor: null };
        termsSource = "deal";
      } else if (guaranteeMinor != null) {
        terms = { type: "guarantee", guaranteeMinor, depositReceivedMinor: null };
        // Accepting a booking copies the fee onto the show. A different saved guarantee is a show override.
        termsSource = guaranteeMinor === feeMinor ? "deal" : "show";
      }
    }

    if (terms && !finalized && sameCurrency && event.depositReceivedMinor != null) {
      terms.depositReceivedMinor = event.depositReceivedMinor;
    }
    const counted = expenses.filter((row) => row.currency.toUpperCase() === currency);
    const expenseMinor = settlement?.expenseMinor ?? counted.reduce((sum, row) => sum + row.amountMinor, 0);
    const merchAppliedMinor = settlement?.merchAppliedMinor ?? 0;
    const merch = showHasEnded && !finalized ? await this.showMerch(db, artistId, eventId, currency) : { grossMinor: 0, currencyMismatch: false };
    const merchSuggestedMinor = settlement ? 0 : merch.grossMinor;
    const result = terms && settlementDealSchema.safeParse(terms).success ? settlementDealGross(terms) : null;
    const computedGross = result?.ok ? result.dealGrossMinor + (settlement ? merchAppliedMinor : merchSuggestedMinor) : null;
    const grossMinor = settlement?.grossMinor ?? computedGross;
    const netMinor = settlement?.netMinor ?? (grossMinor == null ? null : grossMinor - expenseMinor);

    const defaults = finalized ? null : defaultMemberSplits(members);
    const savedSplits = settlement?.splits ?? [];
    const defaultSpecs = defaults?.ok ? defaults.splits : [];
    const amounts = settlement
      ? savedSplits.map(({ bandMemberId, basisPoints, amountMinor }) => ({ bandMemberId, basisPoints, amountMinor }))
      : netMinor != null && netMinor >= 0
        ? allocateSettlementSplits(netMinor, defaultSpecs)
        : defaultSpecs.map((spec) => ({ ...spec, amountMinor: null }));
    const defaultSplitReason = settlement && defaults?.ok
      ? "Save the sheet to apply the current default member splits."
      : defaults?.ok === false ? defaults.reason : null;
    const names = new Map(members.map((member) => [member.id, member.name]));
    const splits = amounts.map((split) => ({ ...split, name: names.get(split.bandMemberId) ?? "Former member" }));

    return {
      event: { id: event.id, title: event.title, type: event.type, startsAt: event.startsAt?.toISOString() ?? null, timezone: event.timezone },
      settlement: settlement
        ? { id: settlement.id, status: settlement.status, grossMinor: settlement.grossMinor, netMinor: settlement.netMinor, updatedAt: settlement.updatedAt.toISOString() }
        : null,
      currency,
      terms,
      termsSource,
      acceptedDeal: deal ? { id: deal.id, updatedAt: stamp!, memoVersion: lastMemo?.version ?? null, terms: reviewedTerms } : null,
      dealNeedsReview: !finalized && !settlement?.dealType && grossNeedsReview,
      showHasEnded,
      balanceReceivedMinor: sameCurrency ? event.balanceReceivedMinor : null,
      merch,
      merchSuggestedMinor,
      /** The deposit the deal asked for. Only a received deposit counts on the sheet. */
      agreedDepositMinor: sameCurrency ? event.depositMinor ?? depositMinor : depositMinor,
      currencyReviewMessage,
      result,
      merchAppliedMinor,
      expenses: counted,
      otherCurrencyExpenses: expenses.length - counted.length,
      expenseMinor,
      grossMinor,
      netMinor,
      /** A saved settlement whose gross was edited by hand since this sheet was saved. */
      grossEditedByHand: Boolean(!finalized && settlement?.dealType && computedGross != null && settlement.grossMinor !== computedGross),
      splits,
      splitsSource: savedSplits.length ? "saved" as const : !settlement && defaults?.ok ? "defaults" as const : null,
      splitsReason: savedSplits.length ? null : defaultSplitReason,
      members: members.filter((member) => member.active).map(({ id, name, defaultSplitBasisPoints }) => ({ id, name, defaultSplitBasisPoints }))
    };
  }

  /** Save the sheet: create or update this show's draft settlement from the deal terms. */
  async save(artistId: string, eventId: string, input: SettlementSheetSaveInput, actor: Actor) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.prisma.client.$transaction(async (tx) => {
          const saved = await this.saveWithin(tx as unknown as Db, artistId, eventId, input);
          await this.audit.log({
            artistId, aggregateType: "Settlement", aggregateId: saved.id, action: saved.created ? "settlement.sheet_created" : "settlement.sheet_saved",
            actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
            metadata: { eventId, dealType: input.deal.type, grossMinor: saved.grossMinor, expenseMinor: saved.expenseMinor, netMinor: saved.netMinor }
          }, tx);
        }, { isolationLevel: "Serializable" });
        return this.sheet(artistId, eventId);
      } catch (error) {
        const code = prismaErrorCode(error);
        if ((code === "P2034" || code === "P2002") && attempt < 2) continue;
        if (code === "P2034" || code === "P2002") throw new ConflictException(STALE);
        throw error;
      }
    }
  }

  private async saveWithin(tx: Db, artistId: string, eventId: string, input: SettlementSheetSaveInput) {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BandEvent" WHERE id = ${eventId} AND "artistId" = ${artistId} FOR UPDATE`;
    if (!locked.length) throw new NotFoundException("Show not found");
    const existing = await tx.settlement.findFirst({ where: { artistId, eventId }, include: { splits: true } });
    if (existing && existing.status !== SettlementStatus.draft && existing.status !== SettlementStatus.ready) {
      throw new BadRequestException(`This settlement is ${existing.status}. Its sheet can no longer change.`);
    }
    if (input.expectedUpdatedAt !== undefined && (existing?.updatedAt.toISOString() ?? null) !== input.expectedUpdatedAt) {
      throw new ConflictException(STALE);
    }
    const currency = (existing?.currency ?? input.currency ?? "USD").toUpperCase();
    if (existing && input.currency && input.currency.toUpperCase() !== currency) {
      throw new BadRequestException(`This settlement is in ${currency}. Enter the sheet in ${currency}.`);
    }
    const result = settlementDealGross(input.deal);
    if (!result.ok) throw new BadRequestException(result.reason);
    let merchAppliedMinor = existing?.merchAppliedMinor ?? 0;
    if (input.includeRecordedMerch) {
      const event = await tx.bandEvent.findFirstOrThrow({
        where: { id: eventId, artistId }, select: { status: true, endsAt: true }
      });
      if (!showEnded(event, new Date())) throw new BadRequestException("Record merch in the settlement after the show ends.");
      const merch = await this.showMerch(tx, artistId, eventId, currency);
      if (merch.currencyMismatch) throw new ConflictException("Merch sales use a different currency than this settlement.");
      merchAppliedMinor = merch.grossMinor;
    }
    const grossMinor = result.dealGrossMinor + merchAppliedMinor;
    if (!Number.isSafeInteger(grossMinor) || grossMinor > MONEY_MINOR_MAX) throw new BadRequestException("The settlement total is larger than BandDuder can record.");
    const expenses = await tx.expense.aggregate({
      where: { artistId, eventId, currency: { equals: currency, mode: "insensitive" } }, _sum: { amountMinor: true }
    });
    const expenseMinor = expenses._sum.amountMinor ?? 0;
    const netMinor = grossMinor - expenseMinor;
    if (netMinor < 0) throw new BadRequestException("This show's recorded expenses are more than the deal paid. Check the terms and expenses.");

    let specs = input.splits;
    if (!specs) {
      if (existing?.splits.length) specs = existing.splits.map(({ bandMemberId, basisPoints }) => ({ bandMemberId, basisPoints }));
      else {
        const members = await tx.bandMember.findMany({ where: { artistId }, select: { id: true, active: true, defaultSplitBasisPoints: true } });
        const defaults = defaultMemberSplits(members);
        specs = defaults.ok ? defaults.splits : [];
      }
    }
    if (new Set(specs.map((split) => split.bandMemberId)).size !== specs.length) throw new BadRequestException("A member may appear only once in a settlement.");
    if (specs.length) {
      const members = await tx.bandMember.findMany({ where: { artistId, id: { in: specs.map((split) => split.bandMemberId) } }, select: { id: true, active: true } });
      if (members.length !== specs.length) throw new NotFoundException("Member not found");
      if (input.splits && members.some((member) => !member.active)) throw new BadRequestException("Inactive members cannot receive settlement splits.");
    }
    const allocated = allocateSettlementSplits(netMinor, specs);
    const deal = input.deal;
    const uses = { guarantee: deal.type !== "door_split", door: deal.type !== "guarantee" };
    const data = {
      dealType: deal.type,
      guaranteeMinor: uses.guarantee ? deal.guaranteeMinor ?? null : null,
      bonusMinor: deal.bonusMinor ?? null,
      merchAppliedMinor,
      doorGrossMinor: uses.door ? deal.doorGrossMinor ?? null : null,
      doorCostsMinor: uses.door ? deal.doorCostsMinor ?? null : null,
      doorSplitBasisPoints: uses.door ? deal.doorSplitBasisPoints ?? null : null,
      depositReceivedMinor: deal.depositReceivedMinor ?? null,
      grossMinor, expenseMinor, netMinor,
      ...(input.notes !== undefined ? { notes: input.notes } : {})
    };
    if (!existing) {
      const row = await tx.settlement.create({ data: { artistId, eventId, currency, ...data, splits: { create: allocated } } });
      return { ...row, created: true };
    }
    const updated = await tx.settlement.updateMany({
      where: { id: existing.id, artistId, status: { in: [SettlementStatus.draft, SettlementStatus.ready] }, updatedAt: existing.updatedAt },
      data: { ...data, updatedAt: new Date(Math.max(Date.now(), +existing.updatedAt + 1)) }
    });
    if (updated.count !== 1) throw new ConflictException(STALE);
    await tx.memberSplit.deleteMany({ where: { settlementId: existing.id } });
    if (allocated.length) await tx.memberSplit.createMany({ data: allocated.map((split) => ({ settlementId: existing.id, ...split })) });
    const row = await tx.settlement.findUniqueOrThrow({ where: { id: existing.id } });
    return { ...row, created: false };
  }
}

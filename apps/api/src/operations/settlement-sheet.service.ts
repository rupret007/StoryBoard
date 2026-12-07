import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  MONEY_MINOR_MAX,
  allocateSettlementSplits,
  defaultMemberSplits,
  settlementDealGross,
  type SettlementDeal,
  type SettlementSheetSaveInput
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { DealStatus, SettlementStatus } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";

type Db = Prisma.TransactionClient;
type Actor = { actorLabel: string; actorOperatorId: string };

function prismaErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
}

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

  /** Saved settlement figures, with the deal calculation and current expenses for review. */
  async sheet(artistId: string, eventId: string, db: Db = this.db()) {
    const event = await db.bandEvent.findFirst({
      where: { id: eventId, artistId },
      select: { id: true, title: true, type: true, startsAt: true, currency: true, guaranteeMinor: true, depositMinor: true }
    });
    if (!event) throw new NotFoundException("Show not found");
    const [settlement, deal, members, expenses] = await Promise.all([
      db.settlement.findFirst({ where: { artistId, eventId }, include: { splits: true } }),
      db.dealOffer.findFirst({
        where: { artistId, eventId, status: DealStatus.accepted },
        orderBy: [{ acceptedAt: "desc" }, { id: "asc" }],
        select: { id: true, title: true, offerAmountMinor: true, currency: true, depositMinor: true }
      }),
      db.bandMember.findMany({ where: { artistId }, select: { id: true, name: true, active: true, defaultSplitBasisPoints: true }, orderBy: [{ name: "asc" }, { id: "asc" }] }),
      db.expense.findMany({
        where: { artistId, eventId },
        select: { id: true, category: true, description: true, amountMinor: true, currency: true },
        orderBy: [{ incurredAt: "asc" }, { id: "asc" }]
      })
    ]);
    const currency = (settlement?.currency ?? deal?.currency ?? event.currency ?? "USD").toUpperCase();
    const finalized = settlement?.status === SettlementStatus.finalized ? settlement : null;

    let terms: SettlementDeal | null = null;
    let termsSource: "saved" | "deal" | "show" | null = null;
    if (settlement?.dealType) {
      terms = {
        type: settlement.dealType,
        guaranteeMinor: settlement.guaranteeMinor,
        doorGrossMinor: settlement.doorGrossMinor,
        doorCostsMinor: settlement.doorCostsMinor,
        doorSplitBasisPoints: settlement.doorSplitBasisPoints,
        depositReceivedMinor: settlement.depositReceivedMinor
      };
      termsSource = "saved";
    } else if (!finalized && deal?.offerAmountMinor != null && deal.currency.toUpperCase() === currency) {
      terms = { type: "guarantee", guaranteeMinor: deal.offerAmountMinor, depositReceivedMinor: null };
      termsSource = "deal";
    } else if (!finalized && event.guaranteeMinor != null) {
      terms = { type: "guarantee", guaranteeMinor: event.guaranteeMinor, depositReceivedMinor: null };
      termsSource = "show";
    }

    const counted = expenses.filter((row) => row.currency.toUpperCase() === currency);
    const expenseMinor = settlement?.expenseMinor ?? counted.reduce((sum, row) => sum + row.amountMinor, 0);
    const merchAppliedMinor = settlement?.merchAppliedMinor ?? 0;
    const result = terms ? settlementDealGross(terms) : null;
    const computedGross = result?.ok ? result.dealGrossMinor + merchAppliedMinor : null;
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
      event: { id: event.id, title: event.title, type: event.type, startsAt: event.startsAt?.toISOString() ?? null },
      settlement: settlement
        ? { id: settlement.id, status: settlement.status, grossMinor: settlement.grossMinor, netMinor: settlement.netMinor, updatedAt: settlement.updatedAt.toISOString() }
        : null,
      currency,
      terms,
      termsSource,
      /** The deposit the deal asked for. Only a received deposit counts on the sheet. */
      agreedDepositMinor: deal?.depositMinor ?? event.depositMinor ?? null,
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
    const currency = (existing?.currency ?? input.currency ?? "USD").toUpperCase();
    if (existing && input.currency && input.currency.toUpperCase() !== currency) {
      throw new BadRequestException(`This settlement is in ${currency}. Enter the sheet in ${currency}.`);
    }
    const result = settlementDealGross(input.deal);
    if (!result.ok) throw new BadRequestException(result.reason);
    const merchAppliedMinor = existing?.merchAppliedMinor ?? 0;
    const grossMinor = result.dealGrossMinor + merchAppliedMinor;
    if (!Number.isSafeInteger(grossMinor) || grossMinor > MONEY_MINOR_MAX) throw new BadRequestException("The settlement total is larger than StoryBoard can record.");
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
      data
    });
    if (updated.count !== 1) throw new ConflictException(STALE);
    await tx.memberSplit.deleteMany({ where: { settlementId: existing.id } });
    if (allocated.length) await tx.memberSplit.createMany({ data: allocated.map((split) => ({ settlementId: existing.id, ...split })) });
    const row = await tx.settlement.findUniqueOrThrow({ where: { id: existing.id } });
    return { ...row, created: false };
  }
}

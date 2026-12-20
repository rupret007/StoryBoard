import { requireFeature } from "../plan/entitlements";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { bandToday, isValidIanaTimeZone, memberPayoutDateProblem, type MemberPayoutRecordInput } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { SettlementStatus } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { eventLocalDate } from "../operations/member-unavailability";
import { PrismaService } from "../prisma/prisma.service";

type Db = Prisma.TransactionClient;
type Actor = { actorLabel: string; actorOperatorId: string };

const DEFAULT_ZONE = "America/Chicago";
const PAID_LIMIT = 50;
const day = (date: Date) => date.toISOString().slice(0, 10);

function prismaErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
}

/**
 * Per-member payout record for finalized settlements. Marking a share paid
 * records that the band paid that member, how and when. Nothing here moves
 * money or calls a payment provider; the ledger reads these records.
 */
@Injectable()
export class MemberPayoutsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private async bandZone(db: Db, artistId: string) {
    const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
    const zone = settings?.timezone?.trim();
    return zone && isValidIanaTimeZone(zone) ? zone : DEFAULT_ZONE;
  }

  /** What each member is still owed from finalized shows, and recent payouts. */
  async list(artistId: string, now = new Date(), settlementId?: string) {
    const db = this.prisma.client as unknown as Db;
    const [zone, splits] = await Promise.all([this.bandZone(db, artistId), db.memberSplit.findMany({
      where: {
        ...(settlementId && { settlementId }),
        amountMinor: { gt: 0 },
        bandMember: { artistId },
        settlement: { artistId, event: { artistId }, status: SettlementStatus.finalized, finalizedAt: { not: null } }
      },
      select: {
        settlementId: true, bandMemberId: true, amountMinor: true, paidAt: true, paidMethod: true, paidNote: true,
        bandMember: { select: { name: true } },
        settlement: { select: { currency: true, finalizedAt: true, event: { select: { title: true, startsAt: true, timezone: true } } } }
      },
      orderBy: [{ settlement: { finalizedAt: "asc" } }, { id: "asc" }]
    })]);
    const row = (split: (typeof splits)[number]) => ({
      settlementId: split.settlementId,
      bandMemberId: split.bandMemberId,
      memberName: split.bandMember.name,
      show: split.settlement.event.title,
      showDate: eventLocalDate(split.settlement.event),
      finalizedOn: split.settlement.finalizedAt ? bandToday(split.settlement.finalizedAt, zone) : null,
      currency: split.settlement.currency.toUpperCase(),
      amountMinor: split.amountMinor,
      paidOn: split.paidAt ? day(split.paidAt) : null,
      method: split.paidMethod,
      note: split.paidNote
    });
    const owed = splits.filter((split) => !split.paidAt).map(row);
    const paid = splits.filter((split) => split.paidAt)
      .sort((a, b) => b.paidAt!.getTime() - a.paidAt!.getTime())
      .slice(0, settlementId ? undefined : PAID_LIMIT).map(row);
    const totals = new Map<string, { bandMemberId: string; memberName: string; currency: string; owedMinor: number }>();
    for (const item of owed) {
      const key = `${item.bandMemberId}:${item.currency}`;
      const total = totals.get(key) ?? { bandMemberId: item.bandMemberId, memberName: item.memberName, currency: item.currency, owedMinor: 0 };
      total.owedMinor += item.amountMinor;
      totals.set(key, total);
    }
    return {
      today: bandToday(now, zone),
      owed,
      paid,
      owedByMember: [...totals.values()].sort((a, b) => a.memberName.localeCompare(b.memberName) || a.currency.localeCompare(b.currency))
    };
  }

  private async lockSplit(tx: Db, artistId: string, settlementId: string, bandMemberId: string) {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT ms.id FROM "MemberSplit" ms
      JOIN "Settlement" s ON s.id = ms."settlementId"
      JOIN "BandMember" m ON m.id = ms."bandMemberId"
      WHERE ms."settlementId" = ${settlementId} AND ms."bandMemberId" = ${bandMemberId}
        AND s."artistId" = ${artistId} AND m."artistId" = ${artistId}
      FOR UPDATE OF ms`;
    if (!locked.length) throw new NotFoundException("Member share not found");
    return tx.memberSplit.findUniqueOrThrow({
      where: { id: locked[0]!.id },
      include: { settlement: { select: { status: true, finalizedAt: true, currency: true } }, bandMember: { select: { name: true } } }
    });
  }

  private async serializable<T>(run: (tx: Db) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.prisma.client.$transaction(async (tx) => run(tx as unknown as Db), { isolationLevel: "Serializable" });
      } catch (error) {
        if (prismaErrorCode(error) === "P2034" && attempt < 2) continue;
        if (prismaErrorCode(error) === "P2034") throw new ConflictException("This payout changed while you were working on it. Reload and try again.");
        throw error;
      }
    }
  }

  /** Record that a member was paid their share of a finalized settlement. */
  async record(artistId: string, settlementId: string, bandMemberId: string, input: MemberPayoutRecordInput, actor: Actor, now = new Date()) {
    await requireFeature(this.prisma.client, artistId, "settlement_splits");
    await this.serializable(async (tx) => {
      const row = await this.lockSplit(tx, artistId, settlementId, bandMemberId);
      if (row.settlement.status !== SettlementStatus.finalized || !row.settlement.finalizedAt) {
        throw new BadRequestException("Finalize the settlement first. Draft numbers can still change.");
      }
      if (row.amountMinor <= 0) throw new BadRequestException("Nothing is owed on this share.");
      if (row.paidAt) throw new ConflictException(`${row.bandMember.name} is already recorded as paid on ${day(row.paidAt)}.`);
      const zone = await this.bandZone(tx, artistId);
      const problem = memberPayoutDateProblem(input.paidOn, bandToday(now, zone), bandToday(row.settlement.finalizedAt, zone));
      if (problem) throw new BadRequestException(problem);
      const split = await tx.memberSplit.update({
        where: { id: row.id },
        data: { paidAt: new Date(`${input.paidOn}T12:00:00.000Z`), paidMethod: input.method, paidNote: input.note ?? null, paidByOperatorId: actor.actorOperatorId }
      });
      await this.audit.log({
        artistId, aggregateType: "MemberSplit", aggregateId: split.id, action: "member_payout.recorded",
        actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
        metadata: { settlementId, bandMemberId, amountMinor: split.amountMinor, paidOn: input.paidOn, method: input.method }
      }, tx);
    });
    return this.list(artistId, now);
  }

  /** Owner-only: take back a payout recorded by mistake. */
  async undo(artistId: string, settlementId: string, bandMemberId: string, actor: Actor) {
    await requireFeature(this.prisma.client, artistId, "settlement_splits");
    await this.serializable(async (tx) => {
      const row = await this.lockSplit(tx, artistId, settlementId, bandMemberId);
      if (!row.paidAt) throw new BadRequestException(`${row.bandMember.name} is not recorded as paid for this show.`);
      await tx.memberSplit.update({ where: { id: row.id }, data: { paidAt: null, paidMethod: null, paidNote: null, paidByOperatorId: null } });
      await this.audit.log({
        artistId, aggregateType: "MemberSplit", aggregateId: row.id, action: "member_payout.undone",
        actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
        metadata: { settlementId, bandMemberId, amountMinor: row.amountMinor, previousPaidOn: day(row.paidAt) }
      }, tx);
    });
    return this.list(artistId);
  }
}

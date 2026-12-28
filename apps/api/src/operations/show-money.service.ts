import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  SETTLEMENT_SPLIT_BASIS_POINTS,
  buildShowInvoiceDraft,
  dealTaskKey,
  profitRollup,
  showMemberPayouts,
  showMoneySummary,
  type MemberSharesInput,
  type ShowInvoiceKind,
  type ShowMoneyPatchInput
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { BandEventStatus, BandEventType, TaskStatus } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";

import { BOOKED_SHOW_STATUSES, severalDealsNote, showMoneyInput, showMoneySelect } from "./show-money-data";

type Db = Prisma.TransactionClient;
type Actor = { actorLabel: string; actorOperatorId: string };

const STALE = "This show changed while you were working on it. Reload and try again.";
const DATE_FIELDS = ["depositDueAt", "depositReceivedAt", "balanceDueAt", "balanceReceivedAt"] as const;

const isBooked = (status: BandEventStatus) => (BOOKED_SHOW_STATUSES as readonly BandEventStatus[]).includes(status);

/**
 * Per-show money: deal, deposit, expenses, profit, member shares, and invoice
 * drafts. It records and calculates only. It has no mail, chat or payment
 * dependency, so nothing here can send or charge.
 */
@Injectable()
export class ShowMoneyService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private db() {
    return this.prisma.client as unknown as Db;
  }

  private async show(db: Db, artistId: string, eventId: string) {
    const row = await db.bandEvent.findFirst({
      where: { id: eventId, artistId, type: BandEventType.gig },
      select: showMoneySelect(artistId)
    });
    if (!row) throw new NotFoundException("Show not found");
    return row;
  }

  private members(db: Db, artistId: string) {
    return db.bandMember.findMany({
      where: { artistId },
      select: { id: true, name: true, active: true, defaultSplitBasisPoints: true },
      orderBy: [{ name: "asc" }, { id: "asc" }]
    });
  }

  async summary(artistId: string, eventId: string, now = new Date()) {
    const db = this.db();
    const [row, members] = await Promise.all([this.show(db, artistId, eventId), this.members(db, artistId)]);
    const input = showMoneyInput(row);
    const summary = showMoneySummary(input, now);
    const saved = input.settled ? row.settlement : null;
    const names = new Map(members.map((member) => [member.id, member.name]));
    return {
      event: { id: row.id, title: row.title, status: row.status, startsAt: row.startsAt?.toISOString() ?? null, updatedAt: row.updatedAt.toISOString() },
      /** The terms in effect: the show's own, or the accepted deal's where the show is blank. */
      plan: {
        ...input.plan,
        agentCommissionBasisPoints: row.agentCommissionBasisPoints,
        merchHouseCutBasisPoints: row.merchHouseCutBasisPoints,
        depositMinor: input.deposit.dueMinor,
        depositDueAt: input.deposit.dueAt?.toISOString() ?? null,
        balanceDueAt: input.balance.dueAt?.toISOString() ?? null
      },
      /** Set when the show has more accepted deals than the one these terms come from. */
      severalDealsNote: severalDealsNote(row),
      summary,
      settlementId: saved?.id ?? null,
      // Profit can include commission and house cuts. The ledger always pays
      // the recorded settlement net, including any historical odd-cent choices.
      payouts: saved && (saved.splits.length || summary.finalized) ? {
        source: "settlement" as const,
        payouts: saved.splits.map(({ bandMemberId, basisPoints, amountMinor }) => ({
          bandMemberId, basisPoints, amountMinor, name: names.get(bandMemberId) ?? "Former member"
        })),
        shortfallMinor: 0,
        reason: saved.splits.length ? null : "This settlement has no member splits."
      } : showMemberPayouts({ profitMinor: summary.profitMinor, members }),
      expenses: row.expenses,
      members: members.filter((member) => member.active).map(({ id, name, defaultSplitBasisPoints }) => ({ id, name, defaultSplitBasisPoints })),
      canInvoice: isBooked(row.status)
    };
  }

  /** Record deal terms and receipts on the show. Nothing is charged, requested or sent. */
  async patch(artistId: string, eventId: string, input: ShowMoneyPatchInput, actor: Actor, now = new Date()) {
    const { expectedUpdatedAt, ...fields } = input;
    const data: Record<string, unknown> = { ...fields };
    for (const key of DATE_FIELDS) {
      const value = fields[key];
      if (typeof value === "string") data[key] = new Date(value);
    }
    try {
      await this.prisma.client.$transaction(async (tx) => {
        const db = tx as unknown as Db;
        const expected = new Date(expectedUpdatedAt);
        const receiptRemoved = fields.depositReceivedAt === null
          && (await this.show(db, artistId, eventId)).depositReceivedAt != null;
        const updated = await db.bandEvent.updateMany({
          where: { id: eventId, artistId, type: BandEventType.gig, updatedAt: expected },
          data: { ...data, updatedAt: new Date(Math.max(Date.now(), +expected + 1)) }
        });
        if (updated.count !== 1) {
          await this.show(db, artistId, eventId);
          throw new ConflictException(STALE);
        }
        if (receiptRemoved) {
          const deal = (await this.show(db, artistId, eventId)).deals[0];
          // Taking the receipt back means the deposit is unchecked again, so overdue can show.
          if (deal) {
            await db.task.updateMany({
              where: { artistId, sourceKey: dealTaskKey(deal.id, "deposit"), status: TaskStatus.done },
              data: { status: TaskStatus.todo }
            });
          }
        }
        if (typeof fields.depositReceivedAt === "string") {
          const row = await this.show(db, artistId, eventId);
          const deal = row.deals[0];
          // A received deposit answers the deal's "check the deposit arrived" task.
          if (deal && showMoneySummary(showMoneyInput(row), now).deposit.status === "paid") {
            await db.task.updateMany({
              where: { artistId, sourceKey: dealTaskKey(deal.id, "deposit"), status: { not: TaskStatus.done } },
              data: { status: TaskStatus.done }
            });
          }
        }
        await this.audit.log({
          artistId, aggregateType: "BandEvent", aggregateId: eventId, action: "event.money_updated",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
          metadata: { fields: Object.keys(fields).sort() }
        }, db);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2034") throw new ConflictException(STALE);
      throw error;
    }
    return this.summary(artistId, eventId, now);
  }

  /** A read-only draft to copy or print. It is not stored, queued, approved or sent. */
  async invoiceDraft(artistId: string, eventId: string, kind: ShowInvoiceKind, now = new Date()) {
    const db = this.db();
    const row = await this.show(db, artistId, eventId);
    if (!isBooked(row.status)) throw new BadRequestException("Confirm the show before drafting an invoice.");
    const [artist, parties] = await Promise.all([
      db.artist.findUniqueOrThrow({ where: { id: artistId }, select: { name: true } }),
      db.bandEvent.findFirstOrThrow({
        where: { id: eventId, artistId },
        select: {
          contact: { where: { artistId }, select: { fullName: true, email: true } },
          venue: {
            where: { artistId },
            select: { name: true, addressLine: true, city: true, region: true, primaryContact: { select: { artistId: true, fullName: true, email: true } } }
          }
        }
      })
    ]);
    const deal = row.deals[0];
    const { venue, contact } = parties;
    const booker = venue?.primaryContact?.artistId === artistId ? venue.primaryContact : null;
    const input = showMoneyInput(row);
    return buildShowInvoiceDraft({
      kind,
      eventId: row.id,
      bandName: artist.name,
      show: { title: row.title, startsAt: row.startsAt },
      venue: venue ? {
        name: venue.name,
        address: [venue.addressLine, venue.city, venue.region].filter(Boolean).join(", "),
        primaryContact: booker ? { name: booker.fullName, email: booker.email } : null
      } : null,
      contact: contact ? { name: contact.fullName, email: contact.email } : null,
      buyer: deal ? { name: deal.buyerName, email: deal.buyerEmail } : null,
      terms: input.plan,
      summary: showMoneySummary(input, now)
    }, now);
  }

  /** Profit by show for one month, in the currency most of that month's shows use. */
  async rollup(artistId: string, month: string, now = new Date()) {
    const start = new Date(`${month}-01T00:00:00.000Z`);
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    const rows = await this.db().bandEvent.findMany({
      where: { artistId, type: BandEventType.gig, status: { in: BOOKED_SHOW_STATUSES }, startsAt: { gte: start, lt: end } },
      select: showMoneySelect(artistId),
      orderBy: [{ startsAt: "asc" }, { id: "asc" }]
    });
    const shows = rows.map((row) => ({
      eventId: row.id,
      title: row.title,
      showDate: row.startsAt?.toISOString() ?? null,
      summary: showMoneySummary(showMoneyInput(row), now)
    }));
    const counts = new Map<string, number>();
    for (const show of shows) counts.set(show.summary.currency, (counts.get(show.summary.currency) ?? 0) + 1);
    const currency = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? "USD";
    return profitRollup(shows, month, currency, now.toISOString().slice(0, 10));
  }

  /** Set every active member's default share at once, so they always total 100%. */
  async setMemberShares(artistId: string, input: MemberSharesInput, actor: Actor) {
    await this.prisma.client.$transaction(async (tx) => {
      const db = tx as unknown as Db;
      const active = await db.bandMember.findMany({ where: { artistId, active: true }, select: { id: true } });
      const ids = new Set(input.shares.map((share) => share.bandMemberId));
      if (active.length !== ids.size || active.some((member) => !ids.has(member.id))) {
        throw new BadRequestException("Give a share for each active member of this band.");
      }
      for (const share of input.shares) {
        await db.bandMember.updateMany({ where: { id: share.bandMemberId, artistId }, data: { defaultSplitBasisPoints: share.basisPoints } });
      }
      await this.audit.log({
        artistId, aggregateType: "Artist", aggregateId: artistId, action: "band.member_shares_updated",
        actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
        metadata: { members: input.shares.length, total: SETTLEMENT_SPLIT_BASIS_POINTS }
      }, db);
    }, { isolationLevel: "Serializable" });
    return { ok: true as const };
  }
}

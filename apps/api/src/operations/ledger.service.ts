import { Injectable, NotFoundException } from "@nestjs/common";
import { MEMBER_PAYOUT_METHOD_LABELS, MONEY_MINOR_MAX } from "@storyboard/shared";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";
import { MemberLedgerKind } from "../generated/prisma/enums";

const currencyCode = z.string().regex(/^[a-zA-Z]{3}$/).toUpperCase();
const ledgerCurrency = currencyCode.default("USD");
export const ledgerQuery = z.object({ currency: ledgerCurrency });
export const ledgerEntry = z.object({
  bandMemberId: z.string().trim().min(1),
  kind: z.enum(MemberLedgerKind),
  amountMinor: z.number().int().min(-MONEY_MINOR_MAX - 1).max(MONEY_MINOR_MAX),
  currency: ledgerCurrency,
  occurredOn: z.iso.date().refine((date) => !date.startsWith("0000-"), "Year must be positive"),
  note: z.string().max(200).optional()
}).strict().refine(({ kind, amountMinor }) => kind === "adjustment" ? amountMinor !== 0 : amountMinor > 0, {
  path: ["amountMinor"], message: "Enter a positive amount, or a non-zero amount for an adjustment"
});

type EntryInput = z.infer<typeof ledgerEntry>;
type LedgerLine = {
  id: string;
  bandMemberId: string;
  date: string;
  kind: MemberLedgerKind | "earned";
  show: string | null;
  amountMinor: number;
  note: string | null;
  manual: boolean;
};

export const ledgerDate = (date: Date) => date.toISOString().slice(0, 10);

const finalizedSettlements = (artistId: string) => ({
  artistId, event: { artistId }, status: "finalized", finalizedAt: { not: null }
} as const);

const totals = () => ({
  earnedMinor: 0, reimbursedMinor: 0, paidMinor: 0, advancedMinor: 0, adjustmentMinor: 0, balanceMinor: 0
});
const totalFields = {
  earned: "earnedMinor", reimbursement: "reimbursedMinor", payment: "paidMinor",
  advance: "advancedMinor", adjustment: "adjustmentMinor"
} as const;

function csvText(value: string | null) {
  const text = value ?? "";
  const safe = /^[\t\r]|^\s*[-=+@]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function runningBalances(lines: LedgerLine[]) {
  const balances = new Map<string, number>();
  return lines.map((line) => {
    const runningBalanceMinor = (balances.get(line.bandMemberId) ?? 0) + line.amountMinor;
    balances.set(line.bandMemberId, runningBalanceMinor);
    return { ...line, runningBalanceMinor };
  });
}

@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private members(artistId: string) {
    return this.prisma.client.bandMember.findMany({
      where: { artistId }, select: { id: true, name: true, active: true }, orderBy: [{ name: "asc" }, { id: "asc" }]
    });
  }

  private async requireMember(artistId: string, id: string) {
    const member = await this.prisma.client.bandMember.findFirst({ where: { artistId, id }, select: { id: true } });
    if (!member) throw new NotFoundException("Band member not found");
  }

  async currencies(artistId: string) {
    const [entries, settlements] = await Promise.all([
      this.prisma.client.memberLedgerEntry.groupBy({ by: ["currency"], where: { artistId } }),
      this.prisma.client.settlement.groupBy({ by: ["currency"], where: finalizedSettlements(artistId) })
    ]);
    const codes = new Set(["USD"]);
    for (const { currency } of [...entries, ...settlements]) {
      const code = currencyCode.safeParse(currency);
      if (code.success) codes.add(code.data);
    }
    return [...codes].sort();
  }

  private async lines(artistId: string, currency: string, bandMemberId?: string): Promise<LedgerLine[]> {
    const currencyFilter = { equals: currency, mode: "insensitive" } as const;
    const memberFilter = bandMemberId ? { bandMemberId } : {};
    const [manual, splits] = await Promise.all([
      this.prisma.client.memberLedgerEntry.findMany({ where: { artistId, currency: currencyFilter, ...memberFilter } }),
      this.prisma.client.memberSplit.findMany({
        where: {
          ...memberFilter, bandMember: { artistId },
          settlement: { ...finalizedSettlements(artistId), currency: currencyFilter }
        },
        select: {
          id: true, bandMemberId: true, amountMinor: true, paidAt: true, paidMethod: true, paidNote: true,
          settlement: { select: { finalizedAt: true, event: { select: { title: true } } } }
        }
      })
    ]);

    // Positive balances are owed to the member. Earned and reimbursed increase
    // the balance. Payments (including paid splits) and advances decrease it.
    // Adjustments retain their sign.
    const lines: LedgerLine[] = manual.map(({ id, bandMemberId, occurredOn, kind, amountMinor, note }) => ({
      id, bandMemberId, date: ledgerDate(occurredOn), kind, note, show: null, manual: true,
      amountMinor: kind === "payment" || kind === "advance" ? -amountMinor : amountMinor
    }));
    for (const { id, bandMemberId, amountMinor, paidAt, paidMethod, paidNote, settlement } of splits) {
      if (!settlement.finalizedAt) continue;
      const common = { bandMemberId, show: settlement.event.title, note: null, manual: false };
      lines.push({ ...common, id: `${id}:earned`, date: ledgerDate(settlement.finalizedAt), kind: "earned", amountMinor });
      // A recorded payout carries how it was paid; older paid shares have no note.
      const paidNoteText = [paidMethod ? MEMBER_PAYOUT_METHOD_LABELS[paidMethod] : null, paidNote].filter(Boolean).join(" · ") || null;
      if (paidAt) lines.push({ ...common, id: `${id}:paid`, date: ledgerDate(paidAt), kind: "payment", amountMinor: -amountMinor, note: paidNoteText });
    }
    return lines.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  }

  async summary(artistId: string, currency: string) {
    const [members, lines] = await Promise.all([this.members(artistId), this.lines(artistId, currency)]);
    const rows = new Map(members.map(({ id, name, active }) => [id, { bandMemberId: id, name, active, ...totals() }]));
    for (const { bandMemberId, kind, amountMinor } of lines) {
      const row = rows.get(bandMemberId);
      if (!row) continue;
      row[totalFields[kind]] += kind === "payment" || kind === "advance" ? -amountMinor : amountMinor;
      row.balanceMinor += amountMinor;
    }
    return [...rows.values()];
  }

  async detail(artistId: string, bandMemberId: string, currency: string) {
    await this.requireMember(artistId, bandMemberId);
    return runningBalances(await this.lines(artistId, currency, bandMemberId));
  }

  async create(artistId: string, input: EntryInput, actor: { id: string; email: string }) {
    await this.requireMember(artistId, input.bandMemberId);
    return this.prisma.client.$transaction(async (tx) => {
      const { occurredOn, note, ...fields } = input;
      const row = await tx.memberLedgerEntry.create({
        data: { ...fields, note: note ?? null, artistId, occurredOn: new Date(occurredOn), createdByOperatorId: actor.id }
      });
      await this.audit.log({
        artistId, aggregateType: "MemberLedgerEntry", aggregateId: row.id, action: "ledger.entry_created",
        actorOperatorId: actor.id, actorLabel: actor.email,
        metadata: { bandMemberId: row.bandMemberId, kind: row.kind, amountMinor: row.amountMinor, currency: row.currency, occurredOn }
      }, tx);
      return row;
    });
  }

  async remove(artistId: string, id: string, actor: { id: string; email: string }) {
    return this.prisma.client.$transaction(async (tx) => {
      const { count } = await tx.memberLedgerEntry.deleteMany({ where: { id, artistId } });
      if (!count) throw new NotFoundException("Ledger entry not found");
      await this.audit.log({
        artistId, aggregateType: "MemberLedgerEntry", aggregateId: id, action: "ledger.entry_deleted",
        actorOperatorId: actor.id, actorLabel: actor.email, metadata: {}
      }, tx);
      return { deleted: true };
    });
  }

  async csv(artistId: string, currency: string) {
    const [members, lines] = await Promise.all([this.members(artistId), this.lines(artistId, currency)]);
    const names = new Map(members.map(({ id, name }) => [id, name]));
    const rows = runningBalances(lines).map((line) => [
      line.date, csvText(names.get(line.bandMemberId) ?? null), line.kind, csvText(line.show),
      (line.amountMinor / 100).toFixed(2), (line.runningBalanceMinor / 100).toFixed(2), csvText(line.note)
    ].join(","));
    return ["date,member,kind,show,amount,running balance,note", ...rows, ""].join("\r\n");
  }
}

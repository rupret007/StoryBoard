import { ConflictException, Injectable } from "@nestjs/common";
import { dateSlate } from "@storyboard/shared";
import { ApprovalsService } from "../approvals/approvals.service";
import { PrismaService } from "../prisma/prisma.service";
import { dateSlateHoldApproval, dateSlateHoldSourceKey, dateSlateInputFromRows } from "./date-slate-hold";
import { dateSlatePairProblem, loadDateSlateRows } from "./date-slate-rows";

const OPEN_DECISION = new Set(["pending", "proposed"]);
/** A past ask that ended without a yes; the pair can be asked about again. */
const ENDED_WITHOUT_YES = new Set(["rejected", "expired"]);
type Actor = { actorLabel: string; actorOperatorId: string };

const sentence = (text: string) => `${text}${/[.!?]$/.test(text) ? "" : "."}`;
/** Two taps racing on one key: the database's unique key or the approval upsert's intent check refused the loser. */
const lostCreateRace = (error: unknown) => {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "P2002") return true;
  return "message" in error && error.message === "Approval source key is already used for different work";
};

/**
 * Best dates for one band: its venues × its open nights, ranked and explained.
 * Every read is scoped to the band. Names, cities, drive minutes and ratings
 * only; no contacts, addresses or time-off notes. The one write stages a
 * pending hold request in Approvals and nothing else.
 */
@Injectable()
export class DateSlateService {
  constructor(private readonly prisma: PrismaService, private readonly approvals: ApprovalsService) {}

  async slate(artistId: string, weeks: number, now = new Date()) {
    const { rows, zone, truncated, weekdays } = await loadDateSlateRows(this.prisma.client, artistId, weeks, now);
    const rules = rows.rules;
    return {
      ...dateSlate(dateSlateInputFromRows(artistId, rows)),
      timezone: zone, weeks, weekdays, truncated,
      rules: { maxDriveMinutes: rules?.maxDriveMinutes ?? null, regions: [...(rules?.regions ?? [])] }
    };
  }

  /**
   * Re-checks the pair against today's facts, then stages one pending hold request. A second tap, or a
   * tap racing this one, gets the same waiting request back. A rejected or expired ask does not block a new one.
   */
  async stage(artistId: string, venueId: string, date: string, actor: Actor, now = new Date()) {
    const db = this.prisma.client;
    const { problem, entry } = await dateSlatePairProblem(db, artistId, venueId, date, now);
    if (!entry) throw new ConflictException(`${sentence(problem!)} Nothing was staged.`);
    const base = dateSlateHoldSourceKey(venueId, date);
    const prior = await db.approvalRequest.findMany({
      where: { artistId, actionType: dateSlateHoldApproval(entry, actor).actionType, OR: [{ sourceKey: base }, { sourceKey: { startsWith: `${base}:r` } }] },
      select: { id: true, status: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    const open = prior.find((row) => OPEN_DECISION.has(row.status));
    if (open) return { approvalId: open.id, status: open.status, reused: true };
    if (prior.some((row) => !ENDED_WITHOUT_YES.has(row.status))) {
      throw new ConflictException("A hold request for this venue and night was already approved in Approvals.");
    }
    const spec = dateSlateHoldApproval(entry, actor, prior.length);
    try {
      const [row] = await this.approvals.createMany(artistId, [spec]);
      return { approvalId: row!.id, status: row!.status, reused: false };
    } catch (error) {
      if (!lostCreateRace(error)) throw error;
      const winner = await db.approvalRequest.findUnique({
        where: { artistId_sourceKey: { artistId, sourceKey: spec.sourceKey } },
        select: { id: true, status: true }
      });
      if (winner && OPEN_DECISION.has(winner.status)) return { approvalId: winner.id, status: winner.status, reused: true };
      throw new ConflictException("Another hold request for this venue and night was just decided. Reload Best dates before you ask again.");
    }
  }
}

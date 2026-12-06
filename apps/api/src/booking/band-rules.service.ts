import { BadRequestException, Injectable } from "@nestjs/common";
import {
  EMPTY_BAND_RULES,
  bandRuleChecks,
  bandRulesFacts,
  readPlaybook,
  type BandRules,
  type BandRulesPatch,
  type OfferForRules
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";

type Actor = { actorLabel: string; actorOperatorId: string };
type Row = Prisma.BandBookingRulesGetPayload<object>;

/** Stored rules row to rules; no row means nothing set. */
export function bandRulesFromRow(row: Row | null): BandRules {
  if (!row) return { ...EMPTY_BAND_RULES, preferredNights: [], regions: [], playbook: [] };
  return {
    currency: row.currency,
    feeFloorMinor: row.feeFloorMinor,
    maxDriveMinutes: row.maxDriveMinutes,
    preferredNights: [...row.preferredNights],
    setLengthMinutes: row.setLengthMinutes,
    backlineNotes: row.backlineNotes,
    merchCutPercent: row.merchCutPercent,
    showsPerMonthGoal: row.showsPerMonthGoal,
    regions: [...row.regions],
    playbook: readPlaybook(row.playbook)
  };
}

/**
 * The band's booking rules. Empty until someone sets them. Any change goes
 * back to "not approved" until an owner approves it; checks say so.
 */
@Injectable()
export class BandRulesService {
  constructor(private readonly prisma: PrismaService) {}

  private view(row: Row | null) {
    const rules = bandRulesFromRow(row);
    return {
      rules,
      configured: Boolean(row),
      approved: Boolean(row?.approvedAt),
      approvedAt: row?.approvedAt?.toISOString() ?? null,
      updatedAt: row?.updatedAt.toISOString() ?? null,
      facts: bandRulesFacts(rules)
    };
  }

  async get(artistId: string) {
    return this.view(await this.prisma.client.bandBookingRules.findUnique({ where: { artistId } }));
  }

  async update(artistId: string, patch: BandRulesPatch, actor: Actor) {
    const fields = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Prisma.BandBookingRulesUncheckedUpdateInput;
    const data = {
      ...fields,
      ...(patch.playbook ? { playbook: patch.playbook as Prisma.InputJsonValue } : {}),
      approvedAt: null,
      approvedByOperatorId: null,
      updatedByOperatorId: actor.actorOperatorId
    };
    const row = await this.prisma.client.$transaction(async (tx) => {
      const saved = await tx.bandBookingRules.upsert({ where: { artistId }, create: { artistId, ...data } as Prisma.BandBookingRulesUncheckedCreateInput, update: data });
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "BandBookingRules", aggregateId: saved.id, action: "band_rules.updated",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: { fields: Object.keys(patch).sort() }
        }
      });
      return saved;
    });
    return this.view(row);
  }

  /** Owner sign-off on the current rules. */
  async approve(artistId: string, expectedUpdatedAt: string, actor: Actor) {
    const row = await this.prisma.client.$transaction(async (tx) => {
      const current = await tx.bandBookingRules.findUnique({ where: { artistId } });
      if (!current) throw new BadRequestException("Set the rules before approving them.");
      if (current.updatedAt.toISOString() !== expectedUpdatedAt) {
        throw new BadRequestException("The rules changed after you reviewed them. Reload and review again.");
      }
      if (current.approvedAt) return current;
      const changed = await tx.bandBookingRules.updateMany({
        where: { artistId, updatedAt: current.updatedAt, approvedAt: null },
        // Approval records the reviewed version without changing the rules' edit timestamp.
        data: { approvedAt: new Date(), approvedByOperatorId: actor.actorOperatorId, updatedAt: current.updatedAt }
      });
      if (changed.count !== 1) throw new BadRequestException("The rules changed after you reviewed them. Reload and review again.");
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "BandBookingRules", aggregateId: current.id, action: "band_rules.approved",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: { reviewedUpdatedAt: expectedUpdatedAt }
        }
      });
      return tx.bandBookingRules.findUniqueOrThrow({ where: { artistId } });
    });
    return this.view(row);
  }

  /** Read-only: an offer checked against the band's rules. */
  async check(artistId: string, offer: OfferForRules) {
    const view = await this.get(artistId);
    return { ...bandRuleChecks(offer, view.rules), approved: view.approved, configured: view.configured };
  }
}

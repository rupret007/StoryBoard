import { ForbiddenException } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client";
import { createHash } from "node:crypto";
import {
  nextWeeklyOccurrence, formatRoutineOccurrence, type BandRoutineRule
} from "@storyboard/shared";

export function routineEvidenceHash(parts: unknown) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function presentRoutine(row: {
  id: string;
  version: number;
  evidenceHash: string;
  status: string;
  sourceText: string;
  campaignId: string | null;
  timeZone: string;
  dailyCap: number;
  stopConditions: unknown;
  nextOccurrenceAt: Date | null;
  ruleJson: unknown;
  campaign?: { id: string; name: string } | null;
}, now = new Date()) {
  let rule = (row.ruleJson ?? {}) as BandRoutineRule;
  let instant: string | null = row.nextOccurrenceAt instanceof Date
    ? row.nextOccurrenceAt.toISOString()
    : rule.nextOccurrence?.instant ?? null;
  if (instant && Date.parse(instant) <= now.getTime()) {
    const next = nextWeeklyOccurrence({ now, timeZone: row.timeZone, weekday: rule.weekday, hour: rule.hour, minute: rule.minute });
    instant = next.ok ? next.instant : null;
    if (next.ok) rule = { ...rule, nextOccurrence: next };
  }
  return {
    id: row.id,
    evidenceHash: routineEvidenceHash({ compiled: row.evidenceHash, instant }),
    version: row.version,
    status: "preview" as const,
    sourceText: row.sourceText,
    campaign: row.campaign ? { id: row.campaign.id, name: row.campaign.name } : row.campaignId ? { id: row.campaignId, name: "Matched campaign" } : null,
    timeZone: row.timeZone,
    nextOccurrence: instant ? formatRoutineOccurrence(instant, row.timeZone) : null,
    nextOccurrenceAt: instant,
    neverSendsOnItsOwn: true,
    neverSendsLabel: "Never sends on its own",
    activationAvailable: false,
    dailyCap: row.dailyCap,
    stopConditions: Array.isArray(row.stopConditions) ? row.stopConditions : rule.stopConditions ?? [],
    rule: instant ? rule : { ...rule, nextOccurrence: null }
  };
}

export async function lockRoutineWriter(tx: Prisma.TransactionClient, artistId: string, operatorId: string) {
  await tx.$queryRaw`SELECT id FROM "Artist" WHERE id = ${artistId} FOR UPDATE`;
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "ArtistMembership"
    WHERE "artistId" = ${artistId} AND "operatorId" = ${operatorId}
      AND role IN ('owner', 'member') FOR UPDATE`;
  if (!rows.length) throw new ForbiddenException("Insufficient permissions for this artist");
}

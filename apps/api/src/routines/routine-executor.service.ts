import { ConflictException, HttpException, Injectable, NotFoundException } from "@nestjs/common";
import {
  campaignMatchesMarket, BAND_ROUTINE_SCAN_LIMIT, BAND_ROUTINE_TRIAL_DAILY_CAP, bandDay, describeRoutineTrial, isBookingOptedOut, isInAutomationQuietHours,
  type bandRoutineTrialSchema
} from "@storyboard/shared";
import type { z } from "zod";
import type { Prisma } from "../generated/prisma/client";
import { readBandKillSwitches } from "../common/band-kill-switches";
import { readGrant } from "../plan/entitlements";
import { PrismaService } from "../prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { lockRoutineWriter, presentRoutine, routineEvidenceHash } from "./routine-support";

type TrialInput = z.infer<typeof bandRoutineTrialSchema>;

@Injectable()
export class RoutineExecutorService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async trial(artistId: string, actorOperatorId: string, routineId: string, input: TrialInput, clock?: Date) {
    return this.prisma.client.$transaction(async (tx) => {
      await lockRoutineWriter(tx, artistId, actorOperatorId);
      const now = clock ?? new Date();
      const grant = await readGrant(tx, artistId);
      const switches = await readBandKillSwitches({ client: tx }, artistId);
      const routine = await tx.bandRoutine.findFirst({ where: { id: routineId, artistId } });
      if (!routine) throw new NotFoundException("Routine not found.");
      const reviewed = presentRoutine(routine, now);
      if (!reviewed.nextOccurrenceAt || routine.version !== input.expectedVersion || reviewed.evidenceHash !== input.expectedEvidenceHash) {
        throw new ConflictException("This routine changed. Review the latest preview before trying it.");
      }
      if (!routine.campaignId) throw new NotFoundException("Routine not found.");
      const campaign = await tx.bookingCampaign.findFirst({
        where: { id: routine.campaignId, artistId }
      });
      if (!campaign) throw new NotFoundException("Routine not found.");

      if (!reviewed.rule.market || !campaignMatchesMarket(campaign.name, reviewed.rule.market)) {
        throw new ConflictException("Campaign changed. Review this routine again.");
      }
      const settings = await tx.bandAutomationSettings.findUnique({ where: { artistId } });
      const zone = settings?.timeZone ?? (await tx.managerSettings.findUnique({ where: { artistId } }))?.timezone ?? "America/Chicago";
      if (zone !== routine.timeZone) {
        throw new ConflictException("The band time zone changed. Compile the routine again.");
      }
      const hold = switches.jobsPaused || switches.aiDisabled || switches.integrationsPaused || settings?.pausedAll
        ? "Automation paused" : isInAutomationQuietHours(settings ?? {
          quietHoursStart: 22, quietHoursEnd: 8, timeZone: routine.timeZone
        }, now) ? "Quiet hours" : null;
      const cap = Math.max(0, Math.min(routine.dailyCap, settings?.bookingEmailDailyCap ?? 10, grant.limits.managerCalls.daily));
      const day = bandDay(now, routine.timeZone);
      const usage = await tx.bandRoutineDailyUsage.findUnique({
        where: { artistId_day: { artistId, day } }
      });
      if ((usage?.trialCount ?? 0) >= BAND_ROUTINE_TRIAL_DAILY_CAP) {
        throw new HttpException("This band already used today's routine trials.", 429);
      }

      const recipients = await tx.bookingCampaignRecipient.findMany({
        where: { campaignId: campaign.id, campaign: { artistId } },
        take: BAND_ROUTINE_SCAN_LIMIT + 1,
        orderBy: { id: "asc" },
        include: {
          prospect: { select: { artistId: true, venue: { select: { artistId: true, doNotContact: true } } } },
          contact: { select: { artistId: true, email: true } },
          replies: {
            where: { artistId }, orderBy: [{ receivedAt: "desc" }, { id: "desc" }], take: 1,
            select: { id: true, receivedAt: true, fromEmail: true, intent: true, processingStatus: true, replyToMismatch: true, hadCc: true }
          }
        }
      });
      const optOuts = await tx.bookingOptOut.findMany({
        where: { artistId }, select: { kind: true, value: true }, take: 1001
      });
      const truncated = recipients.length > BAND_ROUTINE_SCAN_LIMIT;
      const scanned = recipients.slice(0, BAND_ROUTINE_SCAN_LIMIT);
      const items = scanned.map((row) => hold
        ? { itemKey: "recipient:" + row.id, outcome: "skipped" as const, reason: hold }
        : classifyRecipient(row, optOuts, artistId, now));
      const qualified = items.filter((row) => row.outcome === "qualified");
      const skipped: Array<{ itemKey: string; outcome: "skipped"; reason: string }> = items.filter((row) => row.outcome === "skipped");
      const capped = qualified.slice(cap);
      const kept = qualified.slice(0, cap);
      for (const row of capped) {
        skipped.push({ itemKey: row.itemKey, outcome: "skipped", reason: "Daily cap reached" });
      }
      const summary = describeRoutineTrial(kept.length, skipped.length);
      const evidenceHash = routineEvidenceHash({
        artistId, routineId, version: routine.version, campaignId: campaign.id,
        compiled: reviewed.evidenceHash, truncated, cap, hold, items: [...kept, ...skipped],
        evidence: scanned.map(row => [row.id, row.followUpDueAt, row.status, row.replies[0]])
      });

      const latest = await tx.bandRoutine.findFirst({ where: { id: routineId, artistId } });
      if (!latest || latest.version !== input.expectedVersion || latest.evidenceHash !== routine.evidenceHash ||
          latest.campaignId !== campaign.id || latest.status !== "preview") {
        throw new ConflictException("This routine changed. Review the latest preview before trying it.");
      }
      const run = await tx.bandRoutineRun.create({
        data: {
          artistId,
          routineId,
          routineVersion: latest.version,
          kind: "trial",
          evidenceHash,
          qualifiedCount: kept.length,
          skippedCount: skipped.length,
          scannedCount: items.length,
          resultJson: { summary, truncated, hold, cap, skipped: skipped.map((row) => ({ reason: row.reason })) } as Prisma.InputJsonValue,
          createdByOperatorId: actorOperatorId
        }
      });
      if (items.length) {
        await tx.bandRoutineProcessedItem.createMany({
          data: [...kept, ...skipped].map((row) => ({
            artistId, routineId, runId: run.id, itemKey: row.itemKey, outcome: row.outcome, reason: row.reason
          }))
        });
      }
      await tx.bandRoutineDailyUsage.upsert({
        where: { artistId_day: { artistId, day } },
        create: { artistId, day, trialCount: 1, compileCount: 0 },
        update: { trialCount: { increment: 1 } }
      });
      await this.audit.log({
        artistId, actorOperatorId, aggregateType: "BandRoutineRun", aggregateId: run.id,
        action: "band_routine.trial",
        metadata: { routineId, version: latest.version, qualifiedCount: kept.length, skippedCount: skipped.length }
      }, tx);
      return {
        kind: "trial" as const,
        truncated, hold, cap,
        runId: run.id,
        routineId,
        routineVersion: latest.version,
        evidenceHash,
        qualifiedCount: kept.length,
        skippedCount: skipped.length,
        scannedCount: items.length,
        summary,
        skipped: skipped.map((row) => ({ reason: row.reason })),
        announcement: `Trial finished. ${summary}`,
        activationAvailable: false,
        neverSendsOnItsOwn: true
      };
    });
  }

  async activate(artistId: string, actorOperatorId: string, routineId: string) {
    void actorOperatorId;
    const routine = await this.prisma.client.bandRoutine.findFirst({ where: { id: routineId, artistId } });
    if (!routine) throw new NotFoundException("Routine not found.");
    throw new ConflictException("Activation is not available. Nothing was scheduled.");
  }
}

function classifyRecipient(
  row: {
    id: string;
    status: string;
    followUpDueAt: Date | null;
    contact?: { artistId: string; email: string | null } | null;
    replies: { fromEmail: string; intent: string | null; processingStatus: string; replyToMismatch: boolean; hadCc: boolean }[];
    prospect?: { artistId?: string; doNotContact?: boolean; venue?: { artistId?: string; doNotContact?: boolean } | null } | null;
  },
  optOuts: Parameters<typeof isBookingOptedOut>[1],
  artistId: string,
  now: Date
) {
  const itemKey = `recipient:${row.id}`;
  if (row.prospect?.artistId && row.prospect.artistId !== artistId) {
    return { itemKey, outcome: "skipped" as const, reason: "Record is outside this band" };
  }
  if (row.prospect?.venue?.artistId && row.prospect.venue.artistId !== artistId) {
    return { itemKey, outcome: "skipped" as const, reason: "Record is outside this band" };
  }
  if (row.prospect?.doNotContact || row.prospect?.venue?.doNotContact) {
    return { itemKey, outcome: "skipped" as const, reason: "Venue is marked do not contact" };
  }
  if (row.status === "declined" || row.status === "booked") {
    return { itemKey, outcome: "skipped" as const, reason: "Recipient is already closed" };
  }
  const reply = row.replies[0];
  if (!reply || row.status !== "replied") {
    return { itemKey, outcome: "skipped" as const, reason: "No active reply" };
  }
  if (row.contact && row.contact.artistId !== artistId) {
    return { itemKey, outcome: "skipped" as const, reason: "Contact is outside this band" };
  }
  if (reply.processingStatus === "reviewed" && reply.intent === "decline") {
    return { itemKey, outcome: "skipped" as const, reason: "The venue declined" };
  }
  if (reply.replyToMismatch || reply.hadCc || reply.processingStatus !== "reviewed" ||
      !["interested", "needs_info"].includes(reply.intent ?? "") || !reply.fromEmail) {
    return { itemKey, outcome: "skipped" as const, reason: "Review the reply first" };
  }
  if (optOuts.length > 1000 || [reply.fromEmail, row.contact?.email].some(address =>
      address && isBookingOptedOut(address, optOuts))) {
    return { itemKey, outcome: "skipped" as const, reason: "Contact suppressed or unable to verify opt-outs" };
  }
  if (!row.followUpDueAt || row.followUpDueAt.getTime() > now.getTime()) {
    return { itemKey, outcome: "skipped" as const, reason: "Follow-up is not due yet" };
  }
  return { itemKey, outcome: "qualified" as const, reason: "Reply recorded and follow-up is due" };
}

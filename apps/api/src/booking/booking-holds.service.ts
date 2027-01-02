import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  BOOKING_STAGE_STALE_MESSAGE,
  HOLD_TASK_PREFIX,
  bandToday,
  blockingHoldConflicts,
  holdConflictMessage,
  holdExpiryProblem,
  holdNextStep,
  holdState,
  holdTaskKey,
  isValidIanaTimeZone,
  nextBookingStages,
  type HoldPlaceInput
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { BookingStage, TaskStatus } from "../generated/prisma/enums";
import { isAbortedSerialization } from "../lib/aborted-serialization";
import { dateOnly } from "../operations/member-unavailability";
import { PrismaService } from "../prisma/prisma.service";
import { opportunityDateConflicts, opportunityDatesConflicts } from "./opportunity-conflicts";

type Actor = { actorLabel: string; actorOperatorId: string };
type Tx = Prisma.TransactionClient;
const DEFAULT_ZONE = "America/Chicago";
const STATE_ORDER = { expired: 0, expiring: 1, no_expiry: 2, active: 3 } as const;

function prismaErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
}

/**
 * Tentative holds with a last day. Placing a hold checks the band's shows,
 * other holds and time off first; a person must say "hold anyway" to go past
 * them. Releasing puts the booking back to offer. Promotion is "Booked it".
 * Nothing here sends or writes to a calendar.
 */
@Injectable()
export class BookingHoldsService {
  constructor(private readonly prisma: PrismaService) {}

  private async bandZone(db: Pick<Tx, "managerSettings">, artistId: string) {
    const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
    const zone = settings?.timezone?.trim();
    return zone && isValidIanaTimeZone(zone) ? zone : DEFAULT_ZONE;
  }

  private async serializable<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.prisma.client.$transaction(run, { isolationLevel: "Serializable" });
      } catch (error) {
        if (prismaErrorCode(error) === "P2034" && attempt < 2) continue;
        // Replaying a failed SELECT FOR UPDATE could overwrite a bandmate's new hold date.
        if (isAbortedSerialization(error)) throw new ConflictException(BOOKING_STAGE_STALE_MESSAGE);
        throw error;
      }
    }
  }

  private async lock(tx: Tx, artistId: string, id: string) {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BookingOpportunity" WHERE id = ${id} AND "artistId" = ${artistId} FOR UPDATE`;
    if (!locked.length) throw new NotFoundException("Booking opportunity not found");
    return tx.bookingOpportunity.findFirstOrThrow({ where: { id, artistId } });
  }

  /** Read-only: every held date, most urgent first, with what else is on that day. */
  async list(artistId: string, now = new Date()) {
    const db = this.prisma.client;
    const [rows, zone] = await Promise.all([
      db.bookingOpportunity.findMany({
        where: { artistId, stage: BookingStage.hold },
        select: { id: true, title: true, targetDate: true, holdExpiresOn: true, venue: { select: { name: true } } },
        orderBy: [{ holdExpiresOn: "asc" }, { id: "asc" }],
        take: 100
      }),
      this.bandZone(db, artistId)
    ]);
    const today = bandToday(now, zone);
    const dated = rows.filter((row) => row.targetDate);
    const conflicts = await opportunityDatesConflicts(db, artistId, dated.map((row) => ({ date: dateOnly(row.targetDate!), excludeOpportunityId: row.id })), now);
    const byId = new Map(dated.map((row, index) => [row.id, conflicts[index] ?? []]));
    return {
      today,
      timeZone: zone,
      holds: rows.map((row) => {
        const expiresOn = row.holdExpiresOn ? dateOnly(row.holdExpiresOn) : null;
        const state = holdState(expiresOn, today);
        return {
          id: row.id,
          title: row.title,
          venueName: row.venue?.name ?? null,
          date: row.targetDate ? dateOnly(row.targetDate) : null,
          expiresOn,
          state,
          nextStep: holdNextStep(state, expiresOn, today),
          conflicts: byId.get(row.id) ?? []
        };
      }).sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (a.expiresOn ?? "").localeCompare(b.expiresOn ?? ""))
    };
  }

  /** Hold a date (or move/extend an existing hold). */
  async place(
    artistId: string, id: string, input: HoldPlaceInput, actor: Actor, now = new Date(),
    onPlaced?: (newlyHeld: boolean) => void
  ) {
    return this.serializable(async (tx) => {
      const existing = await this.lock(tx, artistId, id);
      const wasHeld = existing.stage === BookingStage.hold;
      onPlaced?.(!wasHeld);
      if (!wasHeld && !nextBookingStages(existing.stage).includes("hold")) {
        throw new BadRequestException(existing.stage === BookingStage.confirmed
          ? "This booking is already confirmed. There is nothing to hold."
          : "This booking is closed.");
      }
      const today = bandToday(now, await this.bandZone(tx, artistId));
      const problem = holdExpiryProblem(input.expiresOn, today);
      if (problem) throw new BadRequestException(problem);
      if (input.date < today) throw new BadRequestException("The show date has already passed.");

      const conflicts = await opportunityDateConflicts(tx, artistId, { date: input.date, excludeOpportunityId: id }, now);
      const blocking = blockingHoldConflicts(conflicts);
      if (blocking.length && !input.acknowledgeConflicts) throw new ConflictException(holdConflictMessage(blocking));

      await tx.bookingOpportunity.update({
        where: { id },
        data: { stage: BookingStage.hold, targetDate: new Date(`${input.date}T12:00:00.000Z`), holdExpiresOn: new Date(`${input.expiresOn}T00:00:00.000Z`) }
      });
      const key = holdTaskKey(id, input.expiresOn);
      await closeHoldTasks(tx, artistId, id, key);
      await tx.task.createMany({
        data: [{
          artistId, opportunityId: id, title: `Hold on ${existing.title} ends: confirm or release`,
          sourceKey: key, dueAt: new Date(`${input.expiresOn}T12:00:00.000Z`)
        }],
        skipDuplicates: true
      });
      if (!wasHeld) {
        await tx.auditEvent.create({ data: {
          artistId, aggregateType: "BookingOpportunity", aggregateId: id, action: "booking.stage_changed",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: { from: existing.stage, to: BookingStage.hold }
        } });
      }
      await tx.auditEvent.create({ data: {
        artistId, aggregateType: "BookingOpportunity", aggregateId: id, action: wasHeld ? "booking.hold_updated" : "booking.hold_placed",
        actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
        metadata: { date: input.date, expiresOn: input.expiresOn, acknowledgedConflicts: blocking.map((conflict) => conflict.kind), ...(input.note ? { note: input.note } : {}) }
      } });
      return { opportunity: await tx.bookingOpportunity.findFirstOrThrow({ where: { id, artistId } }), conflicts };
    });
  }

  /** Let the date go. The booking goes back to offer; closing it stays a person's call. */
  async release(artistId: string, id: string, actor: Actor) {
    return this.serializable(async (tx) => {
      const existing = await this.lock(tx, artistId, id);
      if (existing.stage !== BookingStage.hold) throw new BadRequestException("This booking is not on hold.");
      return { opportunity: await releaseBookingHold(tx, artistId, id, actor) };
    });
  }
}

export async function closeHoldTasks(tx: Tx, artistId: string, id: string, keep?: string) {
  await tx.task.updateMany({
    where: { artistId, sourceKey: { startsWith: `${HOLD_TASK_PREFIX}${id}:`, ...(keep ? { not: keep } : {}) }, status: { not: TaskStatus.done } },
    data: { status: TaskStatus.done }
  });
}

/** Release a held opportunity inside the caller's transaction. */
export async function releaseBookingHold(tx: Tx, artistId: string, id: string, actor: Actor) {
  const opportunity = await tx.bookingOpportunity.update({
    where: { id, artistId, stage: BookingStage.hold },
    data: { stage: BookingStage.offer, holdExpiresOn: null }
  });
  await closeHoldTasks(tx, artistId, id);
  await tx.auditEvent.create({ data: {
    artistId, aggregateType: "BookingOpportunity", aggregateId: id, action: "booking.stage_changed",
    actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: { from: BookingStage.hold, to: BookingStage.offer }
  } });
  await tx.auditEvent.create({ data: {
    artistId, aggregateType: "BookingOpportunity", aggregateId: id, action: "booking.hold_released",
    actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
    metadata: { date: opportunity.targetDate ? dateOnly(opportunity.targetDate) : null }
  } });
  return opportunity;
}

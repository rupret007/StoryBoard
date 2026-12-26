import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { BOOKING_STAGE_STALE_MESSAGE, dateTimeLocalToIso, isValidIanaTimeZone, nextBookingStages, type PitchShow } from "@storyboard/shared";
import { Prisma } from "../generated/prisma/client";
import { BookingStage } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { queueShowCalendarApproval } from "../operations/calendar-approval";
import { prepareShowPromotionIfReady } from "../operations/prepare-show-promotion";
import { dateOnly, eventLocalDate } from "../operations/member-unavailability";
import { assertShowDateReviewed, opportunityDateConflicts, opportunityDatesConflicts } from "./opportunity-conflicts";
import { PrismaService } from "../prisma/prisma.service";
import { anotherShowThatDay } from "./booking-pipeline-actions";
import { linkPitchForBooking } from "./pitch-booking";
import { bookedDetails, finishBooking } from "./booked-checklist";
import { assertVenueHoldCanConfirm } from "./venue-hold-review";
import type {
  BookedOpportunityInput,
  BookingOpportunityCreateInput,
  BookingOpportunityPatchInput,
  BookingOpportunityStageInput
} from "./booking-opportunity.schema";

/** Same window `defaultEventDurationMs` uses so Calendar logistics has an end. */
const DEFAULT_SHOW_DURATION_MS = 2 * 60 * 60 * 1000;

async function bandShowTimezone(tx: Prisma.TransactionClient, artistId: string) {
  const settings = await tx.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
  return settings?.timezone && isValidIanaTimeZone(settings.timezone) ? settings.timezone : "UTC";
}

@Injectable()
export class BookingOpportunitiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService
  ) {}

  list(artistId: string) {
    return this.prisma.client.bookingOpportunity.findMany({
      where: { artistId },
      include: { venue: true, ...bookedDetails(artistId) },
      orderBy: { updatedAt: "desc" }
    });
  }

  async get(artistId: string, id: string) {
    const row = await this.prisma.client.bookingOpportunity.findFirst({
      where: { id, artistId },
      include: { venue: true, ...bookedDetails(artistId) }
    });
    if (!row) {
      throw new NotFoundException("Booking opportunity not found");
    }
    return row;
  }

  async previewConflicts(artistId: string, input: { date: string; excludeOpportunityId?: string }) {
    return { date: input.date, conflicts: await opportunityDateConflicts(this.prisma.client, artistId, input) };
  }

  async conflicts(artistId: string, id: string) {
    const row = await this.get(artistId, id);
    return row.targetDate
      ? this.previewConflicts(artistId, { date: dateOnly(row.targetDate), excludeOpportunityId: id })
      : { date: null, conflicts: [] };
  }

  async batchConflicts(artistId: string, ids: string[]) {
    const rows = await this.prisma.client.bookingOpportunity.findMany({
      where: { artistId, id: { in: ids } },
      select: { id: true, targetDate: true }
    });
    const dated = rows.flatMap(({ id, targetDate }) => targetDate ? [{ date: dateOnly(targetDate), excludeOpportunityId: id }] : []);
    const conflicts = await opportunityDatesConflicts(this.prisma.client, artistId, dated);
    const byId = new Map(dated.map(({ excludeOpportunityId }, index) => [excludeOpportunityId, conflicts[index]]));
    return Object.fromEntries(rows.map(({ id, targetDate }) => [id, {
      date: targetDate ? dateOnly(targetDate) : null,
      conflicts: byId.get(id) ?? []
    }]));
  }

  private async assertVenueBelongsToArtist(
    artistId: string,
    venueId: string
  ): Promise<void> {
    const venue = await this.prisma.client.venue.findFirst({
      where: { id: venueId, artistId },
      select: { id: true }
    });
    if (!venue) {
      throw new NotFoundException("Venue not found");
    }
  }

  async create(
    artistId: string,
    data: BookingOpportunityCreateInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null
  ) {
    if (data.venueId != null) {
      await this.assertVenueBelongsToArtist(artistId, data.venueId);
    }
    const row = await this.prisma.client.bookingOpportunity.create({
      data: {
        artistId,
        title: data.title,
        venueId: data.venueId ?? null,
        stage: data.stage ?? BookingStage.target,
        targetDate: data.targetDate ? new Date(data.targetDate) : null,
        marketNotes: data.marketNotes ?? null
      },
      include: { venue: true }
    });
    await this.audit.log({
      artistId,
      aggregateType: "BookingOpportunity",
      aggregateId: row.id,
      action: "booking.created",
      actorLabel,
      actorOperatorId: actorOperatorId ?? null,
      metadata: { title: row.title, stage: row.stage }
    });
    return row;
  }

  async updateStage(
    artistId: string,
    id: string,
    input: BookingOpportunityStageInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null,
    onConfirmed?: (newlyConfirmed: boolean) => void
  ) {
    const expectedVersion = new Date(input.expectedUpdatedAt);
    if (!Number.isFinite(expectedVersion.getTime())) {
      throw new BadRequestException("A valid opportunity version is required");
    }
    let confirmedEventId: string | undefined;
    const updated = await this.stageTransaction(async (tx) => {
      const existing = await this.loadForStage(tx, artistId, id);
      if (existing.updatedAt.getTime() !== expectedVersion.getTime()) {
        throw new ConflictException(BOOKING_STAGE_STALE_MESSAGE);
      }
      if (existing.stage === input.stage) return existing;
      if (!nextBookingStages(existing.stage).includes(input.stage)) throw new BadRequestException("Invalid booking stage transition");
      const linked = input.stage === "confirmed" ? await this.linkedEvent(tx, artistId, id) : undefined;
      const eventDay = linked && linked.status !== "cancelled" ? eventLocalDate(linked) : null;
      const day = eventDay ?? (existing.targetDate && dateOnly(existing.targetDate));
      const acknowledgedConflicts = day && (input.stage === "hold" || input.stage === "confirmed")
        ? await assertShowDateReviewed(tx, artistId, { date: day, excludeOpportunityId: id }, input.acknowledgeConflicts) : [];
      const actor = { actorLabel: actorLabel ?? null, actorOperatorId: actorOperatorId ?? null };
      const event = await this.applyStage(tx, existing, input.stage, actor, undefined, linked, acknowledgedConflicts, day) ?? linked;
      // An unchanged stage returned above, so reaching here is a real move.
      onConfirmed?.(input.stage === BookingStage.confirmed);
      if (event && this.approvals) await queueShowCalendarApproval(tx, this.approvals, artistId, event, actor);
      if (input.stage === BookingStage.confirmed) confirmedEventId = event?.id;
      return tx.bookingOpportunity.findFirstOrThrow({ where: { id, artistId }, include: { venue: true } });
    });
    if (input.stage === BookingStage.confirmed) {
      await prepareShowPromotionIfReady(this.prisma, this.approvals, this.audit, artistId, confirmedEventId, actorOperatorId, actorLabel);
    }
    return updated;
  }

  async bookPitch(
    artistId: string, campaignId: string, recipientId: string, show: PitchShow,
    actor: { actorLabel: string; actorOperatorId: string }
  ) {
    const start = dateTimeLocalToIso(`${show.date}T${show.time}`, show.timezone);
    if (!start.ok) throw new BadRequestException(start.message);
    const eventId = await this.stageTransaction(async (tx) => {
      const { pitch, opportunityId, confirmed } = await linkPitchForBooking(tx, artistId, campaignId, recipientId, show);
      if (confirmed) {
        if (confirmed.startsAt?.toISOString() !== start.value || confirmed.timezone !== show.timezone ||
            confirmed.title.trim() !== show.title) {
          throw new ConflictException("A confirmed show is already linked. Check its title, time and timezone in Shows.");
        }
        const { feeMinor, notes } = show;
        const currency = show.currency ?? confirmed.currency;
        const addFee = feeMinor !== undefined && confirmed.guaranteeMinor === null;
        if (!addFee && ((feeMinor !== undefined && confirmed.guaranteeMinor !== feeMinor) || confirmed.currency !== currency)) {
          throw new ConflictException("The fee or currency differs from the confirmed show. Check the fee in Shows.");
        }
        // A confirmation can append a note to the hold's production notes. Recognize it on retries.
        const priorNotes = confirmed.productionNotes;
        const addNotes = notes && priorNotes !== notes && !priorNotes?.endsWith(`\n${notes}`);
        if (pitch.status === "booked") {
          if (addFee || addNotes) throw new ConflictException("This pitch is already booked. Update its fee or notes in Shows.");
          return confirmed.id;
        }
        if (addFee || addNotes) await tx.bandEvent.update({
          where: { artistId, id: confirmed.id },
          data: {
            ...(addFee && { guaranteeMinor: feeMinor, currency }),
            ...(addNotes && { productionNotes: [priorNotes, notes].filter(Boolean).join("\n") })
          }
        });
        if (feeMinor !== undefined) await tx.bookingOpportunity.update({
          where: { artistId, id: opportunityId },
          data: { proposedFeeMinor: feeMinor, proposedCurrency: currency }
        });
      }
      const event = confirmed ?? (await this.bookedWithin(tx, artistId, opportunityId, {
        date: start.value, feeMinor: show.feeMinor, currency: show.currency, notes: show.notes,
        acknowledgeConflicts: show.acknowledgeConflicts,
        pitch: { title: show.title, timezone: show.timezone }
      }, actor)).event;
      await tx.bookingCampaignRecipient.update({
        where: { id: recipientId, campaignId, status: pitch.status },
        data: { opportunityId, status: "booked", followUpDueAt: null }
      });
      if (pitch.followUpTaskId) await tx.task.updateMany({
        where: { id: pitch.followUpTaskId, artistId, status: { not: "done" } }, data: { status: "done" }
      });
      await this.audit.log({
        artistId, ...actor, aggregateType: "BookingCampaignRecipient", aggregateId: recipientId,
        action: "booking_campaign.recipient_updated",
        metadata: { campaignId, from: pitch.status, status: "booked", opportunityId, eventId: event.id,
          venueId: event.venueId, date: show.date, timezone: show.timezone, startsAt: start.value }
      }, tx);
      return event.id;
    }, 2);
    await prepareShowPromotionIfReady(this.prisma, this.approvals, this.audit, artistId, eventId, actor.actorOperatorId, actor.actorLabel);
    return { id: recipientId, status: "booked", eventId };
  }

  async booked(
    artistId: string, id: string, input: BookedOpportunityInput, actorLabel: string, actorOperatorId: string,
    onConfirmed?: (newlyConfirmed: boolean) => void
  ) {
    const booked = await this.stageTransaction((tx) => this.bookedWithin(tx, artistId, id, input, { actorLabel, actorOperatorId }, onConfirmed), 1);
    await prepareShowPromotionIfReady(this.prisma, this.approvals, this.audit, artistId, booked.event?.id, actorOperatorId, actorLabel);
    return booked;
  }

  /**
   * "Booked it" inside the caller's serializable transaction (used when a deal
   * is accepted). Idempotent: a second call returns the existing booking.
   */
  async bookedWithin(
    tx: Prisma.TransactionClient, artistId: string, id: string,
    input: Omit<BookedOpportunityInput, "feeMinor"> & {
      feeMinor?: number | null | undefined;
      pitch?: { timezone: string; title: string };
    },
    actor: { actorLabel: string; actorOperatorId: string },
    onConfirmed?: (newlyConfirmed: boolean) => void
  ) {
    const existing = await this.loadForStage(tx, artistId, id);
    const prior = await tx.auditEvent.findFirst({
      where: { artistId, aggregateType: "BookingOpportunity", aggregateId: id, action: "booking.booked" },
      select: { id: true }
    });
    // Pitch retries have already matched the live confirmed show. An old audit alone cannot confirm a pitch.
    if (prior && input.pitch) throw new ConflictException("The linked show is no longer confirmed. Check it in Shows.");
    onConfirmed?.(!prior && existing.stage !== BookingStage.confirmed);
    if (!prior) {
      const linked = await this.linkedEvent(tx, artistId, id);
      if (linked && (linked.status === "completed" || linked.status === "cancelled")) {
        throw new ConflictException("The linked show is already completed or cancelled");
      }
      const dateOnlyInput = input.date.length === 10;
      const targetDate = new Date(dateOnlyInput ? `${input.date}T12:00:00.000Z` : input.date);
      const recordedZone = linked?.timezone?.trim();
      const timezone = input.pitch?.timezone ?? (dateOnlyInput ? undefined : recordedZone && isValidIanaTimeZone(recordedZone)
        ? recordedZone : await bandShowTimezone(tx, artistId));
      // Review the show's local day: the saved timezone for a timed show, the entered day for a date-only one.
      const day = timezone ? eventLocalDate({ startsAt: targetDate, timezone })! : input.date.slice(0, 10);
      const linkedDay = dateOnlyInput && linked ? eventLocalDate(linked) : null;
      if (linkedDay && linkedDay !== day) {
        throw new ConflictException("Update the linked show's date and time before confirming a different day");
      }
      const recordedStart = dateOnlyInput ? linked?.startsAt ?? null : null;
      if (await anotherShowThatDay(tx, artistId, existing, day)) {
        throw new ConflictException("Another show is already booked that day");
      }
      const acknowledgedConflicts = await assertShowDateReviewed(tx, artistId, { date: day, excludeOpportunityId: id }, input.acknowledgeConflicts);
      const terms = {
        ...(input.feeMinor !== undefined && { proposedFeeMinor: input.feeMinor }),
        ...(input.currency && { proposedCurrency: input.currency })
      };
      const currency = input.currency ?? linked?.currency ?? existing.proposedCurrency;
      const productionNotes = [linked?.productionNotes, input.notes,
        input.setLengthMinutes && `Set length: ${input.setLengthMinutes} minutes`].filter(Boolean).join("\n");
      const recordedEnd = linked?.endsAt;
      const eventInput = {
        // A day on the opportunity anchors the checklist. Show times stay on the linked event.
        startsAt: dateOnlyInput ? recordedStart : targetDate,
        ...(timezone && {
          endsAt: recordedEnd && recordedEnd <= targetDate ? null : recordedEnd ?? (input.pitch ? null : new Date(+targetDate + DEFAULT_SHOW_DURATION_MS)),
          timezone
        }),
        ...(input.pitch && { title: input.pitch.title, venueId: existing.venueId, locationName: existing.venue?.name ?? null }),
        guaranteeMinor: input.feeMinor !== undefined ? input.feeMinor : linked?.guaranteeMinor ?? existing.proposedFeeMinor,
        ...(currency && { currency }),
        ...(input.loadInTime && { loadInAt: new Date(input.loadInTime.length === 5 ? `${day}T${input.loadInTime}:00Z` : input.loadInTime) }),
        ...(productionNotes && { productionNotes })
      };
      const event = await this.applyStage(tx, existing, BookingStage.confirmed, actor,
        { opportunity: { targetDate: input.pitch ? new Date(`${day}T12:00:00Z`) : targetDate, ...terms }, event: eventInput }, linked, acknowledgedConflicts, day);
      if (!event) throw new NotFoundException("Linked event not found");
      if (this.approvals && (!dateOnlyInput || recordedStart)) {
        await queueShowCalendarApproval(tx, this.approvals, artistId, event, actor);
      }
      await finishBooking(tx, this.audit, existing, { id: event.id, startsAt: new Date(day) }, actor, acknowledgedConflicts, input.pitch ? "pitch" : "venue");
    }
    const opportunity = await tx.bookingOpportunity.findFirstOrThrow({
      where: { id, artistId }, include: { venue: true, ...bookedDetails(artistId) }
    });
    const event = await this.linkedEvent(tx, artistId, id);
    if (!event) throw new NotFoundException("Linked event not found");
    return { opportunity, event, tasks: opportunity.tasks };
  }

  private async stageTransaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>, retries = 0): Promise<T> {
    try {
      return await this.prisma.client.$transaction(run, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && (error.code === "P2034" || error.code === "P2002")) {
        if (retries) return this.stageTransaction(run, retries - 1);
        throw new ConflictException(BOOKING_STAGE_STALE_MESSAGE);
      }
      throw error;
    }
  }

  private async loadForStage(tx: Prisma.TransactionClient, artistId: string, id: string) {
    const existing = await tx.bookingOpportunity.findFirst({ where: { id, artistId }, include: { venue: true } });
    if (!existing) throw new NotFoundException("Booking opportunity not found");
    return existing;
  }

  private async linkedEvent(tx: Prisma.TransactionClient, artistId: string, id: string) {
    const event = await tx.bandEvent.findUnique({ where: { opportunityId: id, artistId } });
    if (event && event.artistId !== artistId) throw new NotFoundException("Linked event not found");
    return event;
  }

  private async applyStage(
    tx: Prisma.TransactionClient, existing: Awaited<ReturnType<BookingOpportunitiesService["loadForStage"]>>,
    stage: BookingStage, actor: { actorLabel: string | null; actorOperatorId: string | null },
    booked?: { opportunity: Prisma.BookingOpportunityUpdateManyMutationInput; event: Partial<Prisma.BandEventCreateManyInput> },
    linked?: Awaited<ReturnType<BookingOpportunitiesService["linkedEvent"]>>,
    acknowledgedConflicts: string[] = [],
    showDay?: string | null
  ) {
    const { id, artistId, updatedAt } = existing;
    const changed = existing.stage !== stage;
    if (!changed && !booked) return;
    if (changed && !nextBookingStages(existing.stage).includes(stage)) {
      throw new BadRequestException("Invalid booking stage transition");
    }
    // Review venue-hold evidence for the day being confirmed (a date-only Booked it has no start time).
    const reviewedDay = showDay ?? (existing.targetDate ? dateOnly(existing.targetDate) : null);
    if (stage === BookingStage.confirmed && reviewedDay) {
      await assertVenueHoldCanConfirm(tx, artistId, existing, reviewedDay);
    }
    const updated = await tx.bookingOpportunity.updateMany({
      where: { id, artistId, updatedAt, stage: existing.stage },
      data: { ...booked?.opportunity, stage, updatedAt: new Date(Math.max(Date.now(), updatedAt.getTime() + 1)) }
    });
    if (updated.count !== 1) throw new ConflictException(BOOKING_STAGE_STALE_MESSAGE);

    let event;
    const existingEvent = stage === BookingStage.confirmed
      ? (linked === undefined ? await this.linkedEvent(tx, artistId, id) : linked) : null;
    if (stage === BookingStage.confirmed && !existingEvent) {
      event = await tx.bandEvent.create({ data: {
        startsAt: existing.targetDate,
        artistId, opportunityId: id, venueId: existing.venueId, type: "gig", status: "confirmed",
        title: existing.title, locationName: existing.venue?.name ?? null, ...booked?.event
      } });
    } else if (existingEvent && (booked || (existingEvent.type === "gig" &&
        (existingEvent.status === "draft" || existingEvent.status === "hold")))) {
      event = await tx.bandEvent.update({
        where: { id: existingEvent.id, artistId }, data: { ...booked?.event, status: "confirmed" }
      });
    }
    if (event && existingEvent?.status !== "confirmed") await this.audit.log({
      artistId, aggregateType: "BandEvent", aggregateId: event.id,
      action: "event.confirmed_from_opportunity", ...actor, metadata: { opportunityId: id }
    }, tx);
    if (changed) await this.audit.log({
      artistId, aggregateType: "BookingOpportunity", aggregateId: id,
      action: "booking.stage_changed", ...actor, actorOperatorId: actor.actorOperatorId ?? null,
      metadata: { from: existing.stage, to: stage, expectedUpdatedAt: updatedAt.toISOString(), ...(acknowledgedConflicts.length && { acknowledgedConflicts }) }
    }, tx);
    return event;
  }

  async patch(
    artistId: string,
    id: string,
    data: BookingOpportunityPatchInput,
    actorLabel?: string | null,
    actorOperatorId?: string | null
  ) {
    await this.get(artistId, id);
    if (data.venueId != null) {
      await this.assertVenueBelongsToArtist(artistId, data.venueId);
    }
    const patchData: Prisma.BookingOpportunityUncheckedUpdateInput = {};
    if (data.title !== undefined) {
      patchData.title = data.title;
    }
    if (data.venueId !== undefined) {
      patchData.venueId = data.venueId;
    }
    if (data.marketNotes !== undefined) {
      patchData.marketNotes = data.marketNotes;
    }
    if (data.targetDate !== undefined) {
      patchData.targetDate = data.targetDate
        ? new Date(data.targetDate)
        : null;
    }
    const row = await this.prisma.client.bookingOpportunity.update({
      where: { id },
      data: patchData,
      include: { venue: true }
    });
    await this.audit.log({
      artistId,
      aggregateType: "BookingOpportunity",
      aggregateId: row.id,
      action: "booking.updated",
      actorLabel,
      actorOperatorId: actorOperatorId ?? null,
      metadata: data as Record<string, unknown>
    });
    return row;
  }
}

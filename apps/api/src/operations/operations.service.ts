import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { z } from "zod";
import { MONEY_MINOR_MAX, timeOffSummary, isPitchTemplateKind, pitchTemplateKinds, splitPitchTemplate, starterPitchTemplates, templateVariableErrors, isValidIanaTimeZone } from "@storyboard/shared";
import { AFTER_SHOW_STALE_WRITE_MESSAGE, SHOW_STALE_WRITE_MESSAGE, afterShowFactsEqual, afterShowFactsRecorded, afterShowWriteAllowed, allocateSettlementSplits, eventAfterShowPatchSchema, eventCreateSchema, eventPatchSchema, eventParticipantSchema, eventScheduleItemCreateSchema, eventScheduleItemPatchSchema, eventLiveSetPositionSchema, OPS_AFTER_SHOW_POLICY_VERSION, songCreateSchema, songPatchSchema, setlistCreateSchema, setlistPatchSchema, projectCreateSchema, projectPatchSchema, dealCreateSchema, dealPatchSchema, invoiceCreateSchema, invoicePatchSchema, paymentRecordSchema, expenseCreateSchema, expensePatchSchema, settlementCreateSchema, settlementPatchSchema, settlementSnapshotBody, summarizeSetlist, catalogImportRequestSchema, planCatalogImport, reconcileCatalogImport, describeWorkspaceCatalogStatus, projectOpsLiveRun } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { ApprovalStatus, InvoiceStatus, SettlementStatus, type BandEventStatus } from "../generated/prisma/enums";
import { ApprovalsService } from "../approvals/approvals.service";
import { AuditService } from "../audit/audit.service";
import { assertShowDateReviewed } from "../booking/opportunity-conflicts";
import { isAbortedSerialization, pauseBeforeReplay, SHOW_SAVE_ATTEMPTS } from "../lib/aborted-serialization";
import { PrismaService } from "../prisma/prisma.service";
import { dateOnly, eventLocalDate, schedulingConflicts, timeOffInclude, type EventConflictInput, type TimeOffCreate, type TimeOffQuery } from "./member-unavailability";
import { expandRules, ruleDates, type TimeOffRuleCreate } from "./time-off-rules";
import { buildAgreementPdf } from "./agreement-pdf";
import { renderTextPdf } from "./simple-pdf";
import { defaultEventDurationMs, effectiveEnd, eventOverlapConflicts, openRehearsalSlots, rehearsalCandidates, type RehearsalCreate, type RehearsalQuery, type RehearsalSlot, type RehearsalSuggestionQuery } from "./rehearsal-schedule";
import { calendarCandidateStarts, type EventCalendarQuery } from "./event-calendar";
import { deterministicShowReadiness } from "./event-readiness";
import { inactivePeopleWhenNoneActive } from "./inactive-people";
import { deterministicEventDayOf } from "./event-day-of";
import { deterministicProjectReadiness, PROJECT_PLAN_VERSION, projectPlanTemplate } from "./project-plan";
import { SHOW_ADVANCE_VERSION, showAdvanceSourceKey, showAdvanceTaskSpecs } from "./show-advance";
import { EVENT_LOGISTICS_POLICY_VERSION, assessEventLogistics, eventLogisticsCalendarInclude, planEventLogisticsApprovals } from "./event-logistics";
import { queueShowCalendarApproval } from "./calendar-approval";
import { prepareShowPromotionIfReady } from "./prepare-show-promotion";
import { summarizeMerchSales } from "./merch.service";

type EventCreate = z.infer<typeof eventCreateSchema>;
type EventPatch = z.infer<typeof eventPatchSchema>;
type EventLiveSetPosition = z.infer<typeof eventLiveSetPositionSchema>;
type EventAfterShowPatch = z.infer<typeof eventAfterShowPatchSchema>;
type ParticipantInput = z.infer<typeof eventParticipantSchema>;
type EventScheduleItemCreate = z.infer<typeof eventScheduleItemCreateSchema>;
type EventScheduleItemPatch = z.infer<typeof eventScheduleItemPatchSchema>;
type SongCreate = z.infer<typeof songCreateSchema>;
type SongPatch = z.infer<typeof songPatchSchema>;
type SetlistCreate = z.infer<typeof setlistCreateSchema>;
type SetlistPatch = z.infer<typeof setlistPatchSchema>;
type ProjectCreate = z.infer<typeof projectCreateSchema>;
type ProjectPatch = z.infer<typeof projectPatchSchema>;
type DealCreate = z.infer<typeof dealCreateSchema>;
type DealPatch = z.infer<typeof dealPatchSchema>;
type InvoiceCreate = z.infer<typeof invoiceCreateSchema>;
type InvoicePatch = z.infer<typeof invoicePatchSchema>;
type PaymentInput = z.infer<typeof paymentRecordSchema>;
type ExpenseCreate = z.infer<typeof expenseCreateSchema>;
type ExpensePatch = z.infer<typeof expensePatchSchema>;
type SettlementCreate = z.infer<typeof settlementCreateSchema>;
type SettlementPatch = z.infer<typeof settlementPatchSchema>;
type CatalogImportInput = z.infer<typeof catalogImportRequestSchema>;

export const documentTemplateKindSchema = z.enum(["agreement", "invoice", "settlement", ...pitchTemplateKinds]);
type DocumentTemplateKind = z.infer<typeof documentTemplateKindSchema>;
const templateCreateSchema = z.object({
  kind: documentTemplateKindSchema,
  name: z.string().trim().min(1).max(160),
  bodyTemplate: z.string().trim().min(1).max(30_000)
}).strict().superRefine(({ kind, bodyTemplate }, ctx) => {
  if (!isPitchTemplateKind(kind)) return;
  const pitch = splitPitchTemplate(kind, bodyTemplate);
  const errors = [
    ...templateVariableErrors(pitch.subjectTemplate),
    ...templateVariableErrors(pitch.bodyTemplate)
  ];
  if (!pitch.subjectTemplate || pitch.subjectTemplate.length > 240) {
    errors.push("A pitch subject must have 1-240 characters.");
  }
  if (!pitch.bodyTemplate || pitch.bodyTemplate.length > 12_000) {
    errors.push("A pitch body must have 1-12,000 characters.");
  }
  for (const message of errors) ctx.addIssue({ code: "custom", path: ["bodyTemplate"], message });
});
type TemplateCreate = z.infer<typeof templateCreateSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function prismaErrorCode(error: unknown) {
  return isRecord(error) && typeof error.code === "string" ? error.code : null;
}

function invoiceStatusFromRecordedPayments(
  paidMinor: number,
  totalMinor: number,
  requested: InvoiceStatus | undefined,
  current: InvoiceStatus
) {
  if (current === InvoiceStatus.voided) {
    if (requested && requested !== InvoiceStatus.voided) throw new BadRequestException("Voided invoices are immutable");
    return InvoiceStatus.voided;
  }
  if (requested === InvoiceStatus.voided) {
    if (paidMinor > 0) throw new BadRequestException("Cannot void an invoice with recorded payments");
    return InvoiceStatus.voided;
  }
  if (paidMinor > 0 && paidMinor === totalMinor) {
    if (requested && requested !== InvoiceStatus.paid) throw new BadRequestException("Invoice payment status comes from recorded payments");
    return InvoiceStatus.paid;
  }
  if (paidMinor > 0) {
    if (requested && requested !== InvoiceStatus.partially_paid) throw new BadRequestException("Invoice payment status comes from recorded payments");
    return InvoiceStatus.partially_paid;
  }
  if (requested === InvoiceStatus.paid || requested === InvoiceStatus.partially_paid) throw new BadRequestException("Invoice payment status comes from recorded payments");
  return requested ?? current;
}

function isSerializationConflict(error: unknown) {
  return prismaErrorCode(error) === "P2034" || error instanceof ConflictException;
}

const dateFields = new Set(["startsAt","endsAt","loadInAt","soundcheckAt","doorsAt","setAt","curfewAt","depositDueAt","balanceDueAt","dueAt","performanceDate","expiresAt"]);
// Every fact the show card and Manage readiness details save.
const showEditorFacts = ["status","venueId","locationName","address","contactId","setlistId","startsAt","endsAt","loadInAt","soundcheckAt","doorsAt","setAt","curfewAt","timezone","guaranteeMinor","depositMinor","productionNotes","stagePlotUrl","inputListUrl","techRiderUrl"] as const;
/** Moves only with the facts above. updatedAt also moves for after-show facts, the live song and calendar links, which no open draft can undo. */
function showFactsVersion(event: Partial<Record<(typeof showEditorFacts)[number], unknown>>) {
  return createHash("sha256").update(JSON.stringify(showEditorFacts.map((fact) => event[fact] ?? null))).digest("hex").slice(0, 16);
}
const eventDetailInclude = (artistId: string) => ({
  venue: { where: { artistId }, include: { primaryContact: { where: { artistId }, ...eventLogisticsCalendarInclude.venue.select.primaryContact } } },
  contact: { where: { artistId } },
  opportunity: true,
  project: true,
  setlist: { include: { items: { include: { song: true }, orderBy: { sortOrder: "asc" as const } } } },
  participants: { include: { bandMember: true } },
  schedule: { orderBy: { sortOrder: "asc" as const } },
  tasks: { include: { bandMember: true } },
  deals: { include: { agreements: { orderBy: { version: "desc" as const } }, invoices: { include: { payments: true } } } },
  invoices: { include: { payments: true } },
  expenses: true,
  settlement: { include: { splits: { include: { bandMember: true } } } },
  approvals: { where: { artistId, sourceKey: { startsWith: `${EVENT_LOGISTICS_POLICY_VERSION}:` } }, include: { reconciliations: { select: { outcome: true, createdAt: true } } }, orderBy: { createdAt: "asc" as const } }
} as const);
const projectDetailInclude = { goal: true, events: true, tasks: { include: { bandMember: true }, orderBy: [{ dueAt: "asc" as const }, { createdAt: "asc" as const }] }, expenses: { orderBy: { incurredAt: "desc" as const } } } satisfies Prisma.ArtistProjectInclude;
function cleanDates(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined).map(([key, value]) => [key, dateFields.has(key) && typeof value === "string" ? new Date(value) : value]));
}

const AGREEMENT_SHOW_ZONE = "America/Chicago";

/** Calendar date in the show's zone. Evening Central instants stay on that day, with no UTC label. */
function agreementShowDate(instant: Date, timezone: string | null | undefined) {
  const recorded = timezone?.trim();
  const zone = recorded && isValidIanaTimeZone(recorded) ? recorded : AGREEMENT_SHOW_ZONE;
  return eventLocalDate({ startsAt: instant, timezone: zone }) ?? instant.toISOString().slice(0, 10);
}

function withoutCatalogSourceKey(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([key]) => key !== "sourceKey"));
}

type EventTimeline = { startsAt: Date | null; endsAt: Date | null; loadInAt: Date | null; soundcheckAt: Date | null; doorsAt: Date | null; setAt: Date | null; curfewAt: Date | null };
function eventDate(value: string | null | undefined, fallback: Date | null = null) { return value === undefined ? fallback : value === null ? null : new Date(value); }
function validateEventTimeline(input: EventCreate | EventPatch, existing?: EventTimeline) {
  const timeline: EventTimeline = {
    startsAt: eventDate(input.startsAt, existing?.startsAt),
    endsAt: eventDate(input.endsAt, existing?.endsAt),
    loadInAt: eventDate(input.loadInAt, existing?.loadInAt),
    soundcheckAt: eventDate(input.soundcheckAt, existing?.soundcheckAt),
    doorsAt: eventDate(input.doorsAt, existing?.doorsAt),
    setAt: eventDate(input.setAt, existing?.setAt),
    curfewAt: eventDate(input.curfewAt, existing?.curfewAt)
  };
  if (timeline.startsAt && timeline.endsAt && timeline.endsAt <= timeline.startsAt) throw new BadRequestException("Event end must be after its start");
  const schedule = [
    ["Load-in", timeline.loadInAt],
    ["Soundcheck", timeline.soundcheckAt],
    ["Doors", timeline.doorsAt],
    ["Set time", timeline.setAt],
    ["Curfew", timeline.curfewAt]
  ].filter((item): item is [string, Date] => item[1] instanceof Date);
  for (let index = 1; index < schedule.length; index += 1) {
    const previous = schedule[index - 1]!;
    const current = schedule[index]!;
    if (current[1] < previous[1]) throw new BadRequestException(`${previous[0]} must be before ${current[0].toLowerCase()}`);
  }
}

@Injectable()
export class OperationsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly approvals: ApprovalsService) {}

  private async auditWrite(artistId: string, type: string, id: string, action: string, actorLabel: string, actorOperatorId: string, metadata: Record<string, unknown>) { await this.audit.log({ artistId, aggregateType: type, aggregateId: id, action, actorLabel, actorOperatorId, metadata }); }
  private async assertArtistRecord(kind: "venue"|"contact"|"opportunity"|"project"|"setlist"|"goal"|"event"|"member"|"deal"|"invoice"|"settlement", artistId: string, id: string) {
    const where = { id, artistId }; let row: { id: string } | null = null;
    if (kind === "venue") row = await this.prisma.client.venue.findFirst({ where, select: { id: true } });
    else if (kind === "contact") row = await this.prisma.client.contact.findFirst({ where, select: { id: true } });
    else if (kind === "opportunity") row = await this.prisma.client.bookingOpportunity.findFirst({ where, select: { id: true } });
    else if (kind === "project") row = await this.prisma.client.artistProject.findFirst({ where, select: { id: true } });
    else if (kind === "setlist") row = await this.prisma.client.setlist.findFirst({ where, select: { id: true } });
    else if (kind === "goal") row = await this.prisma.client.managerGoal.findFirst({ where, select: { id: true } });
    else if (kind === "event") row = await this.prisma.client.bandEvent.findFirst({ where, select: { id: true } });
    else if (kind === "member") row = await this.prisma.client.bandMember.findFirst({ where, select: { id: true } });
    else if (kind === "deal") row = await this.prisma.client.dealOffer.findFirst({ where, select: { id: true } });
    else if (kind === "invoice") row = await this.prisma.client.invoice.findFirst({ where, select: { id: true } });
    else if (kind === "settlement") row = await this.prisma.client.settlement.findFirst({ where, select: { id: true } });
    if (!row) throw new NotFoundException("Record not found"); return row;
  }
  private async validateEventRelations(artistId: string, input: EventCreate | EventPatch) {
    if (input.opportunityId) await this.assertArtistRecord("opportunity", artistId, input.opportunityId);
    if (input.venueId) await this.assertArtistRecord("venue", artistId, input.venueId);
    if (input.contactId) await this.assertArtistRecord("contact", artistId, input.contactId);
    if (input.projectId) await this.assertArtistRecord("project", artistId, input.projectId);
    if (input.setlistId) await this.assertArtistRecord("setlist", artistId, input.setlistId);
  }

  async timeOff(artistId: string, { from, to }: TimeOffQuery) {
    const rows = await this.prisma.client.memberUnavailability.findMany({
      where: { artistId, ...(from ? { endsOn: { gte: new Date(from) } } : {}), ...(to ? { startsOn: { lte: new Date(to) } } : {}) },
      include: timeOffInclude,
      orderBy: [{ startsOn: "asc" }, { endsOn: "asc" }, { id: "asc" }]
    });
    return rows.map(({ bandMember, ...row }) => ({
      ...row, memberName: bandMember.name, startsOn: dateOnly(row.startsOn), endsOn: dateOnly(row.endsOn)
    }));
  }

  async addTimeOff(artistId: string, input: TimeOffCreate, actorLabel: string, actorOperatorId: string) {
    return this.prisma.client.$transaction(async (tx) => {
      const member = await tx.bandMember.findFirst({ where: { id: input.bandMemberId, artistId }, select: { name: true } });
      if (!member) throw new NotFoundException("Band member not found");
      const row = await tx.memberUnavailability.create({
        data: { artistId, bandMemberId: input.bandMemberId, startsOn: new Date(input.startsOn), endsOn: new Date(input.endsOn), note: input.note || null }
      });
      await this.audit.log({
        artistId, actorLabel, actorOperatorId, aggregateType: "MemberUnavailability", aggregateId: row.id,
        action: "member.unavailability_added", metadata: { bandMemberId: row.bandMemberId, startsOn: input.startsOn, endsOn: input.endsOn }
      }, tx);
      return { ...row, memberName: member.name, startsOn: input.startsOn, endsOn: input.endsOn };
    });
  }

  async removeTimeOff(artistId: string, id: string, actorLabel: string, actorOperatorId: string) {
    return this.prisma.client.$transaction(async (tx) => {
      const { count } = await tx.memberUnavailability.deleteMany({ where: { id, artistId } });
      if (!count) throw new NotFoundException("Time off not found");
      await this.audit.log({
        artistId, actorLabel, actorOperatorId, aggregateType: "MemberUnavailability", aggregateId: id,
        action: "member.unavailability_removed", metadata: {}
      }, tx);
      return { id };
    });
  }

  async timeOffRules(artistId: string, bandMemberId?: string) {
    if (bandMemberId) await this.assertArtistRecord("member", artistId, bandMemberId);
    const rows = await this.prisma.client.memberUnavailabilityRule.findMany({
      where: { artistId, ...(bandMemberId ? { bandMemberId } : {}) },
      include: timeOffInclude,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    return rows.map(({ bandMember, ...row }) => ({ ...ruleDates(row), memberName: bandMember.name, summary: timeOffSummary(row) }));
  }

  async addTimeOffRule(artistId: string, input: TimeOffRuleCreate, actorLabel: string, actorOperatorId: string) {
    const { bandMemberId, startsOn, untilOn, note, ...pattern } = input;
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const member = await tx.bandMember.findFirst({ where: { id: bandMemberId, artistId }, select: { name: true } });
        if (!member) throw new NotFoundException("Band member not found");
        const count = await tx.memberUnavailabilityRule.count({ where: { artistId, bandMemberId } });
        if (count >= 20) throw new ConflictException("A band member can have up to 20 recurring time-off rules");
        const row = await tx.memberUnavailabilityRule.create({
          data: { artistId, bandMemberId, ...pattern, startsOn: new Date(startsOn), untilOn: untilOn ? new Date(untilOn) : null, note: note || null }
        });
        await this.audit.log({
          artistId, actorLabel, actorOperatorId, aggregateType: "MemberUnavailabilityRule", aggregateId: row.id,
          action: "member.unavailability_rule_added", metadata: { bandMemberId, ...pattern, startsOn, untilOn: untilOn ?? null }
        }, tx);
        return { ...ruleDates(row), memberName: member.name, summary: timeOffSummary(row) };
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (prismaErrorCode(error) === "P2034") throw new ConflictException("Time-off rules changed concurrently. Try again.");
      throw error;
    }
  }

  async removeTimeOffRule(artistId: string, id: string, actorLabel: string, actorOperatorId: string) {
    return this.prisma.client.$transaction(async (tx) => {
      const { count } = await tx.memberUnavailabilityRule.deleteMany({ where: { id, artistId } });
      if (!count) throw new NotFoundException("Time-off rule not found");
      await this.audit.log({
        artistId, actorLabel, actorOperatorId, aggregateType: "MemberUnavailabilityRule", aggregateId: id,
        action: "member.unavailability_rule_removed", metadata: {}
      }, tx);
      return { id };
    });
  }

  private async conflictsForEvents(artistId: string, events: EventConflictInput[], { activeOnly = false } = {}) {
    const dated = events.map((event) => ({ day: eventLocalDate(event), throughDay: event.throughDay, participants: event.participants }));
    const days = dated.flatMap(({ day, throughDay }) => day ? [day, throughDay ?? day] : []).sort();
    const from = days[0];
    const to = days.at(-1);
    const memberScope = activeOnly ? { bandMember: { artistId, active: true } } : {};
    const [blocks, ruleRows] = from && to ? await Promise.all([
      this.prisma.client.memberUnavailability.findMany({
        where: { artistId, ...memberScope, startsOn: { lte: new Date(to) }, endsOn: { gte: new Date(from) } },
        include: timeOffInclude,
        orderBy: [{ startsOn: "asc" }, { endsOn: "asc" }, { id: "asc" }]
      }),
      this.prisma.client.memberUnavailabilityRule.findMany({
        where: { artistId, ...memberScope, startsOn: { lte: new Date(to) }, OR: [{ untilOn: null }, { untilOn: { gte: new Date(from) } }] },
        include: timeOffInclude,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      })
    ]) : [[], []];
    const rules = ruleRows.map(ruleDates);
    return dated.map(({ day, participants, throughDay }) => {
      const occurrences = day ? expandRules(rules, day, throughDay ?? day) : [];
      return schedulingConflicts(artistId, day, [...blocks, ...occurrences], participants, throughDay);
    });
  }

  async eventConflicts(artistId: string, id: string) {
    const event = await this.prisma.client.bandEvent.findFirst({
      where: { artistId, id },
      select: { startsAt: true, timezone: true, participants: { where: { response: "unavailable", bandMember: { artistId } }, select: { response: true, bandMember: { select: { id: true, name: true, artistId: true } } } } }
    });
    if (!event) throw new NotFoundException("Event not found");
    const [conflicts] = await this.conflictsForEvents(artistId, [event]);
    return conflicts ?? [];
  }

  async events(artistId: string) {
    const rows = await this.prisma.client.bandEvent.findMany({ where: { artistId }, include: { venue: eventDetailInclude(artistId).venue, contact: true, participants: { include: { bandMember: true } }, settlement: true, approvals: { where: { artistId, sourceKey: { startsWith: `${EVENT_LOGISTICS_POLICY_VERSION}:` } }, include: { reconciliations: { select: { outcome: true, createdAt: true } } }, orderBy: { createdAt: "asc" } } }, orderBy: [{ startsAt: "asc" }, { createdAt: "desc" }] });
    const conflicts = await this.conflictsForEvents(artistId, rows);
    return rows.map(({ approvals, ...event }, index) => ({
      ...event, factsVersion: showFactsVersion(event), conflicts: conflicts[index] ?? [],
      ...(event.type === "gig" ? { logisticsAssessment: assessEventLogistics(event, approvals) } : {})
    }));
  }
  async eventCalendar(artistId: string, window: EventCalendarQuery) {
    const rows = await this.prisma.client.bandEvent.findMany({
      where: { artistId, startsAt: calendarCandidateStarts(window) },
      select: {
        id: true, title: true, type: true, status: true, startsAt: true, endsAt: true,
        timezone: true, locationName: true, venue: { where: { artistId }, select: { name: true, city: true } }
      },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }]
    });
    return rows.flatMap(({ startsAt, venue, locationName, ...event }) => {
      if (!startsAt) return [];
      const localDate = eventLocalDate({ startsAt, timezone: event.timezone });
      if (!localDate || localDate < window.from || localDate > window.to) return [];
      const location = venue ?? (locationName ? { name: locationName, city: null } : null);
      return [{ ...event, startsAt, localDate, venue: location }];
    });
  }
  async event(artistId: string, id: string, db: Prisma.TransactionClient = this.prisma.client) {
    const row = await db.bandEvent.findFirst({ where: { id, artistId }, include: eventDetailInclude(artistId) });
    if (!row) throw new NotFoundException("Event not found");
    const { approvals, ...fields } = row;
    const event = { ...fields, factsVersion: showFactsVersion(fields) };
    return event.type === "gig" ? { ...event, logisticsAssessment: assessEventLogistics(event, approvals) } : event;
  }
  async eventReadiness(artistId: string, id: string, now = new Date()) {
    const [event, members] = await Promise.all([
      this.prisma.client.bandEvent.findFirst({ where: { id, artistId }, include: eventDetailInclude(artistId) }),
      this.prisma.client.bandMember.findMany({ where: { artistId, active: true }, select: { id: true, name: true } })
    ]);
    if (!event) throw new NotFoundException("Event not found");
    return deterministicShowReadiness(event, members, now, await inactivePeopleWhenNoneActive(this.prisma.client, artistId, members.length));
  }
  async eventDayOf(artistId: string, id: string, now = new Date()) {
    const [event, members] = await Promise.all([
      this.prisma.client.bandEvent.findFirst({ where: { id, artistId }, include: eventDetailInclude(artistId) }),
      this.prisma.client.bandMember.findMany({ where: { artistId, active: true }, select: { id: true, name: true, email: true, roles: true, instruments: true, active: true } })
    ]);
    if (!event) throw new NotFoundException("Event not found");
    const readiness = deterministicShowReadiness(event, members, now, await inactivePeopleWhenNoneActive(this.prisma.client, artistId, members.length));
    const { approvals, ...eventView } = event;
    const [conflicts] = await this.conflictsForEvents(artistId, [event]);
    return {
      conflicts: conflicts ?? [],
      event: eventView.type === "gig" ? { ...eventView, logisticsAssessment: assessEventLogistics(eventView, approvals) } : eventView,
      activeMembers: members,
      readiness,
      dayOf: deterministicEventDayOf(event, readiness, members, now),
      liveRun: projectOpsLiveRun({
        event,
        setlist: event.setlist,
        now
      })
    };
  }
  async eventReadinessList(artistId: string, days = 90, now = new Date(), statuses: BandEventStatus[] = ["draft", "hold", "confirmed"]) {
    const through = new Date(now.getTime() + days * 86400000);
    const [events, members] = await Promise.all([
      this.prisma.client.bandEvent.findMany({ where: { artistId, type: "gig", status: { in: statuses }, OR: [{ startsAt: { gte: now, lte: through } }, { status: "confirmed", startsAt: null }] }, include: eventDetailInclude(artistId), orderBy: [{ startsAt: "asc" }, { createdAt: "asc" }], take: 50 }),
      this.prisma.client.bandMember.findMany({ where: { artistId, active: true }, select: { id: true, name: true } })
    ]);
    const inactive = await inactivePeopleWhenNoneActive(this.prisma.client, artistId, members.length);
    return events.map((event) => ({ ...deterministicShowReadiness(event, members, now, inactive), timezone: event.timezone }));
  }
  private async rehearsalConflicts(artistId: string, slots: { id?: string; startsAt: Date; endsAt: Date | null; timezone: string | null }[], options?: { activeOnly: boolean }) {
    if (!slots.length) return [];
    const from = Math.min(...slots.map(({ startsAt }) => startsAt.getTime()));
    const to = Math.max(...slots.map(({ startsAt, endsAt }) => effectiveEnd(startsAt, endsAt)));
    const [timeOff, events] = await Promise.all([
      this.conflictsForEvents(artistId, slots.map((slot) => ({
        ...slot, throughDay: eventLocalDate({ ...slot, startsAt: new Date(effectiveEnd(slot.startsAt, slot.endsAt) - 1) })
      })), options),
      this.prisma.client.bandEvent.findMany({
        where: { artistId, status: { not: "cancelled" }, startsAt: { not: null, lt: new Date(to) },
          OR: [{ endsAt: { gt: new Date(from) } }, { endsAt: null, startsAt: { gt: new Date(from - defaultEventDurationMs) } }] },
        select: { id: true, artistId: true, title: true, type: true, status: true, startsAt: true, endsAt: true },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }]
      })
    ]);
    return slots.map((slot, index) => [...(timeOff[index] ?? []), ...eventOverlapConflicts(artistId, slot, events)]);
  }

  async rehearsals(artistId: string, window: RehearsalQuery, operatorId: string) {
    const [rows, member] = await Promise.all([
      this.prisma.client.bandEvent.findMany({
        where: { artistId, type: "rehearsal", status: { not: "cancelled" }, startsAt: calendarCandidateStarts(window) },
        select: { id: true, title: true, startsAt: true, endsAt: true, timezone: true, locationName: true, productionNotes: true,
          participants: { where: { bandMember: { artistId } }, select: { bandMemberId: true, response: true, bandMember: { select: { name: true } } } } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }]
      }),
      this.prisma.client.bandMember.findFirst({ where: { artistId, linkedOperatorId: operatorId, active: true }, select: { id: true } })
    ]);
    const slots = rows.flatMap((row) => {
      const day = eventLocalDate(row);
      return row.startsAt && day && day >= window.from && day <= window.to ? [{ ...row, startsAt: row.startsAt }] : [];
    });
    const conflicts = await this.rehearsalConflicts(artistId, slots);
    return slots.map(({ participants, productionNotes, ...slot }, index) => {
      const rsvp = { available: 0, unavailable: 0, tentative: 0, unknown: 0 };
      for (const { response } of participants) rsvp[response]++;
      return { ...slot, notes: productionNotes, rsvp, myMemberId: member?.id ?? null,
        myResponse: member ? participants.find((row) => row.bandMemberId === member.id)?.response ?? "unknown" : null,
        availableMembers: participants.filter(({ response }) => response === "available").map(({ bandMember }) => bandMember.name),
        conflicts: conflicts[index] ?? [] };
    });
  }

  async previewRehearsal(artistId: string, { startsAt, endsAt, timezone }: RehearsalSlot) {
    const [conflicts] = await this.rehearsalConflicts(artistId, [{
      startsAt: new Date(startsAt), endsAt: endsAt ? new Date(endsAt) : null, timezone
    }]);
    return conflicts ?? [];
  }

  async rehearsalSuggestions(artistId: string, query: RehearsalSuggestionQuery) {
    const candidates = rehearsalCandidates(query);
    return openRehearsalSlots(candidates, await this.rehearsalConflicts(artistId, candidates, { activeOnly: true }));
  }

  async createRehearsal(artistId: string, { notes, ...input }: RehearsalCreate, actorLabel: string, actorOperatorId: string) {
    const conflicts = await this.previewRehearsal(artistId, input);
    const event = await this.createEvent(artistId, eventCreateSchema.parse({
      ...input, type: "rehearsal", productionNotes: notes
    }), actorLabel, actorOperatorId, true);
    return { event, conflicts };
  }

  async createEvent(artistId: string, input: EventCreate, actorLabel: string, actorOperatorId: string, inviteActiveMembers = false) {
    await this.validateEventRelations(artistId, input);
    validateEventTimeline(input);
    const { acknowledgeConflicts, allowDuplicate, ...fields } = input;
    const create = async (tx: Prisma.TransactionClient) => {
      const startsAt = eventDate(fields.startsAt);
      if (!allowDuplicate && startsAt && fields.type === "gig") {
        const existing = await tx.bandEvent.findFirst({
          where: { artistId, type: fields.type, title: fields.title, startsAt, status: { not: "cancelled" } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true }
        });
        if (existing) return { ...(await this.event(artistId, existing.id, tx)), alreadyRecorded: true as const };
      }
      const data = { artistId, ...cleanDates(fields) } as Prisma.BandEventUncheckedCreateInput;
      const day = eventLocalDate({ startsAt, timezone: fields.timezone ?? null });
      const acknowledgedConflicts = day && data.type === "gig" && ["hold", "confirmed"].includes(data.status ?? "")
        ? await assertShowDateReviewed(tx, artistId, { date: day, repeatTitle: fields.title, repeatStartsAt: startsAt, ...(data.opportunityId && { excludeOpportunityId: data.opportunityId }) }, acknowledgeConflicts)
        : [];
      if (inviteActiveMembers) {
        const members = await tx.bandMember.findMany({ where: { artistId, active: true }, select: { id: true } });
        if (members.length) data.participants = { createMany: { data: members.map(({ id }) => ({ bandMemberId: id })) } };
      }
      const row = await tx.bandEvent.create({ data });
      await this.audit.log({ artistId, aggregateType: "BandEvent", aggregateId: row.id, action: "event.created",
        actorLabel, actorOperatorId, metadata: { type: row.type, status: row.status, ...(acknowledgedConflicts.length && { acknowledgedConflicts }) } }, tx);
      if (this.approvals) await queueShowCalendarApproval(tx, this.approvals, artistId, row, { actorLabel, actorOperatorId });
      return this.event(artistId, row.id, tx);
    };
    // All writes, including the audit and pending Calendar approval, use tx.
    // Repeat the date review on a fresh snapshot only after a proven abort.
    const saved = await this.saveShowOnce(artistId, create);
    // The show is committed. A conflict in the step that follows can no longer add it a second time.
    if (!("alreadyRecorded" in saved && saved.alreadyRecorded)) {
      await this.afterCommittedEventWrite(artistId, saved.id, actorLabel, actorOperatorId);
    }
    return saved;
  }
  private async afterEventWrite(
    artistId: string, eventId: string, actorLabel: string, actorOperatorId: string,
    options?: { rethrowSerializationAbort: boolean }
  ) {
    await prepareShowPromotionIfReady(this.prisma, this.approvals, this.audit, artistId, eventId, actorOperatorId, actorLabel, options);
  }
  // Keep the same serializable date review as Booking, including shared musicians.
  private async saveShowOnce<T>(artistId: string, write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.client.$transaction(async (tx) => {
          if (attempt === SHOW_SAVE_ATTEMPTS) {
            // Predicate locks can span unrelated shows. After two proven aborts,
            // queue behind event writers before taking this last snapshot. LOCK
            // must precede any SELECT (even an advisory lock) for that to work.
            await tx.$executeRaw`LOCK TABLE "BandEvent" IN SHARE ROW EXCLUSIVE MODE`;
          } else {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${artistId}))`;
          }
          return write(tx);
        }, { isolationLevel: "Serializable" });
      } catch (error) {
        if (!isAbortedSerialization(error)) throw error;
        if (attempt >= SHOW_SAVE_ATTEMPTS) throw new ConflictException("Could not save the show. Try again.");
        await pauseBeforeReplay(attempt);
      }
    }
  }
  // Promotion writes share their own transaction. If it keeps aborting, return
  // the saved show so the member can use Promote this show without saving again.
  private async afterCommittedEventWrite(artistId: string, eventId: string, actorLabel: string, actorOperatorId: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.afterEventWrite(artistId, eventId, actorLabel, actorOperatorId, { rethrowSerializationAbort: true });
      } catch (error) {
        if (!isAbortedSerialization(error)) throw error;
        if (attempt >= SHOW_SAVE_ATTEMPTS) return;
        await pauseBeforeReplay(attempt);
      }
    }
  }
  async patchEvent(artistId: string, id: string, input: EventPatch, actorLabel: string, actorOperatorId: string) {
    if (["attendance", "grossRevenueMinor", "postShowNotes", "relationshipOutcome"].some((key) => Object.hasOwn(input, key))) {
      throw new BadRequestException("After-show facts use the dedicated after-show write. Event details cannot overwrite them.");
    }
    await this.validateEventRelations(artistId, input);
    const { acknowledgeConflicts, expectedFactsVersion, expectedUpdatedAt, ...fields } = input;
    const patch = async (tx: Prisma.TransactionClient) => {
      const existing = await tx.bandEvent.findFirst({ where: { id, artistId } });
      if (!existing) throw new NotFoundException("Record not found");
      // Recheck the page's version on every serializable retry, before any writes.
      if (expectedFactsVersion !== undefined ? expectedFactsVersion !== showFactsVersion(existing)
        : expectedUpdatedAt !== undefined && existing.updatedAt.getTime() !== Date.parse(expectedUpdatedAt)) {
        throw new ConflictException(SHOW_STALE_WRITE_MESSAGE);
      }
      validateEventTimeline(fields, existing);
      const data = cleanDates(fields);
      if (expectedFactsVersion !== undefined || expectedUpdatedAt !== undefined) data.updatedAt = new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1));
      if (input.setlistId !== undefined && input.setlistId !== existing.setlistId) data.liveSetlistItemId = null;
      const day = eventLocalDate({
        startsAt: eventDate(input.startsAt, existing.startsAt),
        timezone: input.timezone === undefined ? existing.timezone : input.timezone
      });
      const status = input.status ?? existing.status;
      const opportunityId = input.opportunityId === undefined ? existing.opportunityId : input.opportunityId;
      const acknowledgedConflicts = day && (input.type ?? existing.type) === "gig" && ["hold", "confirmed"].includes(status) &&
        (status !== existing.status || input.type && input.type !== existing.type || day !== eventLocalDate(existing))
        ? await assertShowDateReviewed(tx, artistId, { date: day, excludeEventId: id, repeatTitle: input.title ?? existing.title, repeatStartsAt: eventDate(input.startsAt, existing.startsAt), ...(opportunityId && { excludeOpportunityId: opportunityId }) }, acknowledgeConflicts)
        : [];
      const row = await tx.bandEvent.update({ where: { id, artistId }, data });
      await this.audit.log({ artistId, aggregateType: "BandEvent", aggregateId: id, action: "event.updated", actorLabel, actorOperatorId,
        metadata: { fields: Object.keys(fields), status: row.status, ...(acknowledgedConflicts.length && { acknowledgedConflicts }) } }, tx);
      if (this.approvals) await queueShowCalendarApproval(tx, this.approvals, artistId, row, { actorLabel, actorOperatorId });
      return this.event(artistId, id, tx);
    };
    // All writes, including the audit and pending Calendar approval, use tx.
    // A proven abort leaves nothing behind, so replay the whole save on a fresh snapshot.
    const saved = await this.saveShowOnce(artistId, patch);
    // The save is committed. A conflict in the step that follows can no longer replay it.
    await this.afterCommittedEventWrite(artistId, saved.id, actorLabel, actorOperatorId);
    return saved;
  }
  async setLiveSetPosition(artistId: string, eventId: string, input: EventLiveSetPosition, actorLabel: string, actorOperatorId: string) {
    const event = await this.prisma.client.bandEvent.findFirst({
      where: { id: eventId, artistId },
      select: { id: true, setlistId: true, liveSetlistItemId: true, setlist: { select: { id: true, items: { select: { id: true } } } } }
    });
    if (!event) throw new NotFoundException("Event not found");
    if (!event.setlistId) throw new BadRequestException("Assign a setlist before marking a live song. BandDuder will not substitute a set.");
    if (input.setlistItemId == null) {
      if (event.liveSetlistItemId) {
        await this.prisma.client.bandEvent.update({ where: { id: eventId }, data: { liveSetlistItemId: null } });
        await this.auditWrite(artistId, "BandEvent", eventId, "event.live_set_cleared", actorLabel, actorOperatorId, { setlistId: event.setlistId });
      }
      return this.eventDayOf(artistId, eventId);
    }
    const belongs = event.setlist?.id === event.setlistId && event.setlist.items.some((item) => item.id === input.setlistItemId);
    if (!belongs) throw new NotFoundException("Setlist item not found");
    if (event.liveSetlistItemId !== input.setlistItemId) {
      await this.prisma.client.bandEvent.update({ where: { id: eventId }, data: { liveSetlistItemId: input.setlistItemId } });
      await this.auditWrite(artistId, "BandEvent", eventId, "event.live_set_positioned", actorLabel, actorOperatorId, { setlistId: event.setlistId, setlistItemId: input.setlistItemId });
    }
    return this.eventDayOf(artistId, eventId);
  }
  async recordAfterShow(artistId: string, eventId: string, input: EventAfterShowPatch, actorLabel: string, actorOperatorId: string, now = new Date()) {
    const expectedVersion = new Date(input.expectedUpdatedAt);
    if (Number.isNaN(expectedVersion.getTime())) throw new BadRequestException("A valid event version is required");
    const facts = {
      attendance: input.attendance,
      grossRevenueMinor: input.grossRevenueMinor,
      postShowNotes: input.postShowNotes?.trim() || null,
      relationshipOutcome: input.relationshipOutcome?.trim() || null
    };
    try {
      await this.prisma.client.$transaction(async (tx) => {
        const current = await tx.bandEvent.findFirst({
          where: { id: eventId, artistId },
          select: {
            id: true,
            type: true,
            status: true,
            startsAt: true,
            updatedAt: true,
            attendance: true,
            grossRevenueMinor: true,
            postShowNotes: true,
            relationshipOutcome: true
          }
        });
        if (!current) throw new NotFoundException("Event not found");
        const write = afterShowWriteAllowed(current, now);
        if (!write.allowed) throw new BadRequestException(write.reason);
        if (current.updatedAt.getTime() !== expectedVersion.getTime()) {
          throw new ConflictException(AFTER_SHOW_STALE_WRITE_MESSAGE);
        }
        if (afterShowFactsEqual(current, facts)) return;
        const updated = await tx.bandEvent.updateMany({
          where: { id: eventId, artistId, updatedAt: current.updatedAt },
          data: {
            ...facts,
            updatedAt: new Date(Math.max(now.getTime(), current.updatedAt.getTime() + 1))
          }
        });
        if (updated.count !== 1) throw new ConflictException(AFTER_SHOW_STALE_WRITE_MESSAGE);
        await this.audit.log({
          artistId,
          aggregateType: "BandEvent",
          aggregateId: eventId,
          action: "event.after_show_recorded",
          actorLabel,
          actorOperatorId,
          metadata: {
            policyVersion: OPS_AFTER_SHOW_POLICY_VERSION,
            recorded: afterShowFactsRecorded(facts),
            status: current.status
          }
        }, tx);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (prismaErrorCode(error) === "P2034") throw new ConflictException(AFTER_SHOW_STALE_WRITE_MESSAGE);
      throw error;
    }
    return this.eventDayOf(artistId, eventId, now);
  }
  async createEventScheduleItem(artistId: string, eventId: string, input: EventScheduleItemCreate, actorLabel: string, actorOperatorId: string) {
    await this.assertArtistRecord("event", artistId, eventId);
    const startsAt = new Date(input.startsAt);
    const endsAt = input.endsAt ? new Date(input.endsAt) : null;
    if (endsAt && endsAt <= startsAt) throw new BadRequestException("Schedule item end must be after its start");
    const row = await this.prisma.client.eventScheduleItem.create({ data: { eventId, title: input.title, startsAt, endsAt, location: input.location ?? null, notes: input.notes ?? null, sortOrder: input.sortOrder } });
    await this.auditWrite(artistId, "EventScheduleItem", row.id, "event.schedule_item_created", actorLabel, actorOperatorId, { eventId, title: row.title, startsAt: row.startsAt, endsAt: row.endsAt, sortOrder: row.sortOrder });
    return row;
  }
  async patchEventScheduleItem(artistId: string, eventId: string, id: string, input: EventScheduleItemPatch, actorLabel: string, actorOperatorId: string) {
    const existing = await this.prisma.client.eventScheduleItem.findFirst({ where: { id, eventId, event: { artistId } } });
    if (!existing) throw new NotFoundException("Record not found");
    const startsAt = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
    const endsAt = input.endsAt === undefined ? existing.endsAt : input.endsAt ? new Date(input.endsAt) : null;
    if (endsAt && endsAt <= startsAt) throw new BadRequestException("Schedule item end must be after its start");
    const data: Prisma.EventScheduleItemUpdateInput = { startsAt, endsAt, ...(input.title !== undefined ? { title: input.title } : {}), ...(input.location !== undefined ? { location: input.location } : {}), ...(input.notes !== undefined ? { notes: input.notes } : {}), ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}) };
    const row = await this.prisma.client.eventScheduleItem.update({ where: { id }, data });
    await this.auditWrite(artistId, "EventScheduleItem", id, "event.schedule_item_updated", actorLabel, actorOperatorId, { eventId, fields: Object.keys(input), startsAt: row.startsAt, endsAt: row.endsAt, sortOrder: row.sortOrder });
    return row;
  }
  async removeEventScheduleItem(artistId: string, eventId: string, id: string, actorLabel: string, actorOperatorId: string) {
    const existing = await this.prisma.client.eventScheduleItem.findFirst({ where: { id, eventId, event: { artistId } }, select: { id: true, title: true, startsAt: true, endsAt: true, sortOrder: true } });
    if (!existing) throw new NotFoundException("Record not found");
    await this.prisma.client.eventScheduleItem.delete({ where: { id } });
    await this.auditWrite(artistId, "EventScheduleItem", id, "event.schedule_item_removed", actorLabel, actorOperatorId, { eventId, title: existing.title, startsAt: existing.startsAt, endsAt: existing.endsAt, sortOrder: existing.sortOrder });
    return { id, deleted: true };
  }
  async eventFromOpportunity(artistId: string, opportunityId: string, actorLabel: string, actorOperatorId: string) { const opportunity = await this.prisma.client.bookingOpportunity.findFirst({ where: { id: opportunityId, artistId }, include: { venue: true } }); if (!opportunity) throw new NotFoundException("Booking opportunity not found"); const existing = await this.prisma.client.bandEvent.findUnique({ where: { opportunityId } }); const row = await this.prisma.client.bandEvent.upsert({ where: { opportunityId }, create: { artistId, opportunityId, venueId: opportunity.venueId, type: "gig", status: "confirmed", title: opportunity.title, startsAt: opportunity.targetDate, locationName: opportunity.venue?.name ?? null }, update: {} }); if (!existing) await this.auditWrite(artistId, "BandEvent", row.id, "event.created_from_opportunity", actorLabel, actorOperatorId, { opportunityId }); const saved = await this.event(artistId, row.id); await this.afterEventWrite(artistId, saved.id, actorLabel, actorOperatorId); return saved; }
  async participant(artistId: string, eventId: string, input: ParticipantInput, actorLabel: string, actorOperatorId: string, forSelf = false) {
    return this.prisma.client.$transaction(async (tx) => {
      const event = await tx.bandEvent.findFirst({ where: { id: eventId, artistId }, select: { id: true } });
      const member = await tx.bandMember.findFirst({ where: { id: input.bandMemberId, artistId, ...(forSelf ? { linkedOperatorId: actorOperatorId, active: true } : {}) }, select: { id: true, linkedOperatorId: true } });
      if (!event || !member) throw new NotFoundException("Event or band member not found");
      const respondedAt = input.response === "unknown" ? null : new Date();
      const row = await tx.eventParticipant.upsert({
        where: { eventId_bandMemberId: { eventId, bandMemberId: input.bandMemberId } },
        create: { eventId, bandMemberId: input.bandMemberId, response: input.response, assignment: input.assignment ?? null, notes: input.notes ?? null, respondedAt },
        update: { response: input.response, ...(input.assignment !== undefined ? { assignment: input.assignment } : {}), ...(input.notes !== undefined ? { notes: input.notes } : {}), respondedAt }
      });
      await this.audit.log({ artistId, aggregateType: "EventParticipant", aggregateId: row.id, action: "event.availability_recorded", actorLabel, actorOperatorId, metadata: { eventId, bandMemberId: member.id, response: row.response, recordedForSelf: member.linkedOperatorId === actorOperatorId } }, tx);
      return row;
    });
  }
  async generateAdvance(artistId: string, eventId: string, actorLabel: string, actorOperatorId: string) {
    const event = await this.event(artistId, eventId);
    if (!event.startsAt) throw new BadRequestException("Event start time is required before generating an advance");
    const specs = showAdvanceTaskSpecs(event.startsAt);
    const sourceKeys = specs.map((spec) => showAdvanceSourceKey(eventId, spec.key));
    const existing = await this.prisma.client.task.findMany({
      where: { artistId, eventId, OR: [{ sourceKey: { in: sourceKeys } }, { ownerLabel: "Show advance", title: { in: specs.map((spec) => spec.title) } }] },
      select: { id: true, title: true, sourceKey: true }
    });
    const existingTitles = new Set(existing.map((task) => task.title));
    const pending = specs.filter((spec) => !existingTitles.has(spec.title));
    const result = await this.prisma.client.task.createMany({
      data: pending.map((spec) => ({ artistId, eventId, opportunityId: event.opportunityId, title: spec.title, ownerLabel: "Show advance", dueAt: spec.dueAt, sourceKey: showAdvanceSourceKey(eventId, spec.key) })),
      skipDuplicates: true
    });
    const all = await this.prisma.client.task.findMany({ where: { artistId, eventId, sourceKey: { in: sourceKeys } }, orderBy: { dueAt: "asc" } });
    const created = result.count ? all.filter((task) => !existing.some((prior) => prior.id === task.id)).slice(0, result.count) : [];
    await this.auditWrite(artistId, "BandEvent", eventId, "event.advance_generated", actorLabel, actorOperatorId, { version: SHOW_ADVANCE_VERSION, createdCount: result.count });
    return { eventId, version: SHOW_ADVANCE_VERSION, created, createdCount: result.count, existingCount: existing.length };
  }
  async prepareLogistics(artistId: string, eventId: string, actorLabel: string, actorOperatorId: string) {
    const event = await this.prisma.client.bandEvent.findFirst({
      where: { id: eventId, artistId },
      include: { ...eventLogisticsCalendarInclude, approvals: { where: { artistId, sourceKey: { startsWith: `${EVENT_LOGISTICS_POLICY_VERSION}:` } }, include: { reconciliations: { select: { outcome: true, createdAt: true } } }, orderBy: { createdAt: "asc" } } }
    });
    if (!event) throw new NotFoundException("Event not found");
    if (event.type !== "gig") throw new BadRequestException("Only confirmed gigs can prepare Calendar and Drive approvals");
    const initial = assessEventLogistics(event, event.approvals);
    if (!initial.eligible) throw new BadRequestException({ message: "Confirm the show and add a valid start, end, and timezone before preparing logistics approvals", reasons: initial.blockingReasons });
    const plan = planEventLogisticsApprovals(event, event.approvals, { allowRetryChannels: initial.retryableChannels });
    const createdApprovalIds: string[] = [];
    const approvals = plan.specs.length
      ? await this.approvals.createMany(
          artistId,
          plan.specs.map((spec) => ({ ...spec, proposedBy: actorLabel, actorOperatorId })),
          { collectCreatedIds: createdApprovalIds }
        )
      : [];
    const allApprovals = await this.prisma.client.approvalRequest.findMany({ where: { artistId, eventId, sourceKey: { startsWith: `${EVENT_LOGISTICS_POLICY_VERSION}:` } }, include: { reconciliations: { select: { outcome: true, createdAt: true } } }, orderBy: { createdAt: "asc" } });
    const logisticsAssessment = assessEventLogistics(event, allApprovals);
    const createdCount = createdApprovalIds.length;
    await this.auditWrite(artistId, "BandEvent", eventId, "event.logistics_approvals_prepared", actorLabel, actorOperatorId, { policyVersion: EVENT_LOGISTICS_POLICY_VERSION, createdCount, approvalIds: approvals.map((approval) => approval.id), retryChannels: initial.retryableChannels });
    return { eventId, logisticsAssessment, approvals, createdCount };
  }

  songs(artistId: string) { return this.prisma.client.song.findMany({ where: { artistId }, orderBy: [{ active: "desc" }, { title: "asc" }] }); }
  async catalogStatus(artistId: string) {
    const [songs, setlists] = await Promise.all([
      this.prisma.client.song.findMany({ where: { artistId }, select: { sourceKey: true } }),
      this.prisma.client.setlist.findMany({ where: { artistId }, select: { sourceKey: true } })
    ]);
    return describeWorkspaceCatalogStatus({ songs, setlists });
  }
  async createSong(artistId: string, input: SongCreate, actorLabel: string, actorOperatorId: string) { const manualInput = withoutCatalogSourceKey(input); const row = await this.prisma.client.song.create({ data: { artistId, ...manualInput, sourceKey: null } as Prisma.SongUncheckedCreateInput }); await this.auditWrite(artistId, "Song", row.id, "song.created", actorLabel, actorOperatorId, { title: row.title }); return row; }
  async patchSong(artistId: string, id: string, input: SongPatch, actorLabel: string, actorOperatorId: string) { const row = await this.prisma.client.song.findFirst({ where: { id, artistId } }); if (!row) throw new NotFoundException("Song not found"); const manualInput = withoutCatalogSourceKey(input); const updated = await this.prisma.client.song.update({ where: { id }, data: cleanDates(manualInput) }); await this.auditWrite(artistId, "Song", id, "song.updated", actorLabel, actorOperatorId, { fields: Object.keys(manualInput) }); return updated; }
  async setlists(artistId: string) { const rows = await this.prisma.client.setlist.findMany({ where: { artistId }, include: { items: { include: { song: true }, orderBy: { sortOrder: "asc" } } }, orderBy: { updatedAt: "desc" } }); return rows.map((row) => ({ ...row, summary: summarizeSetlist(row.items) })); }
  async setlistStage(artistId: string, id: string) {
    const setlist = await this.prisma.client.setlist.findFirst({
      where: { artistId, id },
      select: {
        id: true,
        name: true,
        items: {
          orderBy: { sortOrder: "asc" },
          select: {
            id: true, itemType: true, label: true, transitionNotes: true,
            song: {
              where: { artistId },
              select: {
                id: true, title: true, musicalKey: true, bpm: true,
                durationSeconds: true, leadVocalist: true, notes: true, lyrics: true, lyricsUrl: true
              }
            }
          }
        }
      }
    });
    if (!setlist) throw new NotFoundException("Setlist not found");
    return setlist;
  }
  private async validateSongs(artistId: string, items: SetlistCreate["items"]) { const ids = items.flatMap((item) => item.songId ? [item.songId] : []); if (!ids.length) return; const count = await this.prisma.client.song.count({ where: { artistId, id: { in: [...new Set(ids)] } } }); if (count !== new Set(ids).size) throw new NotFoundException("Song not found"); }
  async createSetlist(artistId: string, input: SetlistCreate, actorLabel: string, actorOperatorId: string) {
    const manualInput = withoutCatalogSourceKey(input as Record<string, unknown>) as SetlistCreate;
    await this.validateSongs(artistId, manualInput.items);
    const row = await this.prisma.client.setlist.create({
      data: {
        artistId,
        name: manualInput.name,
        status: manualInput.status,
        notes: manualInput.notes ?? null,
        sourceKey: null,
        items: {
          create: manualInput.items.map((item, sortOrder) => ({
            songId: item.songId ?? null,
            itemType: item.itemType,
            label: item.label ?? null,
            transitionNotes: item.transitionNotes ?? null,
            sortOrder
          }))
        }
      },
      include: { items: { include: { song: true }, orderBy: { sortOrder: "asc" } } }
    });
    await this.auditWrite(artistId, "Setlist", row.id, "setlist.created", actorLabel, actorOperatorId, { itemCount: row.items.length });
    return { ...row, summary: summarizeSetlist(row.items) };
  }
  async importCatalog(artistId: string, input: CatalogImportInput, actorLabel: string, actorOperatorId: string) {
    const plan = planCatalogImport(input, { workspaceLabels: true });
    if (plan.songs.length === 0 && plan.setlists.length === 0 && plan.counts.vaultSongsSeen === 0 && plan.counts.showNightSongsSeen === 0 && plan.warnings.length) {
      throw new BadRequestException({ message: "Catalog payload could not be read", warnings: plan.warnings });
    }
    const [existingSongs, existingSetlists] = await Promise.all([
      this.prisma.client.song.findMany({ where: { artistId }, select: { id: true, title: true, sourceKey: true } }),
      this.prisma.client.setlist.findMany({ where: { artistId }, select: { id: true, sourceKey: true } })
    ]);
    const reconciliation = reconcileCatalogImport(plan, { songs: existingSongs, setlists: existingSetlists });
    if (input.dryRun !== false) {
      return { dryRun: true, policyVersion: plan.policyVersion, plan, reconciliation, created: { songs: 0, setlists: 0 } };
    }
    const created = await this.prisma.client.$transaction(async (tx) => {
      const createdSongs = [];
      for (const song of reconciliation.createSongs) {
        createdSongs.push(await tx.song.create({
          data: {
            artistId,
            title: song.title,
            musicalKey: song.musicalKey,
            bpm: song.bpm,
            notes: song.notes,
            sourceKey: song.sourceKey,
            active: song.active
          }
        }));
      }
      const idBySourceKey = new Map(existingSongs.filter((song) => song.sourceKey).map((song) => [song.sourceKey!, song.id]));
      const idByTitle = new Map(existingSongs.map((song) => [song.title.toLocaleLowerCase(), song.id]));
      for (const song of createdSongs) {
        idBySourceKey.set(song.sourceKey ?? "", song.id);
        idByTitle.set(song.title.toLocaleLowerCase(), song.id);
      }
      for (const skipped of reconciliation.skipSongs) {
        const existing = existingSongs.find((song) => song.sourceKey === skipped.sourceKey)
          ?? existingSongs.find((song) => song.title.toLocaleLowerCase() === (skipped.title ?? "").toLocaleLowerCase());
        if (existing) idBySourceKey.set(skipped.sourceKey, existing.id);
      }
      const createdSetlists = [];
      for (const setlist of reconciliation.createSetlists) {
        createdSetlists.push(await tx.setlist.create({
          data: {
            artistId,
            name: setlist.name,
            status: setlist.status,
            notes: setlist.notes,
            sourceKey: setlist.sourceKey,
            items: {
              create: setlist.items.flatMap((item, sortOrder) => {
                const songId = idBySourceKey.get(item.songSourceKey) ?? idByTitle.get(item.label.toLocaleLowerCase());
                if (!songId) return [];
                return [{ songId, itemType: item.itemType, label: item.label, transitionNotes: item.transitionNotes, sortOrder }];
              })
            }
          }
        }));
      }
      return { songs: createdSongs, setlists: createdSetlists };
    });
    await this.auditWrite(artistId, "Artist", artistId, "catalog.imported", actorLabel, actorOperatorId, {
      policyVersion: plan.policyVersion,
      createdSongCount: created.songs.length,
      createdSetlistCount: created.setlists.length,
      skippedSongCount: reconciliation.skipSongs.length,
      skippedSetlistCount: reconciliation.skipSetlists.length,
      parkedSkipped: plan.counts.parkedSkipped,
      notLiveSkipped: plan.counts.notLiveSkipped,
      guestSetsSkipped: plan.counts.guestSetsSkipped
    });
    return { dryRun: false, policyVersion: plan.policyVersion, plan, reconciliation, created: { songs: created.songs.length, setlists: created.setlists.length } };
  }
  async patchSetlist(artistId: string, id: string, input: SetlistPatch, actorLabel: string, actorOperatorId: string) {
    const safeInput = withoutCatalogSourceKey(input as Record<string, unknown>) as SetlistPatch;
    const { expectedUpdatedAt, ...manualInput } = safeInput;
    if (manualInput.items) await this.validateSongs(artistId, manualInput.items);
    const expectedVersion = new Date(expectedUpdatedAt);
    if (Number.isNaN(expectedVersion.getTime())) throw new BadRequestException("A valid setlist version is required");
    try {
      const row = await this.prisma.client.$transaction(async (tx) => {
        const current = await tx.setlist.findFirst({ where: { id, artistId }, select: { updatedAt: true } });
        if (!current) throw new NotFoundException("Setlist not found");
        if (current.updatedAt.getTime() !== expectedVersion.getTime()) {
          throw new ConflictException("Setlist changed since you opened it. Refresh to load the current running order, then reapply your edits.");
        }
        if (manualInput.items) {
          await tx.setlistItem.deleteMany({ where: { setlistId: id } });
          await tx.setlistItem.createMany({
            data: manualInput.items.map((item, sortOrder) => ({
              setlistId: id,
              songId: item.songId ?? null,
              itemType: item.itemType,
              label: item.label ?? null,
              transitionNotes: item.transitionNotes ?? null,
              sortOrder
            }))
          });
        }
        const updated = await tx.setlist.updateMany({
          where: { id, artistId, updatedAt: current.updatedAt },
          data: {
            ...(manualInput.name !== undefined ? { name: manualInput.name } : {}),
            ...(manualInput.status !== undefined ? { status: manualInput.status } : {}),
            ...(manualInput.notes !== undefined ? { notes: manualInput.notes } : {}),
            updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1))
          }
        });
        if (updated.count !== 1) {
          throw new ConflictException("Setlist changed since you opened it. Refresh to load the current running order, then reapply your edits.");
        }
        const saved = await tx.setlist.findUniqueOrThrow({
          where: { id },
          include: { items: { include: { song: true }, orderBy: { sortOrder: "asc" } } }
        });
        await this.audit.log({ artistId, aggregateType: "Setlist", aggregateId: id, action: "setlist.updated", actorLabel, actorOperatorId, metadata: { fields: Object.keys(manualInput), itemCount: saved.items.length } }, tx);
        return saved;
      }, { isolationLevel: "Serializable" });
      return { ...row, summary: summarizeSetlist(row.items) };
    } catch (error) {
      if (prismaErrorCode(error) === "P2034") {
        throw new ConflictException("Setlist changed while it was being saved. Refresh to load the current running order, then reapply your edits.");
      }
      throw error;
    }
  }

  async projects(artistId: string, now = new Date()) { const rows = await this.prisma.client.artistProject.findMany({ where: { artistId }, include: projectDetailInclude, orderBy: [{ status: "asc" }, { dueAt: "asc" }] }); return rows.map((project) => ({ ...project, readiness: deterministicProjectReadiness(project, now) })); }
  async project(artistId: string, id: string) { const row = await this.prisma.client.artistProject.findFirst({ where: { id, artistId }, include: projectDetailInclude }); if (!row) throw new NotFoundException("Project not found"); return row; }
  async projectReadiness(artistId: string, id: string, now = new Date()) { const project = await this.project(artistId, id); return { project, readiness: deterministicProjectReadiness(project, now) }; }
  async projectReadinessList(artistId: string, now = new Date()) { const projects = await this.prisma.client.artistProject.findMany({ where: { artistId, status: { in: ["draft", "active", "paused"] } }, include: projectDetailInclude, orderBy: [{ dueAt: "asc" }, { createdAt: "asc" }], take: 50 }); return projects.map((project) => deterministicProjectReadiness(project, now)); }
  async createProject(artistId: string, input: ProjectCreate, actorLabel: string, actorOperatorId: string) { if (input.goalId) await this.assertArtistRecord("goal", artistId, input.goalId); const row = await this.prisma.client.artistProject.create({ data: { artistId, ...cleanDates(input) } as Prisma.ArtistProjectUncheckedCreateInput }); await this.auditWrite(artistId, "ArtistProject", row.id, "project.created", actorLabel, actorOperatorId, { type: row.type, name: row.name }); return this.project(artistId, row.id); }
  async patchProject(artistId: string, id: string, input: ProjectPatch, actorLabel: string, actorOperatorId: string) { await this.assertArtistRecord("project", artistId, id); if (input.goalId) await this.assertArtistRecord("goal", artistId, input.goalId); await this.prisma.client.artistProject.update({ where: { id }, data: cleanDates(input) }); await this.auditWrite(artistId, "ArtistProject", id, "project.updated", actorLabel, actorOperatorId, { fields: Object.keys(input) }); return this.project(artistId, id); }
  async generateProjectPlan(artistId: string, id: string, actorLabel: string, actorOperatorId: string) { const project = await this.project(artistId, id); if (!project.dueAt) throw new BadRequestException("Project due date is required before generating milestones"); const specs = projectPlanTemplate(project.type, project.dueAt); const result = await this.prisma.client.task.createMany({ data: specs.map((spec) => ({ artistId, projectId: id, title: spec.title, dueAt: spec.dueAt, sourceKey: `${PROJECT_PLAN_VERSION}:${id}:${spec.key}` })), skipDuplicates: true }); if (result.count) await this.auditWrite(artistId, "ArtistProject", id, "project.plan_generated", actorLabel, actorOperatorId, { version: PROJECT_PLAN_VERSION, createdCount: result.count }); return { projectId: id, version: PROJECT_PLAN_VERSION, createdCount: result.count, project: await this.project(artistId, id) }; }

  deals(artistId: string) { return this.prisma.client.dealOffer.findMany({ where: { artistId }, include: { event: true, contact: true, memos: { orderBy: { version: "desc" }, take: 1 }, agreements: { orderBy: { version: "desc" }, take: 1 }, invoices: true }, orderBy: { updatedAt: "desc" } }); }
  private async validateDealRelations(artistId: string, input: DealCreate | DealPatch) { if (input.eventId) await this.assertArtistRecord("event", artistId, input.eventId); if (input.opportunityId) await this.assertArtistRecord("opportunity", artistId, input.opportunityId); if (input.contactId) await this.assertArtistRecord("contact", artistId, input.contactId); }
  async createDeal(artistId: string, input: DealCreate, actorLabel: string, actorOperatorId: string) { await this.validateDealRelations(artistId, input); const row = await this.prisma.client.dealOffer.create({ data: { artistId, ...cleanDates(input), ...(input.status === "accepted" ? { acceptedAt: new Date() } : {}) } as Prisma.DealOfferUncheckedCreateInput }); await this.snapshotDealMemo(row.id); await this.auditWrite(artistId, "DealOffer", row.id, "deal.created", actorLabel, actorOperatorId, { status: row.status, amountMinor: row.offerAmountMinor ?? null }); return row; }
  async patchDeal(artistId: string, id: string, input: DealPatch, actorLabel: string, actorOperatorId: string) { await this.assertArtistRecord("deal", artistId, id); await this.validateDealRelations(artistId, input); const row = await this.prisma.client.dealOffer.update({ where: { id }, data: { ...cleanDates(input), ...(input.status === "accepted" ? { acceptedAt: new Date() } : {}) } }); await this.snapshotDealMemo(id); await this.auditWrite(artistId, "DealOffer", id, "deal.updated", actorLabel, actorOperatorId, { fields: Object.keys(input), status: row.status }); return row; }
  private async snapshotDealMemo(dealOfferId: string) { const deal = await this.prisma.client.dealOffer.findUniqueOrThrow({ where: { id: dealOfferId } }); const latest = await this.prisma.client.dealMemo.aggregate({ where: { dealOfferId }, _max: { version: true } }); return this.prisma.client.dealMemo.create({ data: { dealOfferId, version: (latest._max.version ?? 0) + 1, termsSnapshot: { status: deal.status, amountMinor: deal.offerAmountMinor, currency: deal.currency, depositMinor: deal.depositMinor, depositDueAt: deal.depositDueAt, balanceDueAt: deal.balanceDueAt, performanceDate: deal.performanceDate, terms: deal.terms, cancellationTerms: deal.cancellationTerms, buyerName: deal.buyerName, buyerEmail: deal.buyerEmail } } }); }
  templates(artistId: string, kind?: DocumentTemplateKind) {
    return this.prisma.client.documentTemplate.findMany({
      where: { artistId, kind: kind ?? { notIn: [...pitchTemplateKinds] } },
      orderBy: [{ kind: "asc" }, { version: "desc" }]
    });
  }
  latestPitchTemplate(artistId: string) {
    return this.prisma.client.documentTemplate.findFirst({
      where: { artistId, kind: "pitch_first" },
      orderBy: { version: "desc" }
    });
  }
  async createTemplate(artistId: string, input: unknown, actorLabel: string, actorOperatorId: string) {
    const parsed = templateCreateSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.writeTemplates((tx) => this.createTemplateVersion(tx, artistId, parsed.data, actorLabel, actorOperatorId));
  }

  addStarterPitchTemplates(artistId: string, actorLabel: string, actorOperatorId: string) {
    return this.writeTemplates(async (tx) => {
      const existing = await tx.documentTemplate.count({ where: { artistId, kind: { in: [...pitchTemplateKinds] } } });
      if (existing) return [];
      const created = [];
      for (const template of starterPitchTemplates) {
        created.push(await this.createTemplateVersion(tx, artistId, template, actorLabel, actorOperatorId));
      }
      return created;
    });
  }

  private async writeTemplates<T>(write: (tx: Prisma.TransactionClient) => Promise<T>) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.prisma.client.$transaction(write, { isolationLevel: "Serializable" });
      } catch (error) {
        const code = prismaErrorCode(error);
        if (code !== "P2002" && code !== "P2034") throw error;
        if (attempt === 2) throw new ConflictException("Templates changed while saving. Please try again.");
      }
    }
  }

  private async createTemplateVersion(tx: Prisma.TransactionClient, artistId: string, input: TemplateCreate, actorLabel: string, actorOperatorId: string) {
    const latest = await tx.documentTemplate.aggregate({ where: { artistId, kind: input.kind }, _max: { version: true } });
    const row = await tx.documentTemplate.create({ data: { artistId, ...input, version: (latest._max.version ?? 0) + 1 } });
    await this.audit.log({
      artistId, aggregateType: "DocumentTemplate", aggregateId: row.id, action: "document_template.created",
      actorLabel, actorOperatorId, metadata: { kind: row.kind, version: row.version }
    }, tx);
    return row;
  }

  async activateTemplate(artistId: string, id: string, actorLabel: string, actorOperatorId: string) {
    const where = { id, artistId };
    const template = await this.prisma.client.documentTemplate.findUnique({ where });
    if (!template) throw new NotFoundException("Record not found");
    if (isPitchTemplateKind(template.kind)) {
      throw new BadRequestException("Pitch templates use the latest version automatically.");
    }
    await this.prisma.client.$transaction([
      this.prisma.client.documentTemplate.updateMany({ where: { artistId, kind: template.kind }, data: { active: false } }),
      this.prisma.client.documentTemplate.update({ where, data: { active: true } })
    ]);
    await this.auditWrite(artistId, "DocumentTemplate", id, "document_template.activated", actorLabel, actorOperatorId, { kind: template.kind, version: template.version });
    return this.prisma.client.documentTemplate.findUniqueOrThrow({ where });
  }
  async generateDealDocument(artistId: string, dealId: string, templateId: string | undefined, actorLabel: string, actorOperatorId: string) {
    await this.assertArtistRecord("deal", artistId, dealId);
    const deal = await this.prisma.client.dealOffer.findUniqueOrThrow({ where: { id: dealId, artistId }, include: { artist: true } });
    const template = templateId
      ? await this.prisma.client.documentTemplate.findFirst({
        where: { id: templateId, artistId, active: true, kind: { notIn: [...pitchTemplateKinds] } }
      })
      : await this.prisma.client.documentTemplate.findFirst({
        where: { artistId, kind: "agreement", active: true },
        orderBy: { version: "desc" }
      });
    if (!template) throw new BadRequestException("An owner-reviewed active agreement template is required");
    const fields: Record<string, string> = { artistName: deal.artist.name, buyerName: deal.buyerName ?? "Unknown buyer", performanceDate: deal.performanceDate?.toISOString().slice(0,10) ?? "TBD", amount: deal.offerAmountMinor == null ? "TBD" : (deal.offerAmountMinor / 100).toFixed(2), currency: deal.currency, terms: deal.terms ?? "Not specified", cancellationTerms: deal.cancellationTerms ?? "Not specified" };
    const unknown = [...template.bodyTemplate.matchAll(/{{\s*([A-Za-z0-9_]+)\s*}}/g)].map((match) => match[1]!).filter((name) => !(name in fields));
    if (unknown.length) throw new BadRequestException(`Unknown template variable: ${unknown[0]}`);
    const rendered = template.bodyTemplate.replace(/{{\s*([A-Za-z0-9_]+)\s*}}/g, (_, name: string) => fields[name] ?? "");
    const latest = await this.prisma.client.agreement.aggregate({ where: { dealOfferId: dealId }, _max: { version: true } });
    const version = (latest._max.version ?? 0) + 1;
    const title = `${deal.title} agreement v${version}`;
    const { bytes, sha256 } = renderTextPdf(title, `${rendered}\n\n${template.legalDisclaimer}`);
    const agreement = await this.prisma.client.agreement.create({ data: { artistId, dealOfferId: dealId, templateId: template.id, version, title, renderedText: rendered, signerName: deal.buyerName, signerEmail: deal.buyerEmail, snapshots: { create: { artistId, kind: "agreement", version, sha256, contentBase64: bytes.toString("base64") } } }, include: { snapshots: true } });
    await this.auditWrite(artistId, "Agreement", agreement.id, "agreement.generated", actorLabel, actorOperatorId, { dealId, templateId: template.id, version, sha256 });
    return agreement;
  }
  async agreementPdf(artistId: string, dealId: string, agreementId: string) {
    const deal = await this.prisma.client.dealOffer.findFirst({ where: { id: dealId, artistId }, select: { id: true } });
    if (!deal) throw new NotFoundException("Deal not found");
    const agreement = await this.prisma.client.agreement.findFirst({
      where: { id: agreementId, artistId, dealOfferId: dealId },
      include: {
        template: { select: { legalDisclaimer: true } },
        dealOffer: {
          include: {
            artist: { select: { name: true } },
            event: { select: { startsAt: true, timezone: true, locationName: true, venue: { select: { name: true, city: true } } } }
          }
        }
      }
    });
    if (!agreement || agreement.dealOffer.artistId !== artistId) throw new NotFoundException("Agreement not found");
    const event = agreement.dealOffer.event;
    const venueName = [event?.venue?.name, event?.venue?.city].filter(Boolean).join(", ") || event?.locationName || null;
    const recordedDate = agreement.dealOffer.performanceDate ?? event?.startsAt ?? null;
    return buildAgreementPdf({
      title: agreement.title,
      status: agreement.status,
      renderedText: agreement.renderedText,
      bandName: agreement.dealOffer.artist.name,
      venueName,
      performanceDate: recordedDate ? agreementShowDate(recordedDate, event?.timezone) : null,
      buyerName: agreement.dealOffer.buyerName,
      legalDisclaimer: agreement.template?.legalDisclaimer ?? null
    });
  }
  async prepareDealDelivery(artistId: string, dealId: string, actorLabel: string, actorOperatorId: string) { await this.assertArtistRecord("deal", artistId, dealId); const deal = await this.prisma.client.dealOffer.findUniqueOrThrow({ where: { id: dealId }, include: { agreements: { include: { snapshots: true }, orderBy: { version: "desc" }, take: 1 } } }); const agreement = deal.agreements[0]; if (!agreement) throw new BadRequestException("Generate and review an agreement first"); if (!deal.buyerEmail) throw new BadRequestException("Buyer email is required"); return this.approvals.create(artistId, { title: `Prepare delivery of ${agreement.title}`, actionType: "outbound_email_batch", payload: { drafts: [{ message: { to: deal.buyerEmail, subject: agreement.title, body: `Please review the attached agreement. BandDuder document snapshot: ${agreement.snapshots[0]?.id ?? "unavailable"}. A human must attach the approved PDF before sending.` } }] }, opportunityId: deal.opportunityId, proposedBy: actorLabel, actorOperatorId, status: ApprovalStatus.pending }); }

  invoices(artistId: string) { return this.prisma.client.invoice.findMany({ where: { artistId }, include: { payments: true, dealOffer: true, event: true }, orderBy: { updatedAt: "desc" } }); }
  private async validateInvoiceRelations(artistId: string, input: InvoiceCreate | InvoicePatch) { if (input.dealOfferId) await this.assertArtistRecord("deal", artistId, input.dealOfferId); if (input.eventId) await this.assertArtistRecord("event", artistId, input.eventId); }
  async createInvoice(artistId: string, input: InvoiceCreate, actorLabel: string, actorOperatorId: string) {
    await this.validateInvoiceRelations(artistId, input);
    try {
      const row = await this.prisma.client.invoice.create({ data: { artistId, ...cleanDates(input), totalMinor: input.subtotalMinor + input.taxMinor } as Prisma.InvoiceUncheckedCreateInput });
      await this.auditWrite(artistId, "Invoice", row.id, "invoice.created", actorLabel, actorOperatorId, { number: row.number, totalMinor: row.totalMinor });
      return row;
    } catch (error) {
      if (prismaErrorCode(error) === "P2002") throw new ConflictException("Invoice number already exists for this artist");
      throw error;
    }
  }
  async patchInvoice(artistId: string, id: string, input: InvoicePatch, actorLabel: string, actorOperatorId: string) {
    await this.validateInvoiceRelations(artistId, input);
    let row: Awaited<ReturnType<Prisma.TransactionClient["invoice"]["findUniqueOrThrow"]>> | null = null;
    for (let attempt = 0; attempt < 3 && !row; attempt += 1) {
      try {
        row = await this.prisma.client.$transaction(async (tx) => {
          const existing = await tx.invoice.findFirst({ where: { id, artistId } });
          if (!existing) throw new NotFoundException("Invoice not found");
          if (existing.status === InvoiceStatus.voided) throw new BadRequestException("Voided invoices are immutable");
          if (input.currency && input.currency !== existing.currency && existing.paidMinor > 0) {
            throw new BadRequestException("Payment currency is already recorded on this invoice");
          }
          const subtotal = input.subtotalMinor ?? existing.subtotalMinor;
          const tax = input.taxMinor ?? existing.taxMinor;
          const totalMinor = subtotal + tax;
          if (totalMinor < existing.paidMinor) throw new BadRequestException("Invoice total cannot be less than recorded payments");
          const status = invoiceStatusFromRecordedPayments(existing.paidMinor, totalMinor, input.status, existing.status);
          const updated = await tx.invoice.updateMany({
            where: { id, artistId, paidMinor: existing.paidMinor, totalMinor: existing.totalMinor, currency: existing.currency, status: existing.status },
            data: { ...cleanDates(input), totalMinor, status }
          });
          if (updated.count !== 1) throw new ConflictException("Invoice changed while it was being updated");
          return tx.invoice.findUniqueOrThrow({ where: { id } });
        }, { isolationLevel: "Serializable" });
      } catch (error) {
        if (prismaErrorCode(error) === "P2002") throw new ConflictException("Invoice number already exists for this artist");
        const retryable = isSerializationConflict(error);
        if (retryable && attempt < 2) continue;
        if (retryable) throw new ConflictException("Invoice changed while it was being updated; try again");
        throw error;
      }
    }
    if (!row) throw new ConflictException("Invoice changed while it was being updated; try again");
    await this.auditWrite(artistId, "Invoice", id, "invoice.updated", actorLabel, actorOperatorId, { fields: Object.keys(input) });
    return row;
  }
  async recordPayment(artistId: string, invoiceId: string, input: PaymentInput, actorLabel: string, actorOperatorId: string) {
    let result: { payment: Awaited<ReturnType<Prisma.TransactionClient["paymentRecord"]["create"]>>; created: boolean } | null = null;
    for (let attempt = 0; attempt < 3 && !result; attempt += 1) {
      try {
        result = await this.prisma.client.$transaction(async (tx) => {
          const existing = await tx.paymentRecord.findUnique({ where: { artistId_idempotencyKey: { artistId, idempotencyKey: input.idempotencyKey } } });
          if (existing) {
            if (existing.invoiceId !== invoiceId || existing.amountMinor !== input.amountMinor) throw new BadRequestException("Idempotency key was already used for a different payment");
            return { payment: existing, created: false };
          }
          const invoice = await tx.invoice.findFirst({ where: { id: invoiceId, artistId } });
          if (!invoice) throw new NotFoundException("Invoice not found");
          if (invoice.status === InvoiceStatus.voided) throw new BadRequestException("Cannot record a payment on a voided invoice");
          if (input.currency !== invoice.currency) throw new BadRequestException("Payment currency must match invoice currency");
          const paidMinor = invoice.paidMinor + input.amountMinor;
          if (paidMinor > invoice.totalMinor) throw new BadRequestException("Payment exceeds invoice balance");
          const payment = await tx.paymentRecord.create({ data: { artistId, invoiceId, idempotencyKey: input.idempotencyKey, amountMinor: input.amountMinor, currency: input.currency, method: input.method, reference: input.reference ?? null, evidenceUrl: input.evidenceUrl ?? null, receivedAt: new Date(input.receivedAt) } });
          const updated = await tx.invoice.updateMany({
            where: { id: invoiceId, artistId, paidMinor: invoice.paidMinor, totalMinor: invoice.totalMinor, currency: invoice.currency, status: invoice.status },
            data: { paidMinor, status: paidMinor === invoice.totalMinor ? InvoiceStatus.paid : InvoiceStatus.partially_paid }
          });
          if (updated.count !== 1) throw new ConflictException("Invoice changed while payment was being recorded");
          await this.audit.log({
            artistId,
            aggregateType: "PaymentRecord",
            aggregateId: payment.id,
            action: "invoice.payment_recorded",
            actorLabel,
            actorOperatorId,
            metadata: { invoiceId, amountMinor: input.amountMinor, idempotencyKey: input.idempotencyKey }
          }, tx);
          return { payment, created: true };
        }, { isolationLevel: "Serializable" });
      } catch (error) {
        const retryable = prismaErrorCode(error) === "P2002" || isSerializationConflict(error);
        if (retryable && attempt < 2) continue;
        if (retryable) throw new ConflictException("Invoice changed while payment was being recorded; try again");
        throw error;
      }
    }
    if (!result) throw new ConflictException("Invoice changed while payment was being recorded; try again");
    return result.payment;
  }

  expenses(artistId: string) { return this.prisma.client.expense.findMany({ where: { artistId }, include: { event: true, project: true }, orderBy: { incurredAt: "desc" } }); }
  private async validateExpenseRelations(artistId: string, input: ExpenseCreate | ExpensePatch) { if (input.eventId) await this.assertArtistRecord("event", artistId, input.eventId); if (input.projectId) await this.assertArtistRecord("project", artistId, input.projectId); }
  private async assertEventAllowsExpenseMutation(tx: Prisma.TransactionClient, artistId: string, eventId: string | null | undefined) {
    if (!eventId) return;
    const settlement = await tx.settlement.findFirst({ where: { artistId, eventId }, select: { status: true } });
    if (settlement?.status === SettlementStatus.finalized) throw new BadRequestException("Expenses on a finalized settlement are immutable");
  }
  async createExpense(artistId: string, input: ExpenseCreate, actorLabel: string, actorOperatorId: string) {
    await this.validateExpenseRelations(artistId, input);
    let row: Awaited<ReturnType<Prisma.TransactionClient["expense"]["create"]>> | null = null;
    for (let attempt = 0; attempt < 3 && !row; attempt += 1) {
      try {
        row = await this.prisma.client.$transaction(async (tx) => {
          await this.assertEventAllowsExpenseMutation(tx, artistId, input.eventId ?? null);
          return tx.expense.create({ data: { artistId, eventId: input.eventId ?? null, projectId: input.projectId ?? null, category: input.category, description: input.description, amountMinor: input.amountMinor, currency: input.currency, incurredAt: new Date(input.incurredAt), receiptUrl: input.receiptUrl ?? null } });
        }, { isolationLevel: "Serializable" });
      } catch (error) {
        const retryable = prismaErrorCode(error) === "P2034";
        if (retryable && attempt < 2) continue;
        if (retryable) throw new ConflictException("Expense could not be recorded because the settlement changed; try again");
        throw error;
      }
    }
    if (!row) throw new ConflictException("Expense could not be recorded because the settlement changed; try again");
    await this.auditWrite(artistId, "Expense", row.id, "expense.created", actorLabel, actorOperatorId, { amountMinor: row.amountMinor, eventId: row.eventId, projectId: row.projectId });
    return row;
  }
  async patchExpense(artistId: string, id: string, input: ExpensePatch, actorLabel: string, actorOperatorId: string) {
    await this.validateExpenseRelations(artistId, input);
    let row: Awaited<ReturnType<Prisma.TransactionClient["expense"]["findUniqueOrThrow"]>> | null = null;
    for (let attempt = 0; attempt < 3 && !row; attempt += 1) {
      try {
        row = await this.prisma.client.$transaction(async (tx) => {
          const existing = await tx.expense.findFirst({ where: { id, artistId } });
          if (!existing) throw new NotFoundException("Expense not found");
          if (existing.settlementId) throw new BadRequestException("Expenses included in a settlement are immutable");
          const nextEventId = input.eventId === undefined ? existing.eventId : input.eventId;
          await this.assertEventAllowsExpenseMutation(tx, artistId, existing.eventId);
          await this.assertEventAllowsExpenseMutation(tx, artistId, nextEventId);
          const updated = await tx.expense.updateMany({
            where: { id, artistId, settlementId: null },
            data: { ...cleanDates(input), ...(input.incurredAt ? { incurredAt: new Date(input.incurredAt) } : {}) }
          });
          if (updated.count !== 1) throw new ConflictException("Expense changed while it was being updated");
          return tx.expense.findUniqueOrThrow({ where: { id } });
        }, { isolationLevel: "Serializable" });
      } catch (error) {
        const retryable = isSerializationConflict(error);
        if (retryable && attempt < 2) continue;
        if (retryable) throw new ConflictException("Expense changed while it was being updated; try again");
        throw error;
      }
    }
    if (!row) throw new ConflictException("Expense changed while it was being updated; try again");
    await this.auditWrite(artistId, "Expense", id, "expense.updated", actorLabel, actorOperatorId, { fields: Object.keys(input) });
    return row;
  }

  async settlements(artistId: string) {
    const settlements = await this.prisma.client.settlement.findMany({
      where: { artistId },
      include: {
        event: { include: { merchSales: {
          where: { artistId, item: { artistId } },
          select: { itemId: true, quantity: true, unitPriceMinor: true, item: { select: { name: true, variant: true, currency: true } } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        } } },
        expenses: true,
        splits: { include: { bandMember: true } }
      },
      orderBy: { updatedAt: "desc" }
    });
    return settlements.map(({ event: { merchSales, ...event }, ...settlement }) => ({
      ...settlement,
      event,
      merch: merchSales.some(({ item }) => item.currency.toUpperCase() !== settlement.currency.toUpperCase())
        ? { mismatchedCurrency: true as const }
        : (() => {
          const totals = summarizeMerchSales(merchSales);
          return { ...totals, appliedMinor: settlement.merchAppliedMinor, pendingMinor: Math.max(0, totals.grossMinor - settlement.merchAppliedMinor) };
        })()
    }));
  }
  private async validateSplits(artistId: string, splits: { bandMemberId: string; basisPoints: number }[]) {
    if (new Set(splits.map((split) => split.bandMemberId)).size !== splits.length) throw new BadRequestException("A member may appear only once in a settlement");
    if (!splits.length) return;
    const ids = splits.map((split) => split.bandMemberId);
    const members = await this.prisma.client.bandMember.findMany({ where: { artistId, id: { in: ids } }, select: { id: true, active: true } });
    if (members.length !== ids.length) throw new NotFoundException("Record not found");
    if (members.some((member) => !member.active)) throw new BadRequestException("Inactive members cannot receive settlement splits");
  }
  async createSettlement(artistId: string, input: SettlementCreate, actorLabel: string, actorOperatorId: string) {
    await this.assertArtistRecord("event", artistId, input.eventId);
    await this.validateSplits(artistId, input.splits);
    const currency = input.currency.toUpperCase();
    let row: Awaited<ReturnType<Prisma.TransactionClient["settlement"]["create"]>> | null = null;
    for (let attempt = 0; attempt < 3 && !row; attempt += 1) {
      try {
        row = await this.prisma.client.$transaction(async (tx) => {
          const expenseWhere: Prisma.ExpenseWhereInput = { artistId, eventId: input.eventId, currency: { equals: currency, mode: "insensitive" } };
          const expenses = await tx.expense.aggregate({ where: expenseWhere, _sum: { amountMinor: true } });
          const expenseMinor = expenses._sum.amountMinor ?? 0;
          const netMinor = input.grossMinor - expenseMinor;
          if (netMinor < 0) throw new BadRequestException("Settlement expenses exceed gross revenue");
          return tx.settlement.create({ data: { artistId, eventId: input.eventId, currency, grossMinor: input.grossMinor, expenseMinor, netMinor, notes: input.notes ?? null, splits: { create: allocateSettlementSplits(netMinor, input.splits) } }, include: { splits: true } });
        }, { isolationLevel: "Serializable" });
      } catch (error) {
        if (prismaErrorCode(error) === "P2002") throw new ConflictException("A settlement already exists for this event");
        const retryable = prismaErrorCode(error) === "P2034";
        if (retryable && attempt < 2) continue;
        if (retryable) throw new ConflictException("Settlement changed while it was being created; try again");
        throw error;
      }
    }
    if (!row) throw new ConflictException("Settlement changed while it was being created; try again");
    await this.auditWrite(artistId, "Settlement", row.id, "settlement.created", actorLabel, actorOperatorId, { eventId: input.eventId, grossMinor: row.grossMinor, expenseMinor: row.expenseMinor, netMinor: row.netMinor });
    return row;
  }

  async patchSettlement(artistId: string, id: string, input: SettlementPatch, actorLabel: string, actorOperatorId: string, options: { applyMerch?: boolean } = {}) {
    if (input.splits) await this.validateSplits(artistId, input.splits);
    let row: Awaited<ReturnType<Prisma.TransactionClient["settlement"]["findUniqueOrThrow"]>> | null = null;
    for (let attempt = 0; attempt < 3 && !row; attempt += 1) {
      try {
        row = await this.prisma.client.$transaction(async (tx) => {
          const existing = await tx.settlement.findFirst({ where: { id, artistId }, include: { splits: true } });
          if (!existing) throw new NotFoundException("Settlement not found");
          if (existing.status === SettlementStatus.finalized) throw new BadRequestException("Finalized settlements are immutable");
          const expenseWhere: Prisma.ExpenseWhereInput = { artistId, eventId: existing.eventId, currency: { equals: existing.currency, mode: "insensitive" } };
          const expenses = await tx.expense.aggregate({ where: expenseWhere, _sum: { amountMinor: true } });
          const expenseMinor = expenses._sum.amountMinor ?? 0;
          let grossMinor = input.grossMinor ?? existing.grossMinor;
          let merchAppliedMinor = existing.merchAppliedMinor;
          if (options.applyMerch) {
            // Idempotent: only merch not yet included (sold since the last apply) is added, decided inside this serializable transaction.
            const sales = await tx.merchSale.findMany({
              where: { artistId, eventId: existing.eventId, item: { artistId } },
              select: { itemId: true, quantity: true, unitPriceMinor: true, item: { select: { name: true, variant: true, currency: true } } }
            });
            if (sales.some(({ item }) => item.currency.toUpperCase() !== existing.currency.toUpperCase())) {
              throw new ConflictException("Merch sales use a different currency than this settlement");
            }
            const merchGross = summarizeMerchSales(sales).grossMinor;
            const pending = merchGross - existing.merchAppliedMinor;
            if (pending <= 0) throw new ConflictException("All merch sales for this show are already included in the gross");
            grossMinor = existing.grossMinor + pending;
            if (!Number.isSafeInteger(grossMinor) || grossMinor > MONEY_MINOR_MAX) throw new BadRequestException("Settlement gross exceeds the supported total");
            merchAppliedMinor = merchGross;
          }
          const netMinor = grossMinor - expenseMinor;
          if (netMinor < 0) throw new BadRequestException("Settlement expenses exceed gross revenue");
          const specs = input.splits ?? existing.splits.map((split) => ({ bandMemberId: split.bandMemberId, basisPoints: split.basisPoints }));
          const allocated = allocateSettlementSplits(netMinor, specs);
          if (input.splits) await tx.memberSplit.deleteMany({ where: { settlementId: id } });
          if (input.splits) await tx.memberSplit.createMany({ data: allocated.map((split) => ({ settlementId: id, ...split })) });
          else for (const split of allocated) await tx.memberSplit.update({ where: { settlementId_bandMemberId: { settlementId: id, bandMemberId: split.bandMemberId } }, data: { amountMinor: split.amountMinor } });
          const updated = await tx.settlement.updateMany({
            where: { id, artistId, status: { not: SettlementStatus.finalized } },
            data: { grossMinor, expenseMinor, netMinor, ...(options.applyMerch ? { merchAppliedMinor } : {}), ...(input.notes !== undefined ? { notes: input.notes } : {}) }
          });
          if (updated.count !== 1) throw new BadRequestException("Finalized settlements are immutable");
          return tx.settlement.findUniqueOrThrow({ where: { id }, include: { splits: true } });
        }, { isolationLevel: "Serializable" });
      } catch (error) {
        const retryable = prismaErrorCode(error) === "P2034";
        if (retryable && attempt < 2) continue;
        if (retryable) throw new ConflictException("Settlement changed while it was being updated; try again");
        throw error;
      }
    }
    if (!row) throw new ConflictException("Settlement changed while it was being updated; try again");
    await this.auditWrite(artistId, "Settlement", id, options.applyMerch ? "settlement.merch_applied" : "settlement.updated", actorLabel, actorOperatorId, { grossMinor: row.grossMinor, expenseMinor: row.expenseMinor, netMinor: row.netMinor, ...(options.applyMerch ? { merchAppliedMinor: row.merchAppliedMinor } : {}) });
    return row;
  }

  async finalizeSettlement(artistId: string, id: string, actorLabel: string, actorOperatorId: string, expectedUpdatedAt?: string) {
    let result: { row: { expenseMinor: number; netMinor: number }; created: boolean; sha256?: string } | null = null;
    for (let attempt = 0; attempt < 3 && !result; attempt += 1) {
      try {
        result = await this.prisma.client.$transaction(async (tx) => {
          const settlement = await tx.settlement.findFirst({ where: { id, artistId }, include: { event: true, splits: { include: { bandMember: true } }, snapshots: true } });
          if (!settlement) throw new NotFoundException("Settlement not found");
          if (settlement.status === SettlementStatus.finalized) return { row: settlement, created: false };
          if (settlement.dealType != null && !expectedUpdatedAt) {
            throw new BadRequestException("Reload and review the settlement totals before finalizing.");
          }
          if (expectedUpdatedAt && settlement.updatedAt.toISOString() !== expectedUpdatedAt) {
            throw new ConflictException("The draft changed. Reload and review it before finalizing.");
          }
          if (settlement.splits.length && settlement.splits.reduce((sum, split) => sum + split.basisPoints, 0) !== 10000) throw new BadRequestException("Member splits must total 100%");
          if (settlement.splits.some((split) => !split.bandMember.active)) throw new BadRequestException("Inactive members cannot receive settlement splits");
          const expenseWhere: Prisma.ExpenseWhereInput = { artistId, eventId: settlement.eventId, currency: { equals: settlement.currency, mode: "insensitive" } };
          const expenses = await tx.expense.aggregate({ where: expenseWhere, _sum: { amountMinor: true } });
          const expenseMinor = expenses._sum.amountMinor ?? 0;
          if (expectedUpdatedAt && expenseMinor !== settlement.expenseMinor) {
            throw new ConflictException("Show expenses changed. Save and review the new totals before finalizing.");
          }
          const netMinor = settlement.grossMinor - expenseMinor;
          if (netMinor < 0) throw new BadRequestException("Settlement expenses exceed gross revenue");
          if (netMinor > 0 && !settlement.splits.length && await tx.bandMember.findFirst({
            where: { artistId, active: true }, select: { id: true }
          })) {
            throw new BadRequestException("Assign member splits before finalizing. Open the show-night settlement sheet to enter the shares.");
          }
          const allocated = allocateSettlementSplits(netMinor, settlement.splits.map((split) => ({ bandMemberId: split.bandMemberId, basisPoints: split.basisPoints })));
          const amountByMember = new Map(allocated.map((split) => [split.bandMemberId, split.amountMinor]));
          const splitAmounts = settlement.splits.map((split) => ({ ...split, amountMinor: amountByMember.get(split.bandMemberId) ?? 0 }));
          const title = `${settlement.event.title} settlement`;
          const body = settlementSnapshotBody({ currency: settlement.currency, grossMinor: settlement.grossMinor, expenseMinor, netMinor, splits: splitAmounts });
          const { bytes, sha256 } = renderTextPdf(title, body);
          await tx.expense.updateMany({ where: { ...expenseWhere, settlementId: null }, data: { settlementId: id } });
          for (const split of splitAmounts) await tx.memberSplit.update({ where: { settlementId_bandMemberId: { settlementId: id, bandMemberId: split.bandMemberId } }, data: { amountMinor: split.amountMinor } });
          const updated = await tx.settlement.updateMany({
            where: { id, artistId, status: { not: SettlementStatus.finalized } },
            data: { expenseMinor, netMinor, status: SettlementStatus.finalized, finalizedAt: new Date() }
          });
          if (updated.count !== 1) throw new ConflictException("Settlement changed while it was being finalized");
          await tx.documentSnapshot.create({ data: { artistId, settlementId: id, kind: "settlement", version: 1, sha256, contentBase64: bytes.toString("base64") } });
          return { row: await tx.settlement.findUniqueOrThrow({ where: { id }, include: { splits: true, snapshots: true } }), created: true, sha256 };
        }, { isolationLevel: "Serializable" });
      } catch (error) {
        if (expectedUpdatedAt && error instanceof ConflictException) throw error;
        const retryable = isSerializationConflict(error);
        if (retryable && attempt < 2) continue;
        if (retryable) throw new ConflictException("Settlement changed while it was being finalized; try again");
        throw error;
      }
    }
    if (!result) throw new ConflictException("Settlement changed while it was being finalized; try again");
    if (result.created) await this.auditWrite(artistId, "Settlement", id, "settlement.finalized", actorLabel, actorOperatorId, { sha256: result.sha256, expenseMinor: result.row.expenseMinor, netMinor: result.row.netMinor });
    return result.row;
  }
}

import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  GROKBOT_CONTACT_KINDS, GROKBOT_INTEREST_LABELS, GROKBOT_RESULT_REVIEW_ACTION, GROKBOT_REVIEW_ONLY,
  bandToday, blockingHoldConflicts, bookingCopyLintViolations, grokBotHandoffPacketSchema, grokBotPlan, grokBotResultHasContactDetails, isGrokBotReviewResult,
  type GrokBotBriefing, type GrokBotResult, type GrokBotResultEntry, type GrokBotReviewResult
} from "@storyboard/shared";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "../generated/prisma/client";
import { AuditSeverity } from "../generated/prisma/enums";
import { ApprovalsService } from "../approvals/approvals.service";
import { AuditService } from "../audit/audit.service";
import { BandRulesService } from "../booking/band-rules.service";
import { opportunityDatesConflicts } from "../booking/opportunity-conflicts";
import { BookingRepliesService } from "../booking/booking-replies.service";
import { PrismaService } from "../prisma/prisma.service";
import { venueTimeZone } from "../venues/venue-contact-history";
import { buildBandGrokBotBriefing } from "./grokbot-briefing";
import { readGrokBotSuggestions } from "./grokbot-suggestions";
import { buildGrokBotPayload, grokBotDeepLink, type GrokBotBrief, type GrokBotKind } from "./grokbot-payload";
import { GROKBOT_CALLBACK_PATH, grokBotDispatchHeaders } from "./grokbot-signature";
import { assertIntegrationsNotPaused } from "../common/band-kill-switches";

const DISPATCH_TIMEOUT_MS = 10_000;
const DISPATCH_PENDING = "dispatch pending";
/** A crashed send can stay `dispatch pending`. Reclaim it only after this age. */
export const DISPATCH_PENDING_STALE_MS = 120_000;
const ESCALATION_SELECT = { id: true, kind: true, status: true, venueId: true, opportunityId: true, replyId: true, summary: true, deepLink: true, suggestedByApp: true, lastError: true, responseNote: true, responseApprovalId: true, respondedAt: true, briefing: true, approvedAt: true, dispatchedAt: true, result: true, createdAt: true, updatedAt: true } as const;
const RESULT_STATUSES = ["not_configured", "sent", "failed", "in_progress"] as const;
const RETRYABLE_STATUSES = ["failed", "not_configured"] as const;

/**
 * Claim a retry only when this row is still the failed or parked snapshot the
 * caller read, and never while another dispatch is in flight. Equality on the
 * observed `lastError` is the lock. A read that already saw `dispatch pending`
 * matches only when `updatedAt` is older than the stale TTL, so a crash
 * mid-fetch can be reclaimed and a live send younger than that TTL still conflicts.
 */
function retryClaimWhere(row: { id: string; artistId: string; lastError: string | null }, now = new Date()) {
  const shared = {
    id: row.id,
    artistId: row.artistId,
    status: { in: [...RETRYABLE_STATUSES] },
    approvedAt: { not: null }
  };
  if (row.lastError === DISPATCH_PENDING) {
    return {
      ...shared,
      lastError: DISPATCH_PENDING,
      updatedAt: { lt: new Date(now.getTime() - DISPATCH_PENDING_STALE_MS) }
    };
  }
  return {
    ...shared,
    AND: [
      { OR: [{ lastError: null }, { lastError: { not: DISPATCH_PENDING } }] },
      { lastError: row.lastError }
    ]
  };
}
const ESCALATION_KINDS_NEEDING_CONTACT = new Set<string>(GROKBOT_CONTACT_KINDS);
const DAY_MS = 86_400_000;
const noonUtc = (day: string) => new Date(`${day}T12:00:00.000Z`);
const shortDay = (day: string) => noonUtc(day).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).replace(",", "");

function briefOf(briefing: unknown): GrokBotBrief | null {
  const value = briefing as Partial<GrokBotBriefing> | null;
  if (!value || typeof value.text !== "string") return null;
  const guardrails = [...GROKBOT_REVIEW_ONLY, ...(Array.isArray(value.guardrails) ? value.guardrails : [])];
  const parsed = grokBotHandoffPacketSchema.safeParse(value.packet);
  if (!parsed.success) {
    if (value.packet) throw new ConflictException("Prepare a fresh handoff to review the current packet.");
    return { plan: value.plan ?? null, guardrails, text: guardrails.join("\n") };
  }
  const packet = parsed.data;
  const offerPlan = grokBotPlan({ kind: value.kind ?? "other", bandName: packet.epk.bandName, dates: packet.availableDates, feeFloor: null, ask: packet.ask });
  const plan = value.plan && offerPlan ? { ...value.plan, ask: packet.ask, dates: offerPlan.dates } : null;
  return { plan, guardrails, text: [...guardrails, "", packet.ask].join("\n"), packet };
}

function dispatchBody(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  if (typeof (payload as { escalationId?: unknown }).escalationId !== "string") return null;
  return JSON.stringify(payload);
}

function assertLegacyResultAllowed(briefing: unknown) {
  // A stored packet requires review even if the packet cannot be parsed.
  if (briefing && typeof briefing === "object" && "packet" in briefing) {
    throw new BadRequestException("Use a version 2 result for this review-only handoff.");
  }
}

/** Audit counts only: never the dates, terms or any contact detail. */
function outcomeAudit(result: GrokBotResult, applied: { taskId: string | null; targetDateSet: boolean }) {
  if (!result.booking) return {};
  return { booking: { reached: result.booking.reached, interest: result.booking.interest, datesOffered: result.booking.datesOffered.length, hasTerms: Boolean(result.booking.offerTerms), followUp: Boolean(result.booking.followUpOn), outcomeTaskId: applied.taskId, targetDateSet: applied.targetDateSet } };
}

export type CreateEscalationInput = {
  kind: GrokBotKind;
  summary: string;
  venueId?: string | undefined;
  opportunityId?: string | undefined;
  replyId?: string | undefined;
  suggestedByApp?: boolean | undefined;
  targetDates?: string[] | undefined;
  ask?: string | undefined;
  fallback?: string | undefined;
};

export type GrokBotAnswer = {
  escalationId: string;
  status: "in_progress" | "answered" | "declined";
  note?: string | undefined;
  result?: GrokBotResult | GrokBotReviewResult | undefined;
  draftReply?: { subject: string; body: string } | undefined;
};

@Injectable()
export class GrokBotEscalationsService {
  private readonly log = new Logger(GrokBotEscalationsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly replies: BookingRepliesService,
    private readonly rules: BandRulesService,
    private readonly approvals: ApprovalsService
  ) {}

  webhookConfigured() {
    return Boolean(this.config.get<string>("GROKBOT_WEBHOOK_URL") && this.config.get<string>("GROKBOT_WEBHOOK_SECRET"));
  }

  list(artistId: string) {
    return this.prisma.client.grokBotEscalation.findMany({
      where: { artistId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: ESCALATION_SELECT
    });
  }

  async create(artistId: string, operator: { id: string; email: string; name?: string | null }, input: CreateEscalationInput) {
    const summary = input.summary.trim();
    if (!summary) throw new BadRequestException("Add a short summary for Grok Bot");
    const db = this.prisma.client;
    const artist = await db.artist.findUniqueOrThrow({ where: { id: artistId }, select: { id: true, slug: true, name: true } });

    let replyId: string | null = null;
    let opportunityId = input.opportunityId ?? null;
    let venueId = input.venueId ?? null;
    if (input.replyId) {
      const reply = await db.bookingReply.findFirst({
        where: { id: input.replyId, artistId, recipient: { campaign: { artistId }, prospect: { artistId } } },
        select: {
          id: true, opportunityId: true,
          recipient: { select: { opportunityId: true, prospect: { select: { venueId: true, opportunityId: true } } } }
        }
      });
      if (!reply) throw new NotFoundException("Booking reply not found");
      const replyOpportunityId = reply.opportunityId ?? reply.recipient.opportunityId ?? reply.recipient.prospect.opportunityId;
      if (opportunityId && replyOpportunityId && opportunityId !== replyOpportunityId) throw new BadRequestException("This reply belongs to another booking.");
      const replyVenueId = reply.recipient.prospect.venueId;
      if (venueId && replyVenueId && venueId !== replyVenueId) throw new BadRequestException("This reply belongs to another venue.");
      replyId = reply.id;
      opportunityId = opportunityId ?? replyOpportunityId;
      venueId = venueId ?? replyVenueId;
    }
    if (opportunityId) {
      const opp = await db.bookingOpportunity.findFirst({ where: { id: opportunityId, artistId }, select: { id: true, venueId: true } });
      if (!opp) throw new NotFoundException("Booking not found");
      if (venueId && opp.venueId && venueId !== opp.venueId) throw new BadRequestException("This booking belongs to another venue.");
      venueId = venueId ?? opp.venueId ?? null;
    }
    const venue = venueId ? await db.venue.findFirst({ where: { id: venueId, artistId }, select: { id: true, name: true, city: true } }) : null;
    if (venueId && !venue) throw new NotFoundException("Venue not found");
    if (!opportunityId && venue) {
      const related = await db.bookingOpportunity.findMany({
        where: { artistId, venueId: venue.id, stage: { notIn: ["closed", "confirmed"] } }, select: { id: true }, take: 2
      });
      if (related.length === 1) opportunityId = related[0]!.id;
    }
    if (input.kind === "call" && !venue) throw new BadRequestException("Pick a venue for Grok Bot to call");
    if (input.kind === "reply_chase" && !venue) throw new BadRequestException("Pick the venue whose reply Grok Bot should chase");
    const zone = await venueTimeZone(db, artistId);
    const today = bandToday(new Date(), zone);
    const targetDates = [...new Set(input.targetDates ?? [])].sort();
    for (const day of targetDates) {
      const parsed = noonUtc(day);
      if (Number.isNaN(parsed.getTime()) || !parsed.toISOString().startsWith(day)) throw new BadRequestException(`${day} is not a real date`);
      if (day < today) throw new BadRequestException(`${day} has already passed. Pick dates from today on.`);
    }

    if (input.kind === "call" && venue) {
      const contacts = await db.contact.findMany({ where: { artistId, venueId: venue.id, phone: { not: null } }, select: { phone: true } });
      if (!contacts.some(({ phone }) => phone?.trim())) throw new BadRequestException("Add the venue’s public phone to prepare a call.");
    }

    if (venueId && ESCALATION_KINDS_NEEDING_CONTACT.has(input.kind)) {
      const dnc = await db.venue.findFirst({ where: { id: venueId, artistId, doNotContact: true }, select: { name: true } });
      if (dnc) throw new BadRequestException(`${dnc.name} is marked do not contact. Nothing was handed to Grok Bot.`);
    }

    const webUrl = this.config.get<string>("WEB_URL") ?? "http://localhost:3000";
    const deepLink = grokBotDeepLink(webUrl, { opportunityId, replyId, venueId: venue?.id ?? null });
    const briefing = await buildBandGrokBotBriefing(db, this.rules, {
      artistId, bandName: artist.name, kind: input.kind, summary, venueId: venue?.id ?? null, opportunityId,
      targetDates, ask: input.ask, fallback: input.fallback
    });

    // A handoff waits for an owner. Nothing goes to Grok Bot until an owner approves it.
    const row = await db.grokBotEscalation.create({
      data: { artistId, kind: input.kind, status: "awaiting_approval", venueId: venue?.id ?? null, opportunityId, replyId, summary, deepLink, requestedByOperatorId: operator.id, suggestedByApp: input.suggestedByApp === true, payload: {}, briefing: briefing as unknown as Prisma.InputJsonValue }
    });
    await this.audit.log({ artistId, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: "grokbot.escalation.requested", actorLabel: operator.email, actorOperatorId: operator.id, metadata: { kind: input.kind, venueId: venue?.id ?? null, opportunityId, replyId, suggestedByApp: input.suggestedByApp === true, awaitingApproval: true, targetDates: targetDates.length } });
    return this.get(artistId, row.id);
  }

  /**
   * Owner sign-off. Only now is the existing signed webhook sent (if this
   * server has one); without it the briefing stays in the app for the owner
   * to hand over. A venue marked do not contact since the request is refused.
   */
  async approve(artistId: string, id: string, operator: { id: string; email: string; name?: string | null }) {
    const db = this.prisma.client;
    const row = await db.grokBotEscalation.findFirst({ where: { id, artistId } });
    if (!row) throw new NotFoundException("Escalation not found");
    if (row.status !== "awaiting_approval") throw new ConflictException("This handoff is not waiting for approval.");
    await assertIntegrationsNotPaused(this.prisma, artistId);
    const { venue, brief } = await this.assertHandoffStillSafe(artistId, row);
    const configured = this.webhookConfigured();
    const artist = await db.artist.findUniqueOrThrow({ where: { id: artistId }, select: { id: true, slug: true, name: true } });
    const requester = await db.operator.findUnique({ where: { id: row.requestedByOperatorId }, select: { id: true, name: true } });
    const apiUrl = (this.config.get<string>("API_URL") ?? "http://localhost:4000").replace(/\/+$/, "");
    const payload = buildGrokBotPayload({
      escalationId: row.id, createdAt: row.createdAt, artist, kind: row.kind, venue: venue ? { id: venue.id, name: venue.name, city: venue.city } : null, venuePublicPhone: null,
      opportunityId: row.opportunityId, replyId: row.replyId, summary: grokBotResultHasContactDetails(row.summary) || bookingCopyLintViolations(row.summary).length ? "Prepare a result for band review." : row.summary, deepLink: row.deepLink,
      requestedBy: { id: row.requestedByOperatorId, name: requester?.name ?? null },
      suggestedByApp: row.suggestedByApp, callbackUrl: `${apiUrl}${GROKBOT_CALLBACK_PATH}`,
      brief
    });
    await db.$transaction(async (tx) => {
      const claimed = await tx.grokBotEscalation.updateMany({
        where: { id: row.id, artistId, status: "awaiting_approval" },
        data: {
          payload, status: configured ? "failed" : "not_configured", lastError: configured ? DISPATCH_PENDING : null,
          approvedByOperatorId: operator.id, approvedAt: new Date()
        }
      });
      if (claimed.count !== 1) throw new ConflictException("This handoff is not waiting for approval.");
      await this.audit.log({
        artistId, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: "grokbot.escalation.approved",
        actorLabel: operator.email, actorOperatorId: operator.id, metadata: { kind: row.kind }
      }, tx);
    });

    if (!configured) {
      await this.audit.log({ artistId, severity: AuditSeverity.warning, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: "grokbot.escalation.not_configured", actorLabel: operator.email, actorOperatorId: operator.id, metadata: { kind: row.kind } });
      return this.get(artistId, row.id);
    }
    const result = await this.dispatch(JSON.stringify(payload));
    await db.grokBotEscalation.updateMany({
      where: { id: row.id, artistId, status: "failed", lastError: DISPATCH_PENDING },
      data: {
        status: result.ok ? "sent" : "failed",
        lastError: result.ok ? null : result.error,
        ...(result.ok ? { dispatchedAt: new Date() } : {})
      }
    });
    await this.audit.log({ artistId, severity: result.ok ? AuditSeverity.info : AuditSeverity.warning, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: result.ok ? "grokbot.escalation.sent" : "grokbot.escalation.failed", actorLabel: operator.email, actorOperatorId: operator.id, metadata: result.ok ? { kind: row.kind, httpStatus: result.status } : { kind: row.kind, error: result.error } });
    return this.get(artistId, row.id);
  }

  /**
   * Owner re-dispatch. Only an already-approved handoff in `failed` or
   * `not_configured` can be sent again. Other states conflict.
   */
  async retry(artistId: string, id: string, operator: { id: string; email: string }) {
    const db = this.prisma.client;
    const row = await db.grokBotEscalation.findFirst({ where: { id, artistId } });
    if (!row) throw new NotFoundException("Escalation not found");
    if (!row.approvedAt || !RETRYABLE_STATUSES.includes(row.status as (typeof RETRYABLE_STATUSES)[number])) {
      throw new ConflictException("Only an approved handoff that failed to send, or is waiting for a connection, can be retried.");
    }
    await assertIntegrationsNotPaused(this.prisma, artistId);
    await this.assertHandoffStillSafe(artistId, row);
    const body = dispatchBody(row.payload);
    if (!body) throw new ConflictException("This handoff has no packet to send. Prepare a fresh one.");
    const claimWhere = retryClaimWhere(row);
    if (!this.webhookConfigured()) {
      const parked = await db.grokBotEscalation.updateMany({ where: claimWhere, data: { status: "not_configured", lastError: null } });
      if (parked.count !== 1) throw new ConflictException("Only an approved handoff that failed to send, or is waiting for a connection, can be retried.");
      await this.audit.log({
        artistId, severity: AuditSeverity.warning, aggregateType: "GrokBotEscalation", aggregateId: row.id,
        action: "grokbot.escalation.retried", actorLabel: operator.email, actorOperatorId: operator.id,
        metadata: { kind: row.kind, dispatchStatus: "not_configured" }
      });
      return this.get(artistId, row.id);
    }
    const claimed = await db.grokBotEscalation.updateMany({
      where: claimWhere,
      data: { status: "failed", lastError: DISPATCH_PENDING }
    });
    if (claimed.count !== 1) throw new ConflictException("Only an approved handoff that failed to send, or is waiting for a connection, can be retried.");
    const result = await this.dispatch(body);
    await db.grokBotEscalation.updateMany({
      where: { id: row.id, artistId, status: "failed", lastError: DISPATCH_PENDING },
      data: {
        status: result.ok ? "sent" : "failed",
        lastError: result.ok ? null : result.error,
        ...(result.ok ? { dispatchedAt: new Date() } : {})
      }
    });
    await this.audit.log({
      artistId,
      severity: result.ok ? AuditSeverity.info : AuditSeverity.warning,
      aggregateType: "GrokBotEscalation",
      aggregateId: row.id,
      action: "grokbot.escalation.retried",
      actorLabel: operator.email,
      actorOperatorId: operator.id,
      metadata: result.ok
        ? { kind: row.kind, dispatchStatus: "sent", httpStatus: result.status }
        : { kind: row.kind, dispatchStatus: "failed", error: result.error }
    });
    return this.get(artistId, row.id);
  }

  /** Withdraw or decline a handoff before it is approved. */
  async cancel(artistId: string, id: string, operator: { id: string; email: string }) {
    const updated = await this.prisma.client.grokBotEscalation.updateMany({ where: { id, artistId, status: "awaiting_approval" }, data: { status: "cancelled" } });
    if (updated.count !== 1) {
      await this.get(artistId, id);
      throw new ConflictException("Only a handoff waiting for approval can be withdrawn.");
    }
    await this.audit.log({ artistId, aggregateType: "GrokBotEscalation", aggregateId: id, action: "grokbot.escalation.cancelled", actorLabel: operator.email, actorOperatorId: operator.id, metadata: {} });
    return this.get(artistId, id);
  }

  /** A person records what Grok Bot found (for example from a chat). Only after an owner approved the handoff. */
  async recordResult(artistId: string, id: string, input: GrokBotResultEntry, operator: { id: string; email: string }) {
    const db = this.prisma.client;
    const row = await db.grokBotEscalation.findFirst({ where: { id, artistId }, select: { id: true, approvedAt: true, status: true, result: true, opportunityId: true, venueId: true, summary: true, briefing: true } });
    if (!row) throw new NotFoundException("Escalation not found");
    if (!row.approvedAt) throw new ConflictException("An owner has to approve this handoff first.");
    if (row.result) throw new ConflictException("A result is already recorded for this handoff.");
    assertLegacyResultAllowed(row.briefing);
    const { followUpTask, ...result } = input;
    const claimed = await db.grokBotEscalation.updateMany({
      where: { id: row.id, artistId, result: { equals: Prisma.DbNull } },
      data: { result: result as unknown as Prisma.InputJsonValue, status: "answered", respondedAt: new Date(), responseNote: result.summary }
    });
    if (claimed.count !== 1) throw new ConflictException("A result is already recorded for this handoff.");
    const applied = await this.applyBookingOutcome(db, artistId, row, result);
    let taskId: string | null = null;
    if (followUpTask && result.nextSteps[0]) {
      const sourceKey = `grokbot-result:${row.id}`;
      const task = await db.task.upsert({
        where: { artistId_sourceKey: { artistId, sourceKey } },
        create: { artistId, sourceKey, opportunityId: row.opportunityId, title: `Next step from Grok Bot: ${result.nextSteps[0]}`.slice(0, 300), dueAt: new Date(Date.now() + 2 * 86_400_000) },
        update: {},
        select: { id: true }
      });
      taskId = task.id;
    }
    await this.audit.log({ artistId, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: "grokbot.escalation.result_recorded", actorLabel: operator.email, actorOperatorId: operator.id, metadata: { outcome: result.outcome, facts: result.facts.length, nextSteps: result.nextSteps.length, taskId, ...outcomeAudit(result, applied) } });
    return { ...(await this.get(artistId, row.id)), taskId, outcomeTaskId: applied.taskId, targetDateSet: applied.targetDateSet };
  }

  async recordReviewResult(artistId: string, id: string, result: GrokBotReviewResult, operator: { id: string; email: string }) {
    const saved = await this.saveReviewResult(artistId, id, result, operator.email, operator.id);
    if (saved.duplicate) throw new ConflictException("A result is already recorded for this handoff.");
    return this.get(artistId, id);
  }

  private async saveReviewResult(artistId: string, id: string, result: GrokBotReviewResult, actorLabel: string, actorOperatorId: string | null) {
    return this.prisma.client.$transaction(async (tx) => {
      const row = await tx.grokBotEscalation.findFirst({
        where: { id, artistId },
        select: { status: true, approvedAt: true, opportunityId: true, venueId: true, requestedByOperatorId: true }
      });
      if (!row) throw new NotFoundException("Escalation not found");
      if (!row.approvedAt || row.status === "cancelled") throw new ConflictException("An owner has to approve this handoff first.");
      const claimed = await tx.grokBotEscalation.updateMany({
        where: { id, artistId, status: { in: [...RESULT_STATUSES] }, result: { equals: Prisma.DbNull }, approvedAt: { not: null } },
        data: { status: "answered", result, responseNote: result.notes, respondedAt: new Date(), lastError: null }
      });
      if (!claimed.count) {
        const current = await tx.grokBotEscalation.findFirstOrThrow({ where: { id, artistId }, select: { status: true, responseApprovalId: true } });
        return { ok: true, duplicate: true, escalationId: id, status: current.status, approvalId: current.responseApprovalId };
      }

      const opportunity = row.opportunityId ? await tx.bookingOpportunity.findFirst({
        where: { id: row.opportunityId, artistId }, select: { id: true, title: true }
      }) : null;
      if (row.opportunityId && !opportunity) throw new ConflictException("The linked booking is unavailable.");
      const venue = !opportunity && row.venueId ? await tx.venue.findFirst({
        where: { id: row.venueId, artistId }, select: { name: true }
      }) : null;
      const subject = opportunity?.title ?? venue?.name;
      const [approval] = await this.approvals.createMany(artistId, [{
        title: subject ? `Review Grok Bot result for ${subject}`.slice(0, 300) : "Review Grok Bot result",
        actionType: GROKBOT_RESULT_REVIEW_ACTION, status: "pending",
        sourceKey: `grokbot_result_v2:${id}`, opportunityId: opportunity?.id ?? null,
        payload: { grokBotEscalationId: id, result }, proposedBy: actorLabel, actorOperatorId
      }], { tx });
      if (!approval) throw new ConflictException("The result could not be added to Approvals.");
      await tx.grokBotEscalation.update({ where: { id }, data: { responseApprovalId: approval.id } });
      if (!actorOperatorId) {
        await tx.workflowNotification.create({
          data: {
            artistId, recipientOperatorId: row.requestedByOperatorId, kind: "grokbot_answer_received",
            title: "Grok Bot result ready for review", body: "Review the result in Approvals.",
            metadata: { grokBotEscalationId: id, approvalId: approval.id, href: `/approvals#approval-${encodeURIComponent(approval.id)}` }
          }
        });
      }
      await this.audit.log({
        artistId, aggregateType: "GrokBotEscalation", aggregateId: id, action: "grokbot.escalation.result_proposed",
        actorLabel, actorOperatorId, metadata: { approvalId: approval.id, outcome: result.outcome, offeredDates: result.offeredDates.length, hasFee: Boolean(result.fee), hasTerms: Boolean(result.terms), hasDraft: Boolean(result.draftReply) }
      }, tx);
      return { ok: true, duplicate: false, escalationId: id, status: "answered" as const, approvalId: approval.id };
    });
  }

  /**
   * A call or chase outcome flows into the booking: the first date offered
   * fills an empty target date, and one task holds the dates, terms and
   * follow-up. Nothing is accepted or sent; the band decides.
   */
  private async applyBookingOutcome(
    db: Pick<Prisma.TransactionClient, "venue" | "bookingOpportunity" | "task">,
    artistId: string,
    row: { id: string; opportunityId: string | null; venueId: string | null },
    result: GrokBotResult
  ): Promise<{ taskId: string | null; targetDateSet: boolean }> {
    const outcome = result.booking;
    if (!outcome) return { taskId: null, targetDateSet: false };
    const dates = [...new Set(outcome.datesOffered)].sort();
    let targetDateSet = false;
    if (dates[0] && row.opportunityId) {
      const updated = await db.bookingOpportunity.updateMany({ where: { id: row.opportunityId, artistId, targetDate: null }, data: { targetDate: noonUtc(dates[0]) } });
      targetDateSet = updated.count === 1;
    }
    if (!dates.length && !outcome.offerTerms && !outcome.followUpOn) return { taskId: null, targetDateSet };
    const venue = row.venueId ? await db.venue.findFirst({ where: { id: row.venueId, artistId }, select: { name: true } }) : null;
    const parts = [
      `${venue?.name ?? "Venue"}: ${outcome.reached ? GROKBOT_INTEREST_LABELS[outcome.interest].toLowerCase() : "not reached"}.`,
      dates.length ? `Dates offered: ${dates.map(shortDay).join(", ")}.` : "",
      outcome.offerTerms ? `Terms: ${outcome.offerTerms}.` : "",
      outcome.followUpOn ? `Follow up ${shortDay(outcome.followUpOn)}${outcome.followUpNote ? `: ${outcome.followUpNote}` : ""}.` : ""
    ].filter(Boolean);
    const sourceKey = `grokbot-outcome:${row.id}`;
    const task = await db.task.upsert({
      where: { artistId_sourceKey: { artistId, sourceKey } },
      create: { artistId, sourceKey, opportunityId: row.opportunityId, title: parts.join(" ").replace(/\.\.+/g, ".").slice(0, 300), dueAt: outcome.followUpOn ? noonUtc(outcome.followUpOn) : new Date(Date.now() + DAY_MS) },
      update: {},
      select: { id: true }
    });
    return { taskId: task.id, targetDateSet };
  }

  /**
   * The same venue and calendar guards as approval. A venue marked do not
   * contact, or dates that no longer fit, stops the send before any webhook.
   */
  private async assertHandoffStillSafe(artistId: string, row: { venueId: string | null; kind: string; opportunityId: string | null; briefing: unknown }) {
    const db = this.prisma.client;
    const venue = row.venueId ? await db.venue.findFirst({ where: { id: row.venueId, artistId }, select: { id: true, name: true, city: true, doNotContact: true } }) : null;
    if (row.venueId && !venue) throw new ConflictException("The linked venue is unavailable.");
    if (venue?.doNotContact && ESCALATION_KINDS_NEEDING_CONTACT.has(row.kind)) {
      throw new ConflictException(`${venue.name} is now marked do not contact. Decline this handoff instead.`);
    }
    const brief = briefOf(row.briefing);
    if (brief?.packet?.availableDates.length) {
      const { availableDates, timezone } = brief.packet;
      const now = new Date();
      const conflicts = await opportunityDatesConflicts(db, artistId, availableDates.map((date) => ({
        date, ...(row.opportunityId ? { excludeOpportunityId: row.opportunityId } : {}), city: venue?.city ?? null
      })), now);
      if (availableDates.some((date, index) => date < bandToday(now, timezone) || blockingHoldConflicts(conflicts[index] ?? []).length)) {
        throw new ConflictException("Availability changed. Prepare a fresh handoff to review current dates.");
      }
    }
    return { venue, brief };
  }

  /** Read-only suggestions for the chosen band. */
  suggestions(artistId: string) {
    return readGrokBotSuggestions(this.prisma.client, artistId);
  }

  async get(artistId: string, id: string) {
    const row = await this.prisma.client.grokBotEscalation.findFirst({ where: { id, artistId }, select: ESCALATION_SELECT });
    if (!row) throw new NotFoundException("Escalation not found");
    return row;
  }

  private async dispatch(body: string): Promise<{ ok: true; status: number } | { ok: false; error: string }> {
    const url = this.config.get<string>("GROKBOT_WEBHOOK_URL")!;
    const secret = this.config.get<string>("GROKBOT_WEBHOOK_SECRET")!;
    const ts = Math.floor(Date.now() / 1000);
    const headers = grokBotDispatchHeaders({
      secret,
      timestamp: ts,
      body,
      bearerToken: this.config.get<string>("GROKBOT_WEBHOOK_BEARER_TOKEN")
    });
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS)
      });
      if (!res.ok) return { ok: false, error: `webhook responded ${res.status}` };
      return { ok: true, status: res.status };
    } catch (error) {
      this.log.warn(`Grok Bot webhook dispatch failed: ${error instanceof Error ? error.name : "error"}`);
      return { ok: false, error: error instanceof Error && error.name === "TimeoutError" ? "webhook timed out" : "webhook unreachable" };
    }
  }

  /** Record a signed callback using the handoff's saved result format. */
  async receiveAnswer(answer: GrokBotAnswer) {
    const db = this.prisma.client;
    const row = await db.grokBotEscalation.findUnique({ where: { id: answer.escalationId } });
    if (!row) throw new NotFoundException("Escalation not found");
    const result = answer.result;
    if (result && isGrokBotReviewResult(result)) {
      if (answer.status !== "answered") throw new BadRequestException("A structured result must complete the handoff.");
      return this.saveReviewResult(row.artistId, row.id, result, "Grok Bot", null);
    }
    if (row.status === "answered" || row.status === "declined") return { ok: true, duplicate: true, escalationId: row.id, status: row.status };
    // Grok Bot only answers handoffs an owner approved and that were sent to it.
    if (row.status === "awaiting_approval" || row.status === "cancelled" || !row.approvedAt) throw new ConflictException("This handoff was not approved for Grok Bot.");
    if (answer.status === "answered" || result || answer.draftReply) {
      assertLegacyResultAllowed(row.briefing);
    }
    const { artistId } = row;
    const actorLabel = "Grok Bot";

    let approvalId: string | null = null;
    let note = answer.note?.trim() || null;
    if (answer.draftReply) {
      if (row.replyId) {
        const prepared = await this.replies.prepareApproval(artistId, row.replyId, answer.draftReply, actorLabel, row.requestedByOperatorId);
        approvalId = (prepared.approval as { id: string }).id;
      } else {
        note = [note, `Suggested message - ${answer.draftReply.subject}\n\n${answer.draftReply.body}`].filter(Boolean).join("\n\n");
      }
    }

    const finished = answer.status !== "in_progress";
    await db.$transaction(async (tx) => {
      const applied = result && !row.result ? await this.applyBookingOutcome(tx, artistId, row, result) : null;
      await tx.grokBotEscalation.update({ where: { id: row.id }, data: { status: answer.status, ...(note ? { responseNote: note } : {}), ...(result && !row.result ? { result: result as unknown as Prisma.InputJsonValue } : {}), ...(approvalId ? { responseApprovalId: approvalId } : {}), ...(finished ? { respondedAt: new Date() } : {}) } });
      await tx.workflowNotification.create({ data: { artistId, recipientOperatorId: row.requestedByOperatorId, kind: "grokbot_answer_received", title: answer.status === "in_progress" ? "Grok Bot is working on your request" : answer.status === "declined" ? "Grok Bot couldn't take this one" : approvalId ? "Grok Bot drafted a reply for your approval" : "Grok Bot answered your request", body: (note ?? row.summary).slice(0, 500), metadata: { grokBotEscalationId: row.id, approvalId, href: row.deepLink } } });
      await this.audit.log({ artistId, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: `grokbot.escalation.${answer.status}`, actorLabel, actorOperatorId: null, metadata: { approvalId, hasNote: Boolean(note), ...(applied && result ? outcomeAudit(result, applied) : {}) } }, tx);
    });
    return { ok: true, duplicate: false, escalationId: row.id, status: answer.status, approvalId };
  }
}

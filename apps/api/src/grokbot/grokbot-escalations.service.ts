import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { GROKBOT_CONTACT_KINDS, GROKBOT_INTEREST_LABELS, bandToday, buildGrokBotBriefing, grokBotPlan, grokBotSuggestions, type GrokBotBriefing, type GrokBotResult, type GrokBotResultEntry } from "@storyboard/shared";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "../generated/prisma/client";
import { AuditSeverity, BookingStage, DealStatus } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { BandRulesService } from "../booking/band-rules.service";
import { crmWebsite } from "../booking-agent/venue-discovery-sources";
import { BookingRepliesService } from "../booking/booking-replies.service";
import { PrismaService } from "../prisma/prisma.service";
import { venueContactHistory, venueTimeZone } from "../venues/venue-contact-history";
import { buildGrokBotPayload, grokBotDeepLink, type GrokBotKind } from "./grokbot-payload";
import { GROKBOT_CALLBACK_PATH, GROKBOT_HUB_SIGNATURE_HEADER, signGrokBotBody, signGrokBotHubBody } from "./grokbot-signature";

const DISPATCH_TIMEOUT_MS = 10_000;
const ESCALATION_SELECT = { id: true, kind: true, status: true, venueId: true, opportunityId: true, replyId: true, summary: true, deepLink: true, suggestedByApp: true, lastError: true, responseNote: true, responseApprovalId: true, respondedAt: true, briefing: true, approvedAt: true, result: true, createdAt: true } as const;
/** Escalations still waiting or in flight; a venue or booking with one is not suggested again. */
const OPEN_STATUSES = ["awaiting_approval", "not_configured", "sent", "failed", "in_progress"] as const;
const ESCALATION_KINDS_NEEDING_CONTACT = new Set<string>(GROKBOT_CONTACT_KINDS);
const DAY_MS = 86_400_000;
const noonUtc = (day: string) => new Date(`${day}T12:00:00.000Z`);
const shortDay = (day: string) => noonUtc(day).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).replace(",", "");

function briefOf(briefing: unknown) {
  const value = briefing as Partial<GrokBotBriefing> | null;
  if (!value || typeof value.text !== "string") return null;
  return { plan: value.plan ?? null, guardrails: Array.isArray(value.guardrails) ? value.guardrails : [], text: value.text };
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
  result?: GrokBotResult | undefined;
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
    private readonly rules: BandRulesService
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
      const reply = await db.bookingReply.findFirst({ where: { id: input.replyId, artistId }, select: { id: true, opportunityId: true, recipient: { select: { prospect: { select: { venueId: true } } } } } });
      if (!reply) throw new NotFoundException("Booking reply not found");
      replyId = reply.id;
      opportunityId = opportunityId ?? reply.opportunityId ?? null;
      venueId = venueId ?? reply.recipient?.prospect?.venueId ?? null;
    }
    if (opportunityId) {
      const opp = await db.bookingOpportunity.findFirst({ where: { id: opportunityId, artistId }, select: { id: true, venueId: true } });
      if (!opp) throw new NotFoundException("Booking not found");
      venueId = venueId ?? opp.venueId ?? null;
    }
    const venue = venueId ? await db.venue.findFirst({ where: { id: venueId, artistId }, select: { id: true, name: true, city: true } }) : null;
    if (venueId && !venue) throw new NotFoundException("Venue not found");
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

    // Only a call needs a number, and only the venue's own listed phone (never a person's email).
    let venuePublicPhone: string | null = null;
    if (input.kind === "call" && venue) {
      const contact = await db.contact.findFirst({ where: { artistId, venueId: venue.id, phone: { not: null } }, orderBy: { createdAt: "asc" }, select: { phone: true } });
      venuePublicPhone = contact?.phone?.trim() || null;
      if (!venuePublicPhone) throw new BadRequestException("Add the venue's public phone number to a venue contact before asking for a call");
    }

    if (venueId && ESCALATION_KINDS_NEEDING_CONTACT.has(input.kind)) {
      const dnc = await db.venue.findFirst({ where: { id: venueId, artistId, doNotContact: true }, select: { name: true } });
      if (dnc) throw new BadRequestException(`${dnc.name} is marked do not contact. Nothing was handed to Grok Bot.`);
    }

    const webUrl = this.config.get<string>("WEB_URL") ?? "http://localhost:3000";
    const deepLink = grokBotDeepLink(webUrl, { opportunityId, replyId, venueId: venue?.id ?? null });
    const briefing = await this.briefing(artistId, artist.name, input.kind, summary, venue, opportunityId, { targetDates, ask: input.ask, fallback: input.fallback });

    // A handoff waits for an owner. Nothing goes to Grok Bot until an owner approves it.
    const row = await db.grokBotEscalation.create({
      data: { artistId, kind: input.kind, status: "awaiting_approval", venueId: venue?.id ?? null, opportunityId, replyId, summary, deepLink, requestedByOperatorId: operator.id, suggestedByApp: input.suggestedByApp === true, payload: {}, briefing: briefing as unknown as Prisma.InputJsonValue }
    });
    await this.audit.log({ artistId, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: "grokbot.escalation.requested", actorLabel: operator.email, actorOperatorId: operator.id, metadata: { kind: input.kind, venueId: venue?.id ?? null, opportunityId, replyId, suggestedByApp: input.suggestedByApp === true, awaitingApproval: true, targetDates: targetDates.length } });
    return this.get(artistId, row.id);
  }

  /** The briefing packet: goal, context, facts the band already has, questions and guardrails. Names only; no contact details. */
  private async briefing(artistId: string, bandName: string, kind: GrokBotKind, summary: string, venue: { id: string; name: string; city: string | null } | null, opportunityId: string | null, ask: { targetDates: string[]; ask?: string | undefined; fallback?: string | undefined }) {
    const db = this.prisma.client;
    const [rulesView, venueRow, booking, history, zone] = await Promise.all([
      this.rules.get(artistId),
      venue ? db.venue.findFirst({ where: { id: venue.id, artistId }, select: { relationshipTier: true, _count: { select: { events: { where: { artistId, status: { not: "cancelled" }, startsAt: { lt: new Date() } } } } } } }) : null,
      opportunityId ? db.bookingOpportunity.findFirst({ where: { id: opportunityId, artistId }, select: { title: true, stage: true, targetDate: true } }) : null,
      venue ? venueContactHistory(db, artistId, [venue.id]) : Promise.resolve(new Map<string, Date>()),
      venueTimeZone(db, artistId)
    ]);
    const last = venue ? history.get(venue.id) ?? null : null;
    const dates = ask.targetDates.length ? ask.targetDates : booking?.targetDate ? [booking.targetDate.toISOString().slice(0, 10)] : [];
    const feeFloor = rulesView.facts.find((fact) => fact.startsWith("Fee floor: "))?.slice("Fee floor: ".length) ?? null;
    return buildGrokBotBriefing({
      plan: grokBotPlan({ kind, bandName, dates, feeFloor, ask: ask.ask, fallback: ask.fallback }),
      kind, summary, bandName,
      venue: venue ? { name: venue.name, city: venue.city, tier: venueRow?.relationshipTier ?? null, lastContactedOn: last ? bandToday(last, zone) : null, showsPlayed: venueRow?._count.events ?? 0 } : null,
      booking: booking ? { title: booking.title, stage: booking.stage, targetDate: booking.targetDate ? booking.targetDate.toISOString().slice(0, 10) : null } : null,
      bandFacts: rulesView.facts
    });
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
    const venue = row.venueId ? await db.venue.findFirst({ where: { id: row.venueId, artistId }, select: { id: true, name: true, city: true, doNotContact: true } }) : null;
    if (venue?.doNotContact && ESCALATION_KINDS_NEEDING_CONTACT.has(row.kind)) {
      throw new ConflictException(`${venue.name} is now marked do not contact. Decline this handoff instead.`);
    }
    let venuePublicPhone: string | null = null;
    if (row.kind === "call" && venue) {
      const contact = await db.contact.findFirst({ where: { artistId, venueId: venue.id, phone: { not: null } }, orderBy: { createdAt: "asc" }, select: { phone: true } });
      venuePublicPhone = contact?.phone?.trim() || null;
      if (!venuePublicPhone) throw new ConflictException("The venue no longer has a public phone number on file.");
    }
    const configured = this.webhookConfigured();
    const claimed = await db.grokBotEscalation.updateMany({
      where: { id: row.id, artistId, status: "awaiting_approval" },
      data: { status: configured ? "failed" : "not_configured", lastError: configured ? "dispatch pending" : null, approvedByOperatorId: operator.id, approvedAt: new Date() }
    });
    if (claimed.count !== 1) throw new ConflictException("This handoff is not waiting for approval.");
    await this.audit.log({ artistId, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: "grokbot.escalation.approved", actorLabel: operator.email, actorOperatorId: operator.id, metadata: { kind: row.kind } });

    const artist = await db.artist.findUniqueOrThrow({ where: { id: artistId }, select: { id: true, slug: true, name: true } });
    const requester = await db.operator.findUnique({ where: { id: row.requestedByOperatorId }, select: { id: true, name: true } });
    const apiUrl = (this.config.get<string>("API_URL") ?? "http://localhost:4000").replace(/\/+$/, "");
    const payload = buildGrokBotPayload({
      escalationId: row.id, createdAt: row.createdAt, artist, kind: row.kind, venue: venue ? { id: venue.id, name: venue.name, city: venue.city } : null, venuePublicPhone,
      opportunityId: row.opportunityId, replyId: row.replyId, summary: row.summary, deepLink: row.deepLink,
      requestedBy: { id: row.requestedByOperatorId, name: requester?.name ?? null },
      suggestedByApp: row.suggestedByApp, callbackUrl: `${apiUrl}${GROKBOT_CALLBACK_PATH}`,
      brief: briefOf(row.briefing)
    });
    await db.grokBotEscalation.update({ where: { id: row.id }, data: { payload } });

    if (!configured) {
      await this.audit.log({ artistId, severity: AuditSeverity.warning, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: "grokbot.escalation.not_configured", actorLabel: operator.email, actorOperatorId: operator.id, metadata: { kind: row.kind } });
      return this.get(artistId, row.id);
    }
    const result = await this.dispatch(JSON.stringify(payload));
    await db.grokBotEscalation.update({ where: { id: row.id }, data: { status: result.ok ? "sent" : "failed", lastError: result.ok ? null : result.error } });
    await this.audit.log({ artistId, severity: result.ok ? AuditSeverity.info : AuditSeverity.warning, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: result.ok ? "grokbot.escalation.sent" : "grokbot.escalation.failed", actorLabel: operator.email, actorOperatorId: operator.id, metadata: result.ok ? { kind: row.kind, httpStatus: result.status } : { kind: row.kind, error: result.error } });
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
    const row = await db.grokBotEscalation.findFirst({ where: { id, artistId }, select: { id: true, approvedAt: true, status: true, result: true, opportunityId: true, venueId: true, summary: true } });
    if (!row) throw new NotFoundException("Escalation not found");
    if (!row.approvedAt) throw new ConflictException("An owner has to approve this handoff first.");
    if (row.result) throw new ConflictException("A result is already recorded for this handoff.");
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

  /** Read-only: where asking Grok Bot would help. Never for do-not-contact venues or work already handed off. */
  async suggestions(artistId: string) {
    const db = this.prisma.client;
    const [venues, offers, open] = await Promise.all([
      db.venue.findMany({
        where: { artistId, doNotContact: false },
        orderBy: { id: "asc" },
        take: 500,
        select: {
          id: true, name: true, notes: true, doNotContact: true,
          contacts: { where: { artistId }, select: { email: true, phone: true }, take: 20 },
          bookingProspects: { where: { artistId, websiteUrl: { not: null } }, take: 1, select: { id: true } },
          _count: { select: { bookingProspects: { where: { artistId, campaignRecipients: { some: { status: "sent", followUpDueAt: { lte: new Date() }, campaign: { artistId } } } } } } }
        }
      }),
      db.bookingOpportunity.findMany({
        where: { artistId, stage: BookingStage.offer, deals: { none: { status: { in: [DealStatus.accepted, DealStatus.completed] } } } },
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        take: 5,
        select: { id: true, title: true, venue: { select: { name: true, doNotContact: true } } }
      }),
      db.grokBotEscalation.findMany({ where: { artistId, status: { in: [...OPEN_STATUSES] } }, select: { venueId: true, opportunityId: true } })
    ]);
    const openVenues = new Set(open.map((row) => row.venueId).filter(Boolean));
    const openOffers = new Set(open.map((row) => row.opportunityId).filter(Boolean));
    return grokBotSuggestions(
      venues.map((venue) => ({
        id: venue.id, name: venue.name, doNotContact: venue.doNotContact, openHandoff: openVenues.has(venue.id),
        hasEmail: venue.contacts.some((contact) => Boolean(contact.email?.trim())),
        hasPhone: venue.contacts.some((contact) => Boolean(contact.phone?.trim())),
        hasWebsite: Boolean(crmWebsite(venue.notes)) || venue.bookingProspects.length > 0,
        unansweredPitch: venue._count.bookingProspects > 0
      })),
      offers.map((offer) => ({ id: offer.id, title: offer.title, venueName: offer.venue?.name ?? null, doNotContact: offer.venue?.doNotContact ?? false, openHandoff: openOffers.has(offer.id) }))
    );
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
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-storyboard-event": "grokbot.escalation", "x-storyboard-timestamp": String(ts), "x-storyboard-signature": signGrokBotBody(secret, ts, body), [GROKBOT_HUB_SIGNATURE_HEADER]: signGrokBotHubBody(secret, body) },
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

  /** Inbound answer: records a note and, for a reply thread, a pending draft approval. Never sends. */
  async receiveAnswer(answer: GrokBotAnswer) {
    const db = this.prisma.client;
    const row = await db.grokBotEscalation.findUnique({ where: { id: answer.escalationId } });
    if (!row) throw new NotFoundException("Escalation not found");
    if (row.status === "answered" || row.status === "declined") return { ok: true, duplicate: true, escalationId: row.id, status: row.status };
    // Grok Bot only answers handoffs an owner approved and that were sent to it.
    if (row.status === "awaiting_approval" || row.status === "cancelled" || !row.approvedAt) throw new ConflictException("This handoff was not approved for Grok Bot.");
    const { artistId } = row;
    const actorLabel = "Grok Bot";

    let approvalId: string | null = null;
    let note = answer.note?.trim() || null;
    if (answer.draftReply) {
      if (row.replyId) {
        const prepared = await this.replies.prepareApproval(artistId, row.replyId, answer.draftReply, actorLabel, row.requestedByOperatorId);
        approvalId = (prepared.approval as { id: string }).id;
      } else {
        note = [note, `Suggested message — ${answer.draftReply.subject}\n\n${answer.draftReply.body}`].filter(Boolean).join("\n\n");
      }
    }

    const finished = answer.status !== "in_progress";
    await db.$transaction(async (tx) => {
      const applied = answer.result && !row.result ? await this.applyBookingOutcome(tx, artistId, row, answer.result) : null;
      await tx.grokBotEscalation.update({ where: { id: row.id }, data: { status: answer.status, ...(note ? { responseNote: note } : {}), ...(answer.result && !row.result ? { result: answer.result as unknown as Prisma.InputJsonValue } : {}), ...(approvalId ? { responseApprovalId: approvalId } : {}), ...(finished ? { respondedAt: new Date() } : {}) } });
      await tx.workflowNotification.create({ data: { artistId, recipientOperatorId: row.requestedByOperatorId, kind: "grokbot_answer_received", title: answer.status === "in_progress" ? "Grok Bot is working on your request" : answer.status === "declined" ? "Grok Bot couldn't take this one" : approvalId ? "Grok Bot drafted a reply for your approval" : "Grok Bot answered your request", body: (note ?? row.summary).slice(0, 500), metadata: { grokBotEscalationId: row.id, approvalId, href: row.deepLink } } });
      await this.audit.log({ artistId, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: `grokbot.escalation.${answer.status}`, actorLabel, actorOperatorId: null, metadata: { approvalId, hasNote: Boolean(note), ...(applied && answer.result ? outcomeAudit(answer.result, applied) : {}) } }, tx);
    });
    return { ok: true, duplicate: false, escalationId: row.id, status: answer.status, approvalId };
  }
}

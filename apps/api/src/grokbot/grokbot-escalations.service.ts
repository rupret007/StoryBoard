import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AuditSeverity } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { BookingRepliesService } from "../booking/booking-replies.service";
import { PrismaService } from "../prisma/prisma.service";
import { buildGrokBotPayload, grokBotDeepLink, type GrokBotKind } from "./grokbot-payload";
import { GROKBOT_CALLBACK_PATH, GROKBOT_HUB_SIGNATURE_HEADER, signGrokBotBody, signGrokBotHubBody } from "./grokbot-signature";

const DISPATCH_TIMEOUT_MS = 10_000;
const ESCALATION_SELECT = { id: true, kind: true, status: true, venueId: true, opportunityId: true, replyId: true, summary: true, deepLink: true, suggestedByApp: true, lastError: true, responseNote: true, responseApprovalId: true, respondedAt: true, createdAt: true } as const;

export type CreateEscalationInput = {
  kind: GrokBotKind;
  summary: string;
  venueId?: string | undefined;
  opportunityId?: string | undefined;
  replyId?: string | undefined;
  suggestedByApp?: boolean | undefined;
};

export type GrokBotAnswer = {
  escalationId: string;
  status: "in_progress" | "answered" | "declined";
  note?: string | undefined;
  draftReply?: { subject: string; body: string } | undefined;
};

@Injectable()
export class GrokBotEscalationsService {
  private readonly log = new Logger(GrokBotEscalationsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly replies: BookingRepliesService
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

    // Only a call needs a number, and only the venue's own listed phone (never a person's email).
    let venuePublicPhone: string | null = null;
    if (input.kind === "call" && venue) {
      const contact = await db.contact.findFirst({ where: { artistId, venueId: venue.id, phone: { not: null } }, orderBy: { createdAt: "asc" }, select: { phone: true } });
      venuePublicPhone = contact?.phone?.trim() || null;
      if (!venuePublicPhone) throw new BadRequestException("Add the venue's public phone number to a venue contact before asking for a call");
    }

    const webUrl = this.config.get<string>("WEB_URL") ?? "http://localhost:3000";
    const apiUrl = (this.config.get<string>("API_URL") ?? "http://localhost:4000").replace(/\/+$/, "");
    const deepLink = grokBotDeepLink(webUrl, { opportunityId, replyId, venueId: venue?.id ?? null });
    const configured = this.webhookConfigured();

    const row = await db.grokBotEscalation.create({
      data: { artistId, kind: input.kind, status: configured ? "failed" : "not_configured", venueId: venue?.id ?? null, opportunityId, replyId, summary, deepLink, requestedByOperatorId: operator.id, suggestedByApp: input.suggestedByApp === true, payload: {}, lastError: configured ? "dispatch pending" : null }
    });
    const payload = buildGrokBotPayload({
      escalationId: row.id, createdAt: row.createdAt, artist, kind: input.kind, venue, venuePublicPhone,
      opportunityId, replyId, summary, deepLink, requestedBy: { id: operator.id, name: operator.name ?? null },
      suggestedByApp: input.suggestedByApp === true, callbackUrl: `${apiUrl}${GROKBOT_CALLBACK_PATH}`
    });
    await db.grokBotEscalation.update({ where: { id: row.id }, data: { payload } });
    await this.audit.log({ artistId, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: "grokbot.escalation.requested", actorLabel: operator.email, actorOperatorId: operator.id, metadata: { kind: input.kind, venueId: venue?.id ?? null, opportunityId, replyId, suggestedByApp: input.suggestedByApp === true } });

    if (!configured) {
      await this.audit.log({ artistId, severity: AuditSeverity.warning, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: "grokbot.escalation.not_configured", actorLabel: operator.email, actorOperatorId: operator.id, metadata: { kind: input.kind } });
      return this.get(artistId, row.id);
    }

    const result = await this.dispatch(JSON.stringify(payload));
    await db.grokBotEscalation.update({ where: { id: row.id }, data: { status: result.ok ? "sent" : "failed", lastError: result.ok ? null : result.error } });
    await this.audit.log({ artistId, severity: result.ok ? AuditSeverity.info : AuditSeverity.warning, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: result.ok ? "grokbot.escalation.sent" : "grokbot.escalation.failed", actorLabel: operator.email, actorOperatorId: operator.id, metadata: result.ok ? { kind: input.kind, httpStatus: result.status } : { kind: input.kind, error: result.error } });
    return this.get(artistId, row.id);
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
      await tx.grokBotEscalation.update({ where: { id: row.id }, data: { status: answer.status, ...(note ? { responseNote: note } : {}), ...(approvalId ? { responseApprovalId: approvalId } : {}), ...(finished ? { respondedAt: new Date() } : {}) } });
      await tx.workflowNotification.create({ data: { artistId, recipientOperatorId: row.requestedByOperatorId, kind: "grokbot_answer_received", title: answer.status === "in_progress" ? "Grok Bot is working on your request" : answer.status === "declined" ? "Grok Bot couldn't take this one" : approvalId ? "Grok Bot drafted a reply for your approval" : "Grok Bot answered your request", body: (note ?? row.summary).slice(0, 500), metadata: { grokBotEscalationId: row.id, approvalId, href: row.deepLink } } });
      await this.audit.log({ artistId, aggregateType: "GrokBotEscalation", aggregateId: row.id, action: `grokbot.escalation.${answer.status}`, actorLabel, actorOperatorId: null, metadata: { approvalId, hasNote: Boolean(note) } }, tx);
    });
    return { ok: true, duplicate: false, escalationId: row.id, status: answer.status, approvalId };
  }
}

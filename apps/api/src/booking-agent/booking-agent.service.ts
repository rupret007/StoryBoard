import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  answerBookingAgentReply, bookingAgentSettingsSchema, bookingOptOutSchema, classifyBookingAgentReply, defaultBookingAgentSettings,
  evaluateOutboundDecision,
  type BookingAgentSettings, type BookingAgentSettingsPatch, type BookingOptOut
} from "@storyboard/shared";
import { ApprovalsService } from "../approvals/approvals.service";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import type { BookingAgentAction, BookingAgentReply, Prisma } from "../generated/prisma/client";
import type { GmailAdapter, GmailDraft, GmailThreadMessage } from "../integrations/adapters/adapter.types";
import { PrismaService } from "../prisma/prisma.service";
import { AgentSendGate } from "./agent-send-gate";
import { composeFirstPitch, pitchProspectInclude, qualifiedPitchProspect, selectFirstPitchTargets } from "./first-pitch";
import { requestFirstPitchApproval } from "./first-pitch-approval";
import { countReservedSends, firstPitchHistory, localDay } from "./first-pitch-history";

export const BOOKING_AGENT_MOCK_GMAIL = Symbol("BOOKING_AGENT_MOCK_GMAIL");
type TickOptions = { now?: Date; dryRun?: boolean | undefined };

@Injectable()
export class BookingAgentService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService,
    private readonly sendGate: AgentSendGate, private readonly approvals: ApprovalsService,
    @Inject(BOOKING_AGENT_MOCK_GMAIL) private readonly gmail: GmailAdapter & { mode: "mock" }) {}

  async settings(artistId: string, tx: Prisma.TransactionClient = this.prisma.client) {
    const row = await tx.bookingAgentSettings.findUnique({ where: { artistId } });
    return bookingAgentSettingsSchema.parse(row ?? defaultBookingAgentSettings);
  }

  async actions(artistId: string, page: number, limit: number) {
    const rows = await this.prisma.client.bookingAgentAction.findMany({
      where: { artistId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * limit, take: limit + 1
    });
    return { page, limit, hasMore: rows.length > limit, actions: rows.slice(0, limit) };
  }

  async tick(artistId: string, { now, dryRun = false }: TickOptions, actor?: RequestOperator) {
    const runId = randomUUID();
    const plan = await this.prisma.client.$transaction(async (tx) => {
      await this.lockArtist(tx, artistId);
      const settings = await this.settings(artistId, tx);
      const skip = async (reason: string) => {
        await this.log(tx, artistId, actor, runId, "tick_skipped", { reason, dryRun });
        return { skipped: reason };
      };
      if (settings.killSwitchEngaged || !settings.enabled) return skip(settings.killSwitchEngaged ? "kill_switch" : "disabled");
      const artist = await tx.artist.findUniqueOrThrow({ where: { id: artistId }, select: { name: true, bookingProfile: true } });
      const profile = artist.bookingProfile;
      if (!profile) return skip("missing_booking_profile");

      const at = now ?? new Date();
      const [prospects, history, optOuts, sentToday, template] = await Promise.all([
        tx.bookingProspect.findMany({
          where: qualifiedPitchProspect(artistId), include: pitchProspectInclude,
          orderBy: [{ createdAt: "asc" }, { id: "asc" }]
        }),
        firstPitchHistory(tx, artistId),
        this.optOuts(artistId, tx),
        countReservedSends(tx, artistId, at, settings.timeZone),
        tx.documentTemplate.findFirst({ where: { artistId, kind: "pitch_first" }, orderBy: { version: "desc" } })
      ]);
      const candidates = selectFirstPitchTargets(prospects, profile, history, optOuts, settings.dailySendCap - sentToday);
      const actions = candidates.map(({ prospect, target }) => {
        const kind = "first_pitch" as const;
        let message = { subject: "", body: "" };
        try {
          message = composeFirstPitch(artist.name, profile, prospect, template?.bodyTemplate);
        } catch {
          // Record the invalid template decision and skip delivery.
        }
        const decision = message.subject && message.body ? evaluateOutboundDecision({
          kind, target, settings, optOuts, pitchHistory: history, text: `${message.subject}\n${message.body}`, now: at, sentToday
        }) : { action: "block" as const, reasons: ["invalid_pitch_template"] };
        const blocked = decision.action === "block";
        return {
          artistId, kind, prospectId: prospect.id, venueKey: target.venueId, targetEmail: target.email,
          idempotencyKey: `${kind}:${target.venueId}:0${blocked ? `:${runId}` : ""}`,
          ...message, decision: decision.action, reasons: decision.reasons,
          status: blocked ? "blocked" as const : "planned" as const, createdAt: at, updatedAt: at
        };
      });
      const claims = dryRun || !actions.length ? [] : await tx.bookingAgentAction.createManyAndReturn({ data: actions, skipDuplicates: true });
      await this.log(tx, artistId, actor, runId, "tick_planned", {
        dryRun, considered: actions.length, claimed: claims.length,
        decisions: actions.map(({ decision }) => decision)
      });
      return { claims, actions };
    });
    if ("skipped" in plan) return { skipped: plan.skipped };
    if (dryRun) return { actions: plan.actions };
    const actions = [];
    for (const claim of plan.claims) {
      actions.push(claim.status === "planned" ? await this.dispatch(claim, now, actor) : claim);
    }
    return { actions };
  }

  private dispatch(action: BookingAgentAction, now?: Date, actor?: RequestOperator) {
    // The committed claim prevents repeat effects if this transaction loses the receipt.
    return this.prisma.client.$transaction(async (tx) => {
      const { artistId, id, targetEmail, subject, body } = action;
      await this.lockArtist(tx, artistId);
      const current = await tx.bookingAgentAction.findUniqueOrThrow({ where: { id, artistId } });
      if (current.status !== "planned") return current;
      const settings = await this.settings(artistId, tx);
      const startedAt = now ?? new Date();
      let at = startedAt;
      const save = (data: Prisma.BookingAgentActionUpdateInput) => tx.bookingAgentAction.update({
        where: { artistId, id, status: "planned" }, data: { ...data, updatedAt: at }
      });
      const block = (reasons: string[]) => save({
        status: "blocked", decision: "block", reasons, idempotencyKey: `${action.idempotencyKey}:${id}`
      });
      if (settings.killSwitchEngaged || !settings.enabled) return block([settings.killSwitchEngaged ? "kill_switch" : "disabled"]);
      const prospect = await tx.bookingProspect.findFirst({
        where: { ...qualifiedPitchProspect(artistId), id: action.prospectId ?? "" },
        select: { id: true, venueId: true, contact: { select: { id: true, email: true } } }
      });
      const contact = prospect?.contact;
      if (!prospect || (prospect.venueId ?? prospect.id) !== action.venueKey ||
        contact?.email?.trim().toLowerCase() !== targetEmail) return block(["target_changed"]);
      const optOuts = await this.optOuts(artistId, tx);
      const sentToday = await countReservedSends(tx, artistId, startedAt, settings.timeZone, id);
      at = now ?? new Date();
      const day = localDay(at, settings.timeZone);
      const input = {
        kind: "first_pitch" as const, target: { venueId: action.venueKey, email: targetEmail },
        text: `${subject}\n${body}`, settings, pitchHistory: [], optOuts, now: at, sentToday
      };
      const decision = evaluateOutboundDecision(input);
      if (decision.action === "block") return block(decision.reasons);
      if (day !== localDay(startedAt, settings.timeZone) || day !== localDay(action.createdAt, settings.timeZone) ||
        decision.action !== action.decision) return block(["tick_context_changed", ...decision.reasons]);
      const message = { to: targetEmail, subject, body };
      if (decision.action === "request_approval") {
        const recipientId = await requestFirstPitchApproval(tx, this.approvals, action, prospect.id, contact.id, message, day, actor);
        return save({ status: "approval_requested", recipientId });
      }
      // A2 supplies only a mock registry, even if a connected artist has live credentials.
      const gmail = this.sendGate.gmail({ gmail: this.gmail }, input, this.gmail);
      if (gmail.mode !== "mock") throw new Error("Booking agent tick requires mock Gmail");
      if (decision.action === "draft") {
        const draft = await gmail.draftMessage(message);
        return save({ status: "drafted", providerMessageId: draft.messageId ?? null, providerThreadId: draft.threadId ?? null });
      }
      const sent = await gmail.sendMessage(message);
      return save({ status: "sent", providerMessageId: sent.messageId, providerThreadId: sent.threadId ?? null });
    });
  }

  async replies(artistId: string, page: number, limit: number) {
    const rows = await this.prisma.client.bookingAgentReply.findMany({
      where: { artistId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * limit, take: limit + 1
    });
    return { page, limit, hasMore: rows.length > limit, replies: rows.slice(0, limit) };
  }

  async ingestReplies(artistId: string, { now }: Pick<TickOptions, "now">, actor?: RequestOperator) {
    if (this.gmail.mode !== "mock") throw new Error("Booking agent ingestion requires mock Gmail");
    const { timeZone } = await this.settings(artistId);
    const actions = await this.prisma.client.bookingAgentAction.findMany({
      where: {
        artistId, kind: { in: ["first_pitch", "follow_up"] }, status: { in: ["sent", "drafted"] },
        providerThreadId: { not: null }
      },
      orderBy: [{ kind: "asc" }, { createdAt: "asc" }, { id: "asc" }]
    });
    const threads = new Set<string>();
    const candidates = [];
    let failedThreads = 0;
    for (const action of actions) {
      const threadId = action.providerThreadId;
      if (!threadId || threads.has(threadId)) continue;
      threads.add(threadId);
      let messages: GmailThreadMessage[];
      try {
        messages = await this.gmail.getTrackedThread(threadId);
      } catch {
        failedThreads++;
        continue;
      }
      for (const message of messages) {
        if (message.threadId !== threadId || message.isFromUser || !message.messageId ||
          message.messageId === action.providerMessageId ||
          !bookingOptOutSchema.safeParse({ kind: "email", value: message.fromEmail }).success) continue;
        const subject = message.subject?.trim() ?? "";
        const inheritedSubject = subject.replace(/^(?:(?:re|fw|fwd)\s*:\s*)+/i, "");
        const authoredSubject = inheritedSubject.toLowerCase() === action.subject.trim().toLowerCase() ? "" : subject;
        const receivedAt = new Date(message.receivedAt);
        const classification = classifyBookingAgentReply(authoredSubject, message.bodyText ?? "",
          Number.isFinite(receivedAt.getTime()) ? localDay(receivedAt, timeZone) : undefined);
        candidates.push({ action, message, subject, authoredSubject, classification });
      }
    }

    // Honor opt-outs across the batch before planning any replies.
    candidates.sort((a, b) => Number(b.classification.kind === "opt_out") - Number(a.classification.kind === "opt_out"));
    const replies = [];
    for (const candidate of candidates) {
      const result = await this.prisma.client.$transaction(async (tx) => {
        await this.lockArtist(tx, artistId);
        return this.recordReply(tx, candidate, now ?? new Date(), actor);
      });
      if (!result) continue;
      const { reply, claim } = result;
      replies.push(claim ? await this.dispatchReply(reply, claim, candidate.message, now, actor) : reply);
    }
    return { checkedThreads: threads.size, failedThreads, created: replies.length, replies };
  }

  private async recordReply(tx: Prisma.TransactionClient, candidate: {
    action: BookingAgentAction; message: GmailThreadMessage; subject: string; authoredSubject: string;
    classification: ReturnType<typeof classifyBookingAgentReply>;
  }, now: Date, actor?: RequestOperator) {
    const { action, message, subject, authoredSubject, classification } = candidate;
    const { artistId } = action;
    const { kind, confidence, extractedDates, mentionsMoneyOrContract } = classification;
    const fromEmail = message.fromEmail.trim().toLowerCase();
    const [reply] = await tx.bookingAgentReply.createManyAndReturn({
      skipDuplicates: true,
      data: {
        artistId, actionId: action.id, providerMessageId: message.messageId, threadId: message.threadId,
        fromEmail, subject: subject.slice(0, 500), snippet: (message.bodyText ?? message.snippet ?? "").slice(0, 1000),
        classification: kind, confidence, extractedDates, createdAt: now
      }
    });
    if (!reply) return null;

    let status: BookingAgentReply["status"] = "ignored";
    let escalationReason: string | null = null;
    let claim: BookingAgentAction | undefined;
    const settings = await this.settings(artistId, tx);
    const venue = [{ venueKey: action.venueKey }, { targetEmail: fromEmail }];
    if (kind === "opt_out") {
      const entry = { artistId, kind: "email" as const, value: fromEmail };
      const suppression = await tx.bookingOptOut.upsert({
        where: { artistId_kind_value: entry },
        create: { ...entry, source: "reply" }, update: { source: "reply" }
      });
      await this.log(tx, artistId, actor, suppression.id, "opt_out_added", { source: "reply", value: fromEmail, replyId: reply.id });
      await tx.bookingAgentAction.updateMany({
        where: { artistId, status: "planned", OR: venue },
        data: { status: "blocked", decision: "block", reasons: ["opt_out"] }
      });
      status = "opted_out";
    } else if (settings.enabled && !settings.killSwitchEngaged) {
      if (kind === "no" && !mentionsMoneyOrContract) {
        if (action.recipientId) await tx.bookingCampaignRecipient.updateMany({
          where: {
            id: action.recipientId, campaign: { artistId }, prospect: { artistId },
            status: { in: ["drafted", "sent", "replied"] }
          }, data: { status: "declined" }
        });
        else if (action.prospectId) await tx.bookingProspect.updateMany({
          where: { artistId, id: action.prospectId, status: "qualified" }, data: { status: "disqualified" }
        });
      }
      if (mentionsMoneyOrContract) escalationReason = "money_or_contract";
      else if (kind === "needs_info") {
        const artist = await tx.artist.findUniqueOrThrow({ where: { id: artistId }, select: { bookingProfile: true } });
        const body = answerBookingAgentReply(authoredSubject, message.bodyText ?? "", artist.bookingProfile);
        if (fromEmail !== action.targetEmail) escalationReason = "sender_changed";
        else if (!body) escalationReason = "unanswerable_questions";
        else {
          const answerSubject = `Re: ${action.subject}`;
          const decision = evaluateOutboundDecision(await this.replyInput(tx, action, answerSubject, body, settings, now));
          if (decision.reasons.includes("human_escalation_required")) escalationReason = "money_or_contract";
          else if (decision.action !== "block") {
            claim = await tx.bookingAgentAction.create({ data: {
              artistId, kind: "reply", targetEmail: fromEmail, venueKey: action.venueKey, prospectId: action.prospectId,
              subject: answerSubject, body, decision: decision.action, reasons: decision.reasons, status: "planned",
              idempotencyKey: `reply:${message.messageId}`, createdAt: now, updatedAt: now
            } });
            status = "new";
          }
        }
      } else if (kind !== "out_of_office") escalationReason = kind;
      if (escalationReason) {
        status = "escalated";
        // TODO: Link agent replies to the booking inbox and opportunity workflow when their evidence models converge.
        await tx.task.create({ data: {
          artistId, title: `Review booking reply from ${fromEmail} (${escalationReason.replaceAll("_", " ")})`,
          sourceKey: `booking_agent_reply:${reply.id}`, dueAt: now
        } });
      }
    }

    const handled = await tx.bookingAgentReply.update({
      where: { artistId, id: reply.id }, data: { status, escalated: Boolean(escalationReason), escalationReason }
    });
    await this.log(tx, artistId, actor, reply.id, "reply_ingested", { classification: kind, status, escalationReason });
    return { reply: handled, claim };
  }

  private async replyInput(tx: Prisma.TransactionClient, action: BookingAgentAction, subject: string, body: string,
    settings: BookingAgentSettings, now: Date, excludeId?: string) {
    const { artistId, targetEmail, venueKey } = action;
    const [optOuts, sentToday] = await Promise.all([
      this.optOuts(artistId, tx), countReservedSends(tx, artistId, now, settings.timeZone, excludeId)
    ]);
    return {
      kind: "reply" as const, target: { email: targetEmail, venueId: venueKey },
      settings, optOuts, text: `${subject}\n${body}`, now, sentToday
    };
  }

  private dispatchReply(reply: BookingAgentReply, claim: BookingAgentAction, inbound: GmailThreadMessage,
    now?: Date, actor?: RequestOperator) {
    // Commit the unique claim before touching the mock mailbox. An uncertain receipt is never retried.
    return this.prisma.client.$transaction(async (tx) => {
      const { artistId, id, subject, body } = claim;
      await this.lockArtist(tx, artistId);
      const current = await tx.bookingAgentAction.findUniqueOrThrow({ where: { artistId, id } });
      const settings = await this.settings(artistId, tx);
      const startedAt = now ?? new Date();
      const input = await this.replyInput(tx, claim, subject, body, settings, startedAt, id);
      const at = now ?? new Date();
      input.now = at;
      const decision = evaluateOutboundDecision(input);
      const day = localDay(at, settings.timeZone);
      const save = async (status: BookingAgentReply["status"], data: Prisma.BookingAgentActionUpdateInput) => {
        if (current.status === "planned") await tx.bookingAgentAction.update({
          where: { artistId, id, status: "planned" }, data: { ...data, updatedAt: at }
        });
        await this.log(tx, artistId, actor, reply.id, "reply_dispatch", { actionId: id, status, reasons: data.reasons ?? decision.reasons });
        return tx.bookingAgentReply.update({ where: { artistId, id: reply.id }, data: { status } });
      };
      if (current.status !== "planned" || decision.action === "block" || decision.action !== claim.decision ||
        day !== localDay(startedAt, settings.timeZone) || day !== localDay(claim.createdAt, settings.timeZone)) {
        return save("ignored", { status: "blocked", decision: "block", reasons: ["reply_context_changed", ...decision.reasons] });
      }
      const message: GmailDraft = { to: claim.targetEmail, subject, body, threadId: reply.threadId, inReplyTo: inbound.rfcMessageId };
      if (decision.action === "request_approval") {
        // Review-only action type keeps the generic Approvals executor from using connected Gmail.
        const [approval] = await this.approvals.createMany(artistId, [{
          title: `Review mock booking reply to ${message.to}`, actionType: "booking_agent_reply_review",
          payload: { message: { ...message, inReplyTo: message.inReplyTo ?? null }, replyId: reply.id },
          sourceKey: claim.idempotencyKey, proposedBy: actor?.email ?? "Booking agent", actorOperatorId: actor?.id ?? null
        }], { tx });
        if (!approval) throw new Error("Booking agent reply approval could not be prepared");
        return save("approval_requested", { status: "approval_requested" });
      }
      const gmail = this.sendGate.gmail({ gmail: this.gmail }, input, this.gmail);
      if (gmail.mode !== "mock") throw new Error("Booking agent reply requires mock Gmail");
      if (decision.action === "draft") {
        const draft = await gmail.draftMessage(message);
        return save("answer_drafted", { status: "drafted", providerMessageId: draft.messageId ?? null, providerThreadId: draft.threadId ?? null });
      }
      const sent = await gmail.sendMessage(message);
      return save("auto_answered", { status: "sent", providerMessageId: sent.messageId, providerThreadId: sent.threadId ?? null });
    });
  }

  changeSettings(artistId: string, actor: RequestOperator, patch: BookingAgentSettingsPatch) {
    return this.prisma.client.$transaction(async (tx) => {
      const row = await this.lockSettings(tx, artistId);
      const before = bookingAgentSettingsSchema.parse(row);
      const next = bookingAgentSettingsSchema.safeParse({ ...before, ...patch });
      if (!next.success) throw new BadRequestException(next.error.issues.map(({ message }) => message));
      const after = next.data;
      if (JSON.stringify(before) === JSON.stringify(after)) return after;
      await tx.bookingAgentSettings.update({
        where: { artistId }, data: { ...after, updatedByOperatorId: actor.id }
      });
      await this.log(tx, artistId, actor, row.id, "settings_changed", { before, after });
      return after;
    });
  }

  setKillSwitch(artistId: string, actor: RequestOperator, engaged: boolean) {
    return this.prisma.client.$transaction(async (tx) => {
      const row = await this.lockSettings(tx, artistId);
      const before = row.killSwitchEngaged;
      if (before !== engaged) {
        await tx.bookingAgentSettings.update({
          where: { artistId }, data: { killSwitchEngaged: engaged, updatedByOperatorId: actor.id }
        });
        await this.log(tx, artistId, actor, row.id, "kill_switch_changed", { before, after: engaged });
      }
      return { engaged };
    });
  }

  private async lockSettings(tx: Prisma.TransactionClient, artistId: string) {
    await this.lockArtist(tx, artistId);
    await tx.bookingAgentSettings.createMany({ data: { artistId }, skipDuplicates: true });
    return tx.bookingAgentSettings.findUniqueOrThrow({ where: { artistId } });
  }

  private async lockArtist(tx: Prisma.TransactionClient, artistId: string) {
    // Serialize reservations, dispatch, settings and suppression before reading current state.
    await tx.$queryRaw`SELECT "id" FROM "Artist" WHERE "id" = ${artistId} FOR NO KEY UPDATE`;
  }

  optOuts(artistId: string, tx: Prisma.TransactionClient = this.prisma.client) {
    return tx.bookingOptOut.findMany({ where: { artistId }, orderBy: { createdAt: "asc" } });
  }

  addOptOut(artistId: string, actor: RequestOperator, entry: BookingOptOut & { reason?: string | undefined }) {
    return this.prisma.client.$transaction(async (tx) => {
      await this.lockArtist(tx, artistId);
      const [row] = await tx.bookingOptOut.createManyAndReturn({
        data: { ...entry, reason: entry.reason ?? null, artistId, source: "manual" }, skipDuplicates: true
      });
      if (!row) throw new ConflictException("This address or domain is already suppressed.");
      await this.log(tx, artistId, actor, row.id, "opt_out_added", { kind: row.kind, value: row.value });
      return row;
    });
  }

  removeOptOut(artistId: string, actor: RequestOperator, id: string) {
    return this.prisma.client.$transaction(async (tx) => {
      await this.lockArtist(tx, artistId);
      const where = { artistId, id, source: "manual" as const };
      const row = await tx.bookingOptOut.findFirst({ where });
      if (!row || (await tx.bookingOptOut.deleteMany({ where })).count !== 1) throw new NotFoundException();
      await this.log(tx, artistId, actor, row.id, "opt_out_removed", { kind: row.kind, value: row.value });
      return { removed: true };
    });
  }

  private log(tx: Prisma.TransactionClient, artistId: string, actor: RequestOperator | undefined,
    aggregateId: string, action: string, metadata: Record<string, unknown>) {
    return this.audit.log({
      artistId, aggregateType: "booking_agent", aggregateId, action,
      actorOperatorId: actor?.id ?? null, actorLabel: actor?.email ?? "Booking agent", metadata
    }, tx);
  }
}

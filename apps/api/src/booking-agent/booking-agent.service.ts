import { cancelStoppedDrafts } from "../booking/scheduled-follow-ups";
import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import {
  answerBookingAgentReply, authoredBody, bookingAgentSettingsSchema, bookingOptOutSchema, classifyBookingAgentReply,
  classifySendFailure, defaultBookingAgentSettings, detectAutomated, evaluateBookingAgentDates, evaluateOutboundDecision,
  automationChannelLevel, isBookingOptedOut, MAX_SEND_ATTEMPTS, requiresHumanEscalation,
  type BookingAgentSettings, type BookingAgentSettingsPatch, type BookingOptOut, type OutboundDecision, type OutboundDecisionInput
} from "@storyboard/shared";
import { ApprovalsService } from "../approvals/approvals.service";
import { AuditService } from "../audit/audit.service";
import { maskEmail } from "../audit/mask-email";
import { AutomationService, type AutomationChannelDecision } from "../automation/automation.service";
import { currentRequestIsDevBypass } from "../auth/dev-login-guard";
import type { RequestOperator } from "../auth/request-operator";
import { profileOpenDates } from "../booking/open-dates";
import { pitchFacts } from "../booking/pitch-facts";
import type { BookingAgentAction, BookingAgentReply, Prisma } from "../generated/prisma/client";
import type { GmailAdapter, GmailDraft, GmailThreadMessage } from "../integrations/adapters/adapter.types";
import { mockAdapters } from "../integrations/adapters/mock/mock-adapters";
import { AnalyticsService } from "../observability/analytics.service";
import { PrismaService } from "../prisma/prisma.service";
import { AgentSendGate } from "./agent-send-gate";
import { consoleActions, consoleAudit, consoleHolds, consoleReplies, consoleStatus } from "./booking-agent-console";
import { composeFirstPitch, composePitch, pitchProspectInclude, qualifiedPitchProspect, selectFirstPitchTargets } from "./first-pitch";
import { requestFirstPitchApproval } from "./first-pitch-approval";
import { countReservedSends, firstPitchHistory, localDay } from "./first-pitch-history";
import { dueFollowUp, followUpHistory } from "./follow-ups";
import { bookingContext, occupiedDates, pendingTerms, prepareDateReply, replyDates } from "./negotiation";
import { withComplianceHooks } from "./outbound-compliance";
import { SendingHealthService } from "./sending-health.service";
import { matchReplyToAction } from "./reply-match";
import { collectDiscovery, saveDiscovery } from "./venue-discovery";
import { VENUE_DISCOVERY_SOURCES, type VenueDiscoverySource } from "./venue-discovery-sources";

export const BOOKING_AGENT_MOCK_GMAIL = Symbol("BOOKING_AGENT_MOCK_GMAIL");
type TickOptions = { now?: Date | undefined; dryRun?: boolean | undefined };
type ReplyClassification = ReturnType<typeof classifyBookingAgentReply>;
type ReadOpenDates = (tx: Prisma.TransactionClient, weekdays: number[] | undefined, now: Date) => Promise<string[]>;
type ReplyDecisionInput = Extract<OutboundDecisionInput, { kind: "reply" }>;
type ReplyDecision = OutboundDecision & { input: ReplyDecisionInput; automation?: AutomationChannelDecision };

export async function lockBookingAgentArtist(tx: Prisma.TransactionClient, artistId: string) {
  // Serialize reservations, dispatch, settings and suppression before reading current state.
  await tx.$queryRaw`SELECT "id" FROM "Artist" WHERE "id" = ${artistId} FOR NO KEY UPDATE`;
}

// Call after the band lock. A role change or deletion must wait until the
// calendar and opportunity have committed together, including on worker runs.
async function lockBookingMember(tx: Prisma.TransactionClient, artistId: string, operatorId: string) {
  const [member] = await tx.$queryRaw<{ role: string; createdAt: Date }[]>`
    SELECT role, "createdAt" FROM "ArtistMembership"
    WHERE "artistId" = ${artistId} AND "operatorId" = ${operatorId} FOR SHARE`;
  return member;
}

async function requireBookingPermission(tx: Prisma.TransactionClient, artistId: string, actor: RequestOperator, stopping = false) {
  const member = await lockBookingMember(tx, artistId, actor.id);
  if (member?.role !== "owner" && !(stopping && member?.role === "member")) {
    throw new ForbiddenException("Booking agent permissions changed. Refresh and check your band access.");
  }
}

// The agent has its own on/off switch. A member can stop it, but only
// an owner can enable, edit or resume it. Do not rely on a channel rule.
async function hasBookingAuthority(tx: Prisma.TransactionClient, artistId: string, actor?: RequestOperator) {
  const rule = await tx.bookingAgentSettings.findUnique({
    where: { artistId }, select: { updatedByOperatorId: true, updatedAt: true, enabled: true, killSwitchEngaged: true }
  });
  if (!rule?.enabled || rule.killSwitchEngaged || !rule.updatedByOperatorId) return false;
  const owner = await lockBookingMember(tx, artistId, rule.updatedByOperatorId);
  if (owner?.role !== "owner" || owner.createdAt > rule.updatedAt) return false;
  return !actor || actor.id === rule.updatedByOperatorId || (await lockBookingMember(tx, artistId, actor.id))?.role === "owner";
}

@Injectable()
export class BookingAgentService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService,
    private readonly sendGate: AgentSendGate, private readonly approvals: ApprovalsService,
    @Inject(BOOKING_AGENT_MOCK_GMAIL) private readonly gmail: GmailAdapter & { mode: "mock" },
    @Optional() @Inject(VENUE_DISCOVERY_SOURCES) private readonly discoverySources: VenueDiscoverySource[] = [],
    private readonly sendingHealth?: SendingHealthService,
    @Optional() private readonly automation?: AutomationService,
    @Optional() private readonly analytics?: AnalyticsService) {}

  /**
   * Booking email replies follow the band's Controlled Automation dial.
   * Auto within rules lets a routine reply send inside the agent's own limits and the
   * band's daily cap. Approve first and Draft only are never looser than the agent's
   * own level. Money, contracts, opt-outs, and Pause all always hold for a person.
   * Without the automation service (isolated unit wiring) the agent's own level applies.
   */
  private async replyDecision(tx: Prisma.TransactionClient, artistId: string, input: ReplyDecisionInput,
    text: string, inboundText: string, dates: unknown): Promise<ReplyDecision> {
    if (!this.automation) return { ...evaluateOutboundDecision(input), input };
    const band = await this.automation.decide(artistId, "booking_email_replies", {
      isFinancialOrContractual: typeof input.text === "string" && requiresHumanEscalation(input.text)
    }, input.now, [{ text, metadata: {
      inboundText, hasVenue: Boolean(input.target.venueId), hasDate: Array.isArray(dates) && dates.length > 0
    } }], tx);
    const level = automationChannelLevel(band.settings, "booking_email_replies");
    const autonomyLevel: BookingAgentSettings["autonomyLevel"] = level === "AUTO_WITHIN_RULES" ? "auto_within_limits"
      : level === "DRAFT_ONLY" || input.settings.autonomyLevel === "draft_only" ? "draft_only" : "approve_each";
    const effective = { ...input, settings: { ...input.settings, autonomyLevel } };
    const decision = evaluateOutboundDecision(effective);
    if (decision.action !== "send") return { ...decision, input: effective, automation: band };
    if (band.decision === "auto_execute") {
      return { action: "send", reasons: [...decision.reasons, "auto_within_rules"], input: effective, automation: band };
    }
    return { action: band.decision === "draft_only" ? "draft" : "request_approval",
      reasons: [`automation_${band.reason}`], input: effective, automation: band };
  }

  private withCompliance<T extends { subject: string; body: string }>(message: T) {
    return withComplianceHooks(message, this.sendingHealth?.complianceConfig());
  }

  async settings(artistId: string, tx: Prisma.TransactionClient = this.prisma.client) {
    const row = await tx.bookingAgentSettings.findUnique({ where: { artistId } });
    return bookingAgentSettingsSchema.parse(row ?? defaultBookingAgentSettings);
  }

  actions(artistId: string, page: number, limit: number, owner: boolean, filters: Parameters<typeof consoleActions>[5]) {
    return consoleActions(this.prisma.client, artistId, page, limit, owner, filters);
  }

  async status(artistId: string, now = new Date()) {
    return consoleStatus(this.prisma.client, artistId, await this.settings(artistId), now);
  }

  auditEvents(artistId: string, page: number, limit: number, owner: boolean, runs: boolean) {
    return consoleAudit(this.prisma.client, artistId, page, limit, owner, runs);
  }

  async discover(artistId: string, { now = new Date() }: Pick<TickOptions, "now">, actor?: RequestOperator) {
    const settings = await this.settings(artistId);
    if (!settings.enabled || settings.killSwitchEngaged) return { skipped: "inactive" };
    const discovery = await collectDiscovery(this.prisma.client, artistId, this.discoverySources, localDay(now, settings.timeZone), settings.timeZone);
    return this.prisma.client.$transaction(async (tx) => {
      await lockBookingAgentArtist(tx, artistId);
      const current = await this.settings(artistId, tx);
      if (!current.enabled || current.killSwitchEngaged) return { skipped: "inactive" };
      const counts = await saveDiscovery(tx, artistId, discovery, localDay(now, current.timeZone), current.blackoutDates);
      await this.log(tx, artistId, actor, randomUUID(), "discovery_completed", counts);
      return counts;
    });
  }

  run(artistId: string, { now }: Pick<TickOptions, "now">, actor?: RequestOperator) {
    return this.prisma.client.$transaction(async (tx) => {
      // Keep the loop exclusive across workers while each step commits under the
      // existing artist row lock. Settings and opt-outs can still change mid-run.
      const runKey = `booking_agent_run:${artistId}`;
      const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${runKey}, 0)) AS acquired`;
      if (!lock?.acquired) return { skipped: "already_running" };
      const settings = await this.settings(artistId, tx);
      if (settings.killSwitchEngaged || !settings.enabled) return { skipped: settings.killSwitchEngaged ? "kill_switch" : "disabled" };
      const counts = { ingested: 0, checkedThreads: 0, failedThreads: 0, failedReplies: 0, negotiated: 0, followUps: 0, pitches: 0 };
      const failedSteps: string[] = [];
      const step = async (name: string, work: () => Promise<void>) => {
        try { await work(); } catch { failedSteps.push(name); }
      };
      await step("ingest", async () => {
        const { created, checkedThreads, failedThreads, failedReplies } =
          await this.ingestReplies(artistId, { now, negotiate: false }, actor);
        Object.assign(counts, { ingested: created, checkedThreads, failedThreads, failedReplies });
      });
      const inboxComplete = !failedSteps.length && !counts.failedThreads && !counts.failedReplies;
      if (inboxComplete) {
        await step("negotiate", async () => { counts.negotiated = (await this.negotiate(artistId, { now }, actor)).replies.length; });
        let dates: string[] | undefined;
        const readDates: ReadOpenDates = async (db, weekdays, at) =>
          dates ??= (await profileOpenDates(db, artistId, weekdays, at)).dates;
        await step("follow_ups", async () => { counts.followUps = (await this.followUps(artistId, { now }, actor, readDates)).actions.length; });
        await step("tick", async () => { counts.pitches = (await this.tick(artistId, { now }, actor, readDates)).actions?.length ?? 0; });
      }
      const result = { counts, failedSteps, inboxComplete };
      await this.log(tx, artistId, actor, randomUUID(), "run_completed", result);
      return result;
    }, { timeout: 5 * 60_000 });
  }

  async tick(artistId: string, { now, dryRun = false }: TickOptions, actor?: RequestOperator, readDates?: ReadOpenDates) {
    const runId = randomUUID();
    const plan = await this.prisma.client.$transaction(async (tx) => {
      await lockBookingAgentArtist(tx, artistId);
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
      const dates = candidates.length ? await (readDates
        ? readDates(tx, profile.preferredShowDays, at)
        : profileOpenDates(tx, artistId, profile.preferredShowDays, at).then(({ dates }) => dates)) : [];
      const facts = pitchFacts(profile, dates);
      const actions = candidates.map(({ prospect, target }) => {
        const kind = "first_pitch" as const;
        let message = { subject: "", body: "" };
        try {
          message = composeFirstPitch(artist.name, profile, prospect, template?.bodyTemplate, facts);
        } catch {
          // Record the invalid template decision and skip delivery.
        }
        const decision = message.subject && message.body ? evaluateOutboundDecision({
          kind, target, settings, optOuts, pitchHistory: history, text: `${message.subject}\n${this.withCompliance(message).body}`, now: at, sentToday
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

  async followUps(artistId: string, { now }: Pick<TickOptions, "now">, actor?: RequestOperator, readDates?: ReadOpenDates) {
    const claims = await this.prisma.client.$transaction(async (tx) => {
      await lockBookingAgentArtist(tx, artistId);
      const settings = await this.settings(artistId, tx);
      if (!settings.enabled || settings.killSwitchEngaged || !settings.maxFollowUps) return [];
      const at = now ?? new Date();
      const [artist, history, optOuts, reserved, template] = await Promise.all([
        tx.artist.findUniqueOrThrow({ where: { id: artistId }, select: { name: true, bookingProfile: true } }),
        followUpHistory(tx, artistId), this.optOuts(artistId, tx),
        countReservedSends(tx, artistId, at, settings.timeZone),
        tx.documentTemplate.findFirst({ where: { artistId, kind: "pitch_followup" }, orderBy: { version: "desc" } })
      ]);
      const byVenue = new Map<string, BookingAgentAction[]>();
      for (const action of history) {
        const group = byVenue.get(action.venueKey);
        if (group) group.push(action);
        else byVenue.set(action.venueKey, [action]);
      }
      let sentToday = reserved;
      const data: Prisma.BookingAgentActionCreateManyInput[] = [];
      let facts: ReturnType<typeof pitchFacts> | undefined;
      for (const [venueKey, actions] of byVenue) {
        const first = actions.find((action) => action.kind === "first_pitch" &&
          (action.status === "drafted" || action.status === "sent"));
        if (!first || isBookingOptedOut(first.targetEmail, optOuts)) continue;
        const due = await dueFollowUp(tx, first, actions, settings, at);
        if (!due) continue;
        const weekdays = artist.bookingProfile?.preferredShowDays;
        facts ??= pitchFacts(artist.bookingProfile, readDates ? await readDates(tx, weekdays, at)
          : (await profileOpenDates(tx, artistId, weekdays, at)).dates);
        const message = composePitch(artist.name, artist.bookingProfile, due.prospect, template?.bodyTemplate, "pitch_followup", facts);
        const kind = "follow_up";
        const decision = evaluateOutboundDecision({
          kind, target: { venueId: venueKey, email: first.targetEmail }, settings, optOuts,
          text: `${message.subject}\n${this.withCompliance(message).body}`, now: at, sentToday,
          followUpsSent: due.followUpsSent, lastSentAt: due.lastSentAt
        });
        if (decision.action === "send") sentToday++;
        data.push({ artistId, kind, venueKey, targetEmail: first.targetEmail, prospectId: due.prospect.id,
          idempotencyKey: due.idempotencyKey, ...message, decision: decision.action, reasons: decision.reasons,
          status: decision.action === "block" ? "blocked" : "planned", createdAt: at, updatedAt: at });
      }
      return data.length ? tx.bookingAgentAction.createManyAndReturn({ data, skipDuplicates: true }) : [];
    });
    const actions = [];
    for (const claim of claims) actions.push(claim.status === "planned" ? await this.dispatch(claim, now, actor) : claim);
    return { actions };
  }

  private async dispatch(action: BookingAgentAction, now?: Date, actor?: RequestOperator) {
    // The committed claim prevents repeat effects if this transaction loses the receipt.
    const result = await this.prisma.client.$transaction(async (tx) => {
      const { artistId, id, targetEmail, subject, body } = action;
      await lockBookingAgentArtist(tx, artistId);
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
      const followUp = action.kind === "follow_up";
      const history = followUp ? await followUpHistory(tx, artistId, action.venueKey) : [];
      const first = history.find((entry) => entry.kind === "first_pitch" && entry.targetEmail === targetEmail &&
        (entry.status === "sent" || entry.status === "drafted"));
      const due = first && await dueFollowUp(tx, first, history, settings, startedAt, id);
      if (followUp && (!due || due.idempotencyKey !== action.idempotencyKey)) return block(["follow_up_context_changed"]);
      const prospect = due?.prospect ?? await tx.bookingProspect.findFirst({
        where: { ...qualifiedPitchProspect(artistId), id: action.prospectId ?? "" },
        select: { id: true, venueId: true, opportunityId: true, contact: { select: { id: true, email: true } } }
      });
      const contact = prospect?.contact;
      if (!prospect || (!followUp && (prospect.venueId ?? prospect.id) !== action.venueKey) ||
        contact?.email?.trim().toLowerCase() !== targetEmail) return block(["target_changed"]);
      const optOuts = await this.optOuts(artistId, tx);
      const sentToday = await countReservedSends(tx, artistId, startedAt, settings.timeZone, id);
      at = now ?? new Date();
      const day = localDay(at, settings.timeZone);
      const { complianceComplete, ...message } = this.withCompliance({
        to: targetEmail, subject, body, ...(due?.threadId ? { threadId: due.threadId } : {})
      });
      const context = {
        target: { venueId: action.venueKey, email: targetEmail },
        text: `${subject}\n${message.body}`, settings, pitchHistory: [], optOuts, now: at, sentToday
      };
      const input = due ? { ...context, kind: "follow_up" as const, followUpsSent: due.followUpsSent, lastSentAt: due.lastSentAt }
        : { ...context, kind: "first_pitch" as const };
      const decision = evaluateOutboundDecision(input);
      if (decision.action === "block") return block(decision.reasons);
      if (day !== localDay(startedAt, settings.timeZone) || day !== localDay(action.createdAt, settings.timeZone) ||
        decision.action !== action.decision) return block(["tick_context_changed", ...decision.reasons]);
      if (decision.action === "request_approval") {
        const recipientId = await requestFirstPitchApproval(tx, this.approvals, action, prospect, contact.id, message, day, actor);
        return { campaignAction: await save({ status: "approval_requested", recipientId }) };
      }
      // A2 supplies only a mock registry, even if a connected artist has live credentials.
      const gmail = this.sendGate.gmail({ gmail: this.gmail }, input, this.gmail, { artistId, complianceComplete });
      if (gmail.mode !== "mock") throw new Error("Booking agent tick requires mock Gmail");
      if (decision.action === "draft") {
        const draft = await gmail.draftMessage(message);
        return save({ status: "drafted", providerMessageId: draft.messageId ?? null, providerThreadId: draft.threadId ?? null, rfcMessageId: draft.rfcMessageId ?? null });
      }
      const sent = await this.sendMock(gmail, message);
      if ("kind" in sent) return save(await this.sendFailure(tx, current, sent.kind, actor));
      return save({ status: "sent", providerMessageId: sent.messageId, providerThreadId: sent.threadId ?? null, rfcMessageId: sent.rfcMessageId ?? null });
    });
    if ("campaignAction" in result) {
      // Only a newly committed approval campaign counts. Scheduled runs have no signed-in operator.
      const source = actor ?? { id: action.artistId, devBypass: currentRequestIsDevBypass() };
      this.analytics?.captureFor(source, action.artistId, "first_booking_draft", {});
      return result.campaignAction;
    }
    return result;
  }

  private async sendMock(gmail: GmailAdapter, message: GmailDraft) {
    try {
      return await gmail.sendMessage(message);
    } catch (error) {
      return classifySendFailure(error);
    }
  }

  private async sendFailure(tx: Prisma.TransactionClient, action: BookingAgentAction,
    kind: ReturnType<typeof classifySendFailure>["kind"], actor?: RequestOperator): Promise<Prisma.BookingAgentActionUpdateInput> {
    const { artistId, id, idempotencyKey } = action;
    let status: BookingAgentAction["status"] = kind === "uncertain" ? "send_uncertain" : "send_failed";
    let key = idempotencyKey;
    const reasons = [kind === "uncertain" ? status : `send_${kind}`];
    // Only a definitive rejection can release a pitch step for another gated attempt.
    if (kind === "not_sent" && action.kind !== "reply") {
      const prefix = `retry:${idempotencyKey}:`;
      const attempts = await tx.bookingAgentAction.count({ where: { artistId, idempotencyKey: { startsWith: prefix } } });
      if (attempts + 1 < MAX_SEND_ATTEMPTS) {
        status = "blocked";
        key = prefix + id;
      }
    }
    await this.log(tx, artistId, actor, id, "send_failed", { kind, status });
    return { status, reasons, idempotencyKey: key };
  }

  replies(artistId: string, page: number, limit: number, operatorId: string, owner: boolean) {
    return consoleReplies(this.prisma.client, artistId, page, limit, operatorId, owner);
  }

  async ingestReplies(artistId: string, { now, negotiate = true }: Pick<TickOptions, "now"> & { negotiate?: boolean }, actor?: RequestOperator) {
    if (this.gmail.mode !== "mock") throw new Error("Booking agent ingestion requires mock Gmail");
    const { timeZone } = await this.settings(artistId);
    const actions = await this.prisma.client.bookingAgentAction.findMany({
      where: {
        artistId, kind: { in: ["first_pitch", "follow_up"] }, status: { in: ["sent", "drafted", "bounced"] }
      },
      orderBy: [{ kind: "asc" }, { createdAt: "asc" }, { id: "asc" }]
    });
    const threads = new Map<string, BookingAgentAction>();
    const ownMessages = new Set(actions.map(({ providerMessageId }) => providerMessageId));
    for (const action of actions) {
      const thread = action.providerThreadId;
      if (thread && !threads.has(thread)) threads.set(thread, action);
    }
    const candidates = [];
    let failedThreads = 0;
    for (const threadId of threads.keys()) {
      let messages: GmailThreadMessage[];
      try {
        messages = await this.gmail.getTrackedThread(threadId);
      } catch {
        failedThreads++;
        continue;
      }
      for (const message of messages) {
        if (!message.threadId || message.isFromUser || !message.messageId || ownMessages.has(message.messageId) ||
          !bookingOptOutSchema.safeParse({ kind: "email", value: message.fromEmail }).success) continue;
        const action = threads.get(message.threadId) ?? matchReplyToAction(message, actions);
        if (!action) continue;
        const subject = message.subject?.trim() ?? "";
        const inheritedSubject = subject.replace(/^(?:(?:re|fw|fwd)\s*:\s*)+/i, "");
        const authoredSubject = !inheritedSubject || inheritedSubject.toLowerCase() === action.subject.trim().toLowerCase() ? "" : subject;
        const receivedAt = new Date(message.receivedAt);
        const body = message.bodyText ?? message.snippet ?? "";
        const signal = detectAutomated({ fromEmail: message.fromEmail, subject: authoredSubject, body, headers: message.headers });
        const classification = signal.kind === "human" ? classifyBookingAgentReply(authoredSubject, message.bodyText ?? "",
          Number.isFinite(receivedAt.getTime()) ? localDay(receivedAt, timeZone) : undefined, { checkAutomated: false }) : undefined;
        let kind: BookingAgentReply["classification"] = classification?.kind ?? (signal.kind === "human" ? "unknown" : signal.kind);
        if (kind === "unknown" && !authoredBody(body) && !authoredSubject) kind = "unknown_empty";
        candidates.push({ action, message, subject, authoredSubject, classification, kind });
      }
    }

    // Apply suppressions across the batch before planning any replies.
    const suppresses = (kind: BookingAgentReply["classification"]) => kind === "opt_out" || kind === "bounce_hard";
    candidates.sort((a, b) => Number(suppresses(b.kind)) - Number(suppresses(a.kind)));
    const replies = [];
    let failedReplies = 0;
    for (const candidate of candidates) {
      try {
        const result = await this.prisma.client.$transaction(async (tx) => {
          await lockBookingAgentArtist(tx, artistId);
          return this.recordReply(tx, candidate, now ?? new Date(), actor);
        });
        if (!result) continue;
        const { reply, claim } = result;
        replies.push(reply);
        if (claim) replies[replies.length - 1] = await this.dispatchReply(reply, claim, candidate.message, now, actor);
      } catch {
        failedReplies++;
      }
    }
    const negotiated = new Map(negotiate ? (await this.negotiate(artistId, { now }, actor)).replies.map((reply) => [reply.id, reply]) : []);
    return { checkedThreads: threads.size, failedThreads, failedReplies, created: replies.length,
      replies: replies.map((reply) => negotiated.get(reply.id) ?? reply) };
  }

  private async recordReply(tx: Prisma.TransactionClient, candidate: {
    action: BookingAgentAction; message: GmailThreadMessage; subject: string; authoredSubject: string;
    classification: ReplyClassification | undefined; kind: BookingAgentReply["classification"];
  }, now: Date, actor?: RequestOperator) {
    const { action, message, subject, authoredSubject, classification, kind } = candidate;
    const { artistId } = action;
    const { confidence = 1, extractedDates = [], mentionsMoneyOrContract, affirmativeLine } = classification ?? {};
    const fromEmail = message.fromEmail.trim().toLowerCase();
    const receivedAt = new Date(message.receivedAt);
    const [reply] = await tx.bookingAgentReply.createManyAndReturn({
      skipDuplicates: true,
      data: {
        artistId, actionId: action.id, providerMessageId: message.messageId, threadId: message.threadId,
        fromEmail, subject: subject.slice(0, 500), snippet: (message.bodyText ?? message.snippet ?? "").slice(0, 1000),
        classification: kind, confidence, extractedDates, createdAt: now,
        receivedAt: Number.isFinite(receivedAt.getTime()) ? receivedAt : null,
        affirmativeLine: affirmativeLine?.slice(0, 1000) ?? null, rfcMessageId: message.rfcMessageId ?? null
      }
    });
    if (!reply) return null;

    let status: BookingAgentReply["status"] = "ignored";
    let escalationReason: string | null = null;
    let claim: BookingAgentAction | undefined;
    const settings = await this.settings(artistId, tx);
    const venue = [{ venueKey: action.venueKey }, { targetEmail: fromEmail }];
    if (kind === "opt_out" || kind === "bounce_hard") {
      const bounce = kind === "bounce_hard";
      const source = bounce ? "bounce" : "reply";
      const entry = { artistId, kind: "email" as const, value: bounce ? action.targetEmail : fromEmail };
      const suppression = await tx.bookingOptOut.upsert({
        where: { artistId_kind_value: entry },
        create: { ...entry, source }, update: { source }
      });
      await cancelStoppedDrafts(tx, artistId, { optOut: entry }, {
        actorLabel: actor?.email ?? "Booking agent", actorOperatorId: actor?.id ?? null
      });
      await this.log(tx, artistId, actor, suppression.id, "opt_out_added", { source, kind: entry.kind, value: entry.value, replyId: reply.id });
      if (bounce) {
        await tx.bookingAgentAction.update({
          where: { artistId, id: action.id }, data: { status: "bounced", updatedAt: action.updatedAt }
        });
        await this.log(tx, artistId, actor, action.id, "hard_bounce", { replyId: reply.id });
      } else {
        await tx.bookingAgentAction.updateMany({
          where: { artistId, status: "planned", OR: venue },
          data: { status: "blocked", decision: "block", reasons: ["opt_out"] }
        });
        status = "opted_out";
      }
    } else if (classification && kind !== "unknown_empty" && settings.enabled && !settings.killSwitchEngaged) {
      if (mentionsMoneyOrContract) escalationReason = "money_or_contract";
      else if (kind === "yes" || kind === "no" || ((kind === "offered_date" || kind === "counter_offer") && extractedDates.length)) {
        status = "pending_negotiation";
      }
      else if (kind === "needs_info") {
        const artist = await tx.artist.findUniqueOrThrow({ where: { id: artistId }, select: { bookingProfile: true } });
        const body = answerBookingAgentReply(authoredSubject, message.bodyText ?? "", artist.bookingProfile);
        if (fromEmail !== action.targetEmail) escalationReason = "sender_changed";
        else if (!body) escalationReason = "unanswerable_questions";
        else {
          const answerSubject = `Re: ${action.subject}`;
          const answer = this.withCompliance({ subject: answerSubject, body });
          const decision = await this.replyDecision(tx, artistId, await this.replyInput(tx, action, answer.subject, answer.body, settings, now),
            body, message.bodyText ?? message.snippet ?? "", extractedDates);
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
      } else escalationReason = kind;
    }

    const handled = escalationReason ? await this.escalateReply(tx, reply, escalationReason, now) :
      await tx.bookingAgentReply.update({ where: { artistId, id: reply.id }, data: { status } });
    await this.log(tx, artistId, actor, reply.id, "reply_ingested", { classification: kind, status: handled.status, escalationReason });
    return { reply: handled, claim };
  }

  private async escalateReply(tx: Prisma.TransactionClient, reply: BookingAgentReply, reason: string, now: Date) {
    const { artistId, id, fromEmail } = reply;
    await tx.task.create({ data: {
      artistId, title: `Review booking reply from ${fromEmail} (${reason.replaceAll("_", " ")})`,
      sourceKey: `booking_agent_reply:${id}`, dueAt: now
    } });
    return tx.bookingAgentReply.update({ where: { artistId, id }, data: {
      status: "escalated", escalated: true, escalationReason: reason
    } });
  }

  holds(artistId: string, owner: boolean) {
    return consoleHolds(this.prisma.client, artistId, owner);
  }

  async negotiate(artistId: string, { now }: Pick<TickOptions, "now">, actor?: RequestOperator) {
    const pending = await this.prisma.client.bookingAgentReply.findMany({
      where: { artistId, status: "pending_negotiation" },
      orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }], select: { id: true }
    });
    const replies = [];
    for (const { id } of pending) {
      const result = await this.prisma.client.$transaction(async (tx) => {
        await lockBookingAgentArtist(tx, artistId);
        const settings = await this.settings(artistId, tx);
        if (!settings.enabled || settings.killSwitchEngaged) return;
        if (actor) await requireBookingPermission(tx, artistId, actor);
        const reply = await tx.bookingAgentReply.findFirst({ where: { artistId, id, status: "pending_negotiation" }, include: { action: true } });
        if (!reply?.action) return;
        const action = reply.action;
        const at = now ?? new Date();
        const idempotencyKey = `negotiate:${id}`;
        if (await tx.bookingAgentAction.findUnique({ where: { artistId_idempotencyKey: { artistId, idempotencyKey } } })) return;
        const escalate = async (reason: string) => {
          await this.log(tx, artistId, actor, id, "negotiation_escalated", { reason });
          return { reply: await this.escalateReply(tx, reply, reason, at) };
        };
        if (reply.fromEmail !== action.targetEmail) return escalate("sender_changed");
        if (isBookingOptedOut(reply.fromEmail, await this.optOuts(artistId, tx))) {
          return { reply: await tx.bookingAgentReply.update({ where: { artistId, id }, data: { status: "ignored" } }) };
        }
        if (!(await hasBookingAuthority(tx, artistId))) return escalate("booking_owner_review");
        if (reply.classification === "yes" || reply.classification === "no") {
          // Check the entire thread, including earlier conflicts. Handle only the
          // current reply under this lock so a burst cannot multiply task writes.
          const [conflict] = await tx.bookingAgentReply.findMany({
            where: {
              artistId, threadId: reply.threadId, fromEmail: reply.fromEmail,
              action: { artistId, venueKey: action.venueKey, targetEmail: action.targetEmail },
              OR: [
                { status: "pending_negotiation", classification: reply.classification === "yes" ? "no" : "yes" },
                { status: "escalated", escalationReason: "conflicting_hold_replies" }
              ]
            },
            take: 1, select: { id: true }
          });
          if (conflict) return escalate("conflicting_hold_replies");
          const settled = await this.settleHold(tx, reply, action, settings, at, actor);
          return typeof settled === "string" ? escalate(settled) : { reply: settled };
        }
        const plan = await prepareDateReply(tx, reply, action, settings, at);
        if ("reason" in plan) return escalate(plan.reason);
        const subject = `Re: ${action.subject}`;
        const message = this.withCompliance({ subject, body: plan.body });
        const decision = await this.replyDecision(tx, artistId, {
          ...await this.replyInput(tx, action, message.subject, message.body, settings, at), proposal: plan.proposal
        }, plan.body, reply.snippet, reply.extractedDates);
        if (decision.reasons.includes("human_escalation_required")) return escalate("money_or_contract");
        if (decision.action === "block") return escalate(decision.reasons[0] ?? "outbound_blocked");
        const claim = await tx.bookingAgentAction.create({ data: {
          artistId, kind: "reply", prospectId: action.prospectId, venueKey: action.venueKey,
          targetEmail: action.targetEmail, subject, body: plan.body, status: "planned", decision: decision.action,
          reasons: decision.reasons, idempotencyKey, createdAt: at, updatedAt: at
        } });
        return { reply, claim, action };
      });
      if (!result) continue;
      if (result.reply.status === "confirmed" && actor) {
        try {
          const confirmed = await this.prisma.client.bandEvent.findFirst({
            where: {
              artistId, status: "confirmed", type: "gig",
              bookingAgentHoldReply: { artistId, threadId: result.reply.threadId }
            },
            select: { id: true },
            orderBy: { updatedAt: "desc" }
          });
          const { prepareShowPromotionIfReady } = await import("../operations/prepare-show-promotion");
          await prepareShowPromotionIfReady(this.prisma, this.approvals, this.audit, artistId, confirmed?.id, actor.id, actor.email);
        } catch {
          // Confirmation stays. Promote this show can still request approval.
        }
      }
      replies.push("claim" in result ? await this.dispatchReply(result.reply, result.claim, {
        rfcMessageId: result.reply.rfcMessageId ?? undefined
      }, now, actor, result.action) : result.reply);
    }
    return { replies };
  }

  private async settleHold(tx: Prisma.TransactionClient, reply: BookingAgentReply, action: BookingAgentAction,
    settings: BookingAgentSettings, now: Date, actor?: RequestOperator) {
    const { artistId } = reply;
    const yes = reply.classification === "yes";
    const days = replyDates(reply);
    const holds = await tx.bandEvent.findMany({
      where: { artistId, status: "hold", bookingAgentHoldReply: {
        artistId, action: { artistId, venueKey: action.venueKey }
      } },
      include: { bookingAgentHoldReply: { select: { fromEmail: true, threadId: true } } }
    });
    const matching = holds.filter((hold) => hold.startsAt && days.includes(localDay(hold.startsAt, hold.timezone ?? settings.timeZone)));
    const candidates = days.length === 1 ? matching : holds;
    const hold = days.length <= 1 && candidates.length === 1 ? candidates[0] : undefined;
    if (holds.length && (!hold?.startsAt || hold.bookingAgentHoldReply?.fromEmail !== reply.fromEmail ||
      !reply.receivedAt || reply.receivedAt <= hold.createdAt)) return "ambiguous_hold_reply";

    if (hold && (!reply.threadId.trim() || hold.bookingAgentHoldReply?.threadId !== reply.threadId)) {
      return "hold_thread_changed";
    }
    if (yes && (!hold || !reply.affirmativeLine)) return "yes";
    if (hold?.startsAt) {
      const context = await bookingContext(tx, action);
      const opportunity = context?.opportunity;
      const date = localDay(hold.startsAt, hold.timezone ?? settings.timeZone);
      if (!opportunity || opportunity.id !== hold.opportunityId || opportunity.stage !== "hold" ||
        opportunity.targetDate?.toISOString().slice(0, 10) !== date) return "hold_changed";
      if (yes) {
        if (await pendingTerms(tx, action, opportunity)) return "money_or_contract";
        if (opportunity.proposedFeeMinor === null) return "fee_unknown";
        if (opportunity.proposedFeeMinor < (settings.minFeeMinor ?? 0)) return "minimum_fee";
        const occupied = await occupiedDates(tx, artistId, settings.timeZone, opportunity.id);
        const { rejected } = evaluateBookingAgentDates({ settings, now, occupied, offeredDates: [date], window: context.window });
        if (date < localDay(now, settings.timeZone) || rejected.some(({ reasons }) => reasons.some((reason) => reason !== "minimum_notice"))) {
          return "date_unavailable";
        }
      }
      await tx.bookingOpportunity.update({
        where: { artistId, id: opportunity.id, stage: "hold", updatedAt: opportunity.updatedAt },
        data: { stage: yes ? "confirmed" : "closed" }
      });
      await tx.bandEvent.update({
        where: { artistId, id: hold.id, status: "hold", updatedAt: hold.updatedAt },
        data: { status: yes ? "confirmed" : "cancelled" }
      });
      await this.log(tx, artistId, actor, opportunity.id, yes ? "show_confirmed" : "hold_released", {
        replyId: reply.id, quotedLine: reply.affirmativeLine ?? reply.snippet, eventId: hold.id, date
      });
    }
    if (!yes) {
      if (action.recipientId) await tx.bookingCampaignRecipient.updateMany({
        where: { id: action.recipientId, campaign: { artistId }, prospect: { artistId }, status: { in: ["drafted", "sent", "replied"] } },
        data: { status: "declined" }
      });
      else if (action.prospectId) await tx.bookingProspect.updateMany({
        where: { artistId, id: action.prospectId, status: "qualified" }, data: { status: "disqualified" }
      });
    }
    if (!hold) return "no";
    return tx.bookingAgentReply.update({
      where: { artistId, id: reply.id }, data: { status: yes ? "confirmed" : "hold_released" }
    });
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

  private async dispatchReply(reply: BookingAgentReply, claim: BookingAgentAction, inbound: Pick<GmailThreadMessage, "rfcMessageId">,
    now?: Date, actor?: RequestOperator, negotiation?: BookingAgentAction) {
    // Commit the unique claim before touching the mock mailbox. An uncertain receipt is never retried.
    const result = await this.prisma.client.$transaction(async (tx) => {
      const { artistId, id, subject, body } = claim;
      await lockBookingAgentArtist(tx, artistId);
      const current = await tx.bookingAgentAction.findUniqueOrThrow({ where: { artistId, id } });
      const settings = await this.settings(artistId, tx);
      const startedAt = now ?? new Date();
      const plan = negotiation && current.status === "planned" && settings.enabled && !settings.killSwitchEngaged
        ? await prepareDateReply(tx, reply, negotiation, settings, startedAt) : undefined;
      const { complianceComplete, ...message } = this.withCompliance({
        to: claim.targetEmail, subject, body, threadId: reply.threadId, inReplyTo: inbound.rfcMessageId
      });
      const input = { ...await this.replyInput(tx, claim, message.subject, message.body, settings, startedAt, id),
        ...(plan && "proposal" in plan ? { proposal: plan.proposal } : {}) };
      const at = now ?? new Date();
      input.now = at;
      const decision = await this.replyDecision(tx, artistId, input, body, reply.snippet, reply.extractedDates);
      if (decision.automation && decision.automation.decision !== "auto_execute") {
        await this.automation?.recordHeld(tx, artistId, "booking_email_replies", decision.automation, {
          replyId: reply.id, actionId: id, summary: "Booking reply held for review."
        });
      }
      const day = localDay(at, settings.timeZone);
      const save = async (status: BookingAgentReply["status"], data: Prisma.BookingAgentActionUpdateInput) => {
        if (current.status === "planned") await tx.bookingAgentAction.update({
          where: { artistId, id, status: "planned" }, data: { ...data, updatedAt: at }
        });
        await this.log(tx, artistId, actor, reply.id, "reply_dispatch", { actionId: id, status, reasons: data.reasons ?? decision.reasons });
        return tx.bookingAgentReply.update({ where: { artistId, id: reply.id }, data: { status } });
      };
      if (current.status !== "planned" || decision.action === "block" || decision.action !== claim.decision ||
        day !== localDay(startedAt, settings.timeZone) || day !== localDay(claim.createdAt, settings.timeZone) ||
        (negotiation && (!plan || "reason" in plan || plan.body !== body))) {
        if (plan && "reason" in plan && decision.action !== "block") {
          await this.escalateReply(tx, reply, plan.reason, at);
          return save("escalated", { status: "blocked", decision: "block", reasons: [plan.reason] });
        }
        return save("ignored", { status: "blocked", decision: "block", reasons: ["reply_context_changed", ...decision.reasons] });
      }
      if (decision.action === "request_approval") {
        // Review-only action type keeps the generic Approvals executor from using connected Gmail.
        const [approval] = await this.approvals.createMany(artistId, [{
          title: `Review mock booking reply to ${message.to}`, actionType: "booking_agent_reply_review",
          payload: { message: { ...message, inReplyTo: message.inReplyTo ?? null }, replyId: reply.id,
            ...((message.body !== body || message.headers) && { bookingAgentCompliance: true }) },
          sourceKey: claim.idempotencyKey, proposedBy: actor?.email ?? "Booking agent", actorOperatorId: actor?.id ?? null
        }], { tx });
        if (!approval) throw new Error("Booking agent reply approval could not be prepared");
        return save("approval_requested", { status: "approval_requested" });
      }
      const gmail = this.sendGate.gmail({ gmail: this.gmail }, decision.input, this.gmail, { artistId, complianceComplete });
      if (gmail.mode !== "mock") throw new Error("Booking agent reply requires mock Gmail");
      if (decision.action === "draft") {
        const draft = await gmail.draftMessage(message);
        return save("answer_drafted", { status: "drafted", providerMessageId: draft.messageId ?? null, providerThreadId: draft.threadId ?? null, rfcMessageId: draft.rfcMessageId ?? null });
      }
      // Dispatch runs in a new transaction. Recheck the owner's authority
      // before accepting the date, including when the planning step passed.
      if (plan && "hold" in plan && plan.hold && !(await hasBookingAuthority(tx, artistId, actor))) {
        const reason = "booking_owner_review";
        await this.escalateReply(tx, reply, reason, at);
        return save("escalated", { status: "blocked", decision: "block", reasons: [reason] });
      }
      // Send first: the hold and the mock calendar call happen only after a successful send.
      const sent = await this.sendMock(gmail, message);
      if ("kind" in sent) {
        await save("ignored", await this.sendFailure(tx, current, sent.kind, actor));
        return { sendFailed: true };
      }
      if (plan && "hold" in plan && plan.hold) {
        const { opportunity, date, startsAt } = plan.hold;
        await tx.bookingOpportunity.update({
          where: { id: opportunity.id, artistId, stage: opportunity.stage, updatedAt: opportunity.updatedAt },
          data: { stage: "hold", targetDate: new Date(date) }
        });
        const event = await tx.bandEvent.create({ data: {
          artistId, opportunityId: opportunity.id, venueId: opportunity.venueId, title: opportunity.title, type: "gig",
          // The reply offers a day. Local noon only anchors the all-day hold on the calendar.
          status: "hold", startsAt: new Date(startsAt), startIsBookingDate: true, timezone: settings.timeZone,
          bookingAgentHoldReplyId: reply.id, createdAt: at
        } });
        const calendar = this.sendGate.calendar(mockAdapters);
        if (calendar.mode !== "mock") throw new Error("Booking agent hold requires mock Calendar");
        const mock = await calendar.proposeHold({ kind: "hold", title: event.title, start: date,
          end: new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10), timeZone: settings.timeZone });
        await this.log(tx, artistId, actor, opportunity.id, "hold_placed", { replyId: reply.id, eventId: event.id, date, mockCalendarId: mock.eventId });
      }
      if (this.automation && decision.automation?.decision === "auto_execute") {
        await this.automation.recordAuto(tx, artistId, "booking_email_replies", {
          ...decision.automation.score, replyId: reply.id, actionId: id, adapterMode: gmail.mode, holdPlaced: Boolean(plan && "hold" in plan && plan.hold),
          todayAutoCount: decision.automation.todayAutoCount + 1,
          summary: `Auto replied to ${maskEmail(message.to)}${plan && "hold" in plan && plan.hold ? " and held the date" : ""}.`
        }, decision.automation.ruleOwnerId);
      }
      return save("auto_answered", { status: "sent", providerMessageId: sent.messageId, providerThreadId: sent.threadId ?? null, rfcMessageId: sent.rfcMessageId ?? null });
    });
    // Preserve the run's failed-inbox gate after the delivery outcome commits.
    if ("sendFailed" in result) throw new Error("Mock booking reply delivery failed");
    return result;
  }

  changeSettings(artistId: string, actor: RequestOperator, patch: BookingAgentSettingsPatch) {
    return this.prisma.client.$transaction(async (tx) => {
      const row = await this.lockSettings(tx, artistId);
      await requireBookingPermission(tx, artistId, actor);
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
      await requireBookingPermission(tx, artistId, actor, engaged);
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
    await lockBookingAgentArtist(tx, artistId);
    await tx.bookingAgentSettings.createMany({ data: { artistId }, skipDuplicates: true });
    return tx.bookingAgentSettings.findUniqueOrThrow({ where: { artistId } });
  }

  optOuts(artistId: string, tx: Prisma.TransactionClient = this.prisma.client) {
    return tx.bookingOptOut.findMany({ where: { artistId }, orderBy: { createdAt: "asc" } });
  }

  addOptOut(artistId: string, actor: RequestOperator, entry: BookingOptOut & { reason?: string | undefined }) {
    return this.prisma.client.$transaction(async (tx) => {
      await lockBookingAgentArtist(tx, artistId);
      const [row] = await tx.bookingOptOut.createManyAndReturn({
        data: { ...entry, reason: entry.reason ?? null, artistId, source: "manual" }, skipDuplicates: true
      });
      if (!row) throw new ConflictException("This address or domain is already suppressed.");
      await cancelStoppedDrafts(tx, artistId, { optOut: entry }, { actorLabel: actor.email, actorOperatorId: actor.id });
      await this.log(tx, artistId, actor, row.id, "opt_out_added", { kind: row.kind, value: row.value });
      return row;
    });
  }

  removeOptOut(artistId: string, actor: RequestOperator, id: string) {
    return this.prisma.client.$transaction(async (tx) => {
      await lockBookingAgentArtist(tx, artistId);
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

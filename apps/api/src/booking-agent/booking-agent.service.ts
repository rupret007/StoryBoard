import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  bookingAgentSettingsSchema, defaultBookingAgentSettings, evaluateOutboundDecision,
  type BookingAgentSettingsPatch, type BookingOptOut
} from "@storyboard/shared";
import { ApprovalsService } from "../approvals/approvals.service";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import type { BookingAgentAction, Prisma } from "../generated/prisma/client";
import type { GmailAdapter } from "../integrations/adapters/adapter.types";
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
        return save({ status: "drafted", providerMessageId: draft.messageId ?? null });
      }
      const sent = await gmail.sendMessage(message);
      return save({ status: "sent", providerMessageId: sent.messageId });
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

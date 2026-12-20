import { requireFeature } from "../plan/entitlements";
import { BadRequestException, Injectable } from "@nestjs/common";
import {
  AUTOMATION_AUDIT_ACTIONS,
  AUTOMATION_AUDIT_AGGREGATE,
  AUTOMATION_AUTO_ACTIONS,
  AUTOMATION_GUARDRAIL_COPY,
  automationChannelLevel,
  automationChannels,
  automationLocalDay,
  bandAutomationSettingsPatchSchema,
  bandAutomationSettingsSchema,
  dateTimeLocalToIso,
  defaultBandAutomationSettings,
  diffAutomationSettings,
  evaluateAutomationDecision,
  evaluateFollowUpCadence,
  evaluateShowDayReadinessReminders,
  formatAutomationChangesSummary,
  isAutomationDecisionReason,
  resolveRecordProvenance,
  scoreAutomationCandidate,
  type AutomationCandidate,
  isInAutomationQuietHours,
  type AutomationChannel,
  type AutomationDecision,
  type AutomationDecisionFlags,
  type AutomationDelivery,
  type AutomationRecentAction,
  type AutomationTodayCounts,
  type BandAutomationSettings,
  type BandAutomationView,
  type RecordProvenance
} from "@storyboard/shared";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import type { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";

type Db = PrismaService["client"] | Prisma.TransactionClient;

const SETTINGS_SELECT = {
  minConfidenceScore: true, pausedAll: true, bookingEmailRepliesLevel: true, bookingEmailDailyCap: true,
  socialPostsLevel: true, socialPostsDailyCap: true, socialRepliesLevel: true, socialRepliesDailyCap: true,
  quietHoursStart: true, quietHoursEnd: true, timeZone: true, updatedByOperatorId: true
} as const;

const AUTO_ACTION_CHANNEL = new Map<string, AutomationChannel>(
  automationChannels.map((channel) => [AUTOMATION_AUTO_ACTIONS[channel], channel])
);

export type AutomationChannelDecision = AutomationDecision & {
  score: ReturnType<typeof scoreAutomationCandidate>;
  settings: BandAutomationSettings;
  todayAutoCount: number;
  /** Owner who last set the dial. Auto runs act on that owner's standing rule. */
  ruleOwnerId: string | null;
};

const SETTINGS_ACTIONS = new Set<string>([
  AUTOMATION_AUDIT_ACTIONS.settingsChanged, AUTOMATION_AUDIT_ACTIONS.paused, AUTOMATION_AUDIT_ACTIONS.resumed
]);

function has(metadata: Record<string, unknown>, ...keys: string[]) {
  return keys.some((key) => typeof metadata[key] === "string" && (metadata[key] as string).length > 0);
}

/**
 * Where one automation receipt came from and where it opens. Settings changes
 * have no record to open, so they say so instead of showing a dead link.
 */
export function automationReceiptProvenance(action: string, channel: AutomationChannel | null,
  metadata: Record<string, unknown>): RecordProvenance {
  const target = SETTINGS_ACTIONS.has(action) ? null
    : channel === "booking_email_replies" || has(metadata, "opportunityId", "replyId", "inboundMessageId")
      ? { sourceLabel: "Booking inbox", href: "/booking-inbox", label: "Open booking inbox" }
      : channel === "social_posts" || has(metadata, "postId")
        ? { sourceLabel: "Social planner", href: "/social", label: "Open social planner" }
        : channel === "social_replies" || has(metadata, "inboxItemId", "draftId")
          ? { sourceLabel: "Social inbox", href: "/social?tab=inbox", label: "Open social inbox" }
          : null;
  const base = resolveRecordProvenance({
    channel: "manual", internalHref: target?.href ?? null, internalLabel: target?.label ?? null,
    // Sample data is about the record itself. Simulated delivery is shown by the receipt status badge,
    // so a real record handled by a mock adapter is never mislabeled Sample data.
    isSample: metadata.isSample === true, isDemo: metadata.isDemo === true,
    recipientId: typeof metadata.recipientId === "string" ? metadata.recipientId : null,
    email: typeof metadata.email === "string" ? metadata.email : null
  });
  return {
    ...base,
    sourceLabel: target?.sourceLabel ?? "Automation settings",
    noLinkExplanation: target ? null : "Band setting change. No message was sent."
  };
}

/** Serialize auto runs, caps, and settings for one band. */
export async function lockAutomationArtist(tx: Prisma.TransactionClient, artistId: string) {
  await tx.$queryRaw`SELECT "id" FROM "Artist" WHERE "id" = ${artistId} FOR NO KEY UPDATE`;
}

/**
 * Band-scoped Controlled Automation settings and decisions.
 * A band without a row reads as Approve first on every channel.
 */
@Injectable()
export class AutomationService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async settings(artistId: string, db: Db = this.prisma.client) {
    const row = await db.bandAutomationSettings.findUnique({ where: { artistId }, select: SETTINGS_SELECT });
    const parsed = bandAutomationSettingsSchema.safeParse(row ?? defaultBandAutomationSettings);
    // An unreadable row falls back to the safe defaults, never to auto.
    return {
      settings: parsed.success ? parsed.data : { ...defaultBandAutomationSettings, pausedAll: true },
      isDefault: !row,
      ruleOwnerId: row?.updatedByOperatorId ?? null
    };
  }

  previewFollowUp = evaluateFollowUpCadence;
  previewShowDay = evaluateShowDayReadinessReminders;

  /** Start of the band's local day as a UTC instant. */
  dayStart(settings: Pick<BandAutomationSettings, "timeZone">, now: Date): Date {
    const day = automationLocalDay(now, settings.timeZone);
    const start = day ? dateTimeLocalToIso(`${day}T00:00`, settings.timeZone) : null;
    return start?.ok ? new Date(start.value) : new Date(now.getTime() - 86_400_000);
  }

  async todayCounts(artistId: string, settings: BandAutomationSettings, now: Date, db: Db = this.prisma.client): Promise<AutomationTodayCounts> {
    const rows = await db.auditEvent.groupBy({
      by: ["action"],
      where: {
        artistId, aggregateType: AUTOMATION_AUDIT_AGGREGATE,
        action: { in: automationChannels.map((channel) => AUTOMATION_AUTO_ACTIONS[channel]) },
        createdAt: { gte: this.dayStart(settings, now) }
      },
      _count: { _all: true }
    });
    const counts: AutomationTodayCounts = { booking_email_replies: 0, social_posts: 0, social_replies: 0 };
    for (const row of rows) {
      const channel = AUTO_ACTION_CHANNEL.get(row.action);
      if (channel) counts[channel] = row._count._all;
    }
    return counts;
  }

  async view(artistId: string, canEdit: boolean, now = new Date()): Promise<BandAutomationView> {
    const { settings, isDefault } = await this.settings(artistId);
    const [today, events] = await Promise.all([
      this.todayCounts(artistId, settings, now),
      this.prisma.client.auditEvent.findMany({
        where: { artistId, aggregateType: AUTOMATION_AUDIT_AGGREGATE },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 20,
        select: { id: true, action: true, createdAt: true, actorLabel: true, metadata: true }
      })
    ]);
    const recent: AutomationRecentAction[] = events.map((event) => {
      const metadata = event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata)
        ? event.metadata as Record<string, unknown> : {};
      const channel = automationChannels.find((value) => value === metadata.channel) ?? AUTO_ACTION_CHANNEL.get(event.action) ?? null;
      // Booking replies always go through mock Gmail and social posts record their adapter mode,
      // so a mock adapter with no explicit delivery is simulated. Real social posts are claimed
      // before publishing finishes, so they never claim "sent" without a recorded delivery.
      const delivery: AutomationDelivery | null = metadata.delivery === "sent" || metadata.delivery === "simulated" ? metadata.delivery
        : metadata.adapterMode === "mock" ? "simulated" : null;
      const held = event.action === AUTOMATION_AUDIT_ACTIONS.held;
      // A post held because its rule owner is gone keeps decision.reason "within_rules". A hold never reports success.
      const reason = isAutomationDecisionReason(metadata.reason) && !(held && metadata.reason === "within_rules") ? metadata.reason : null;
      // Social posts are claimed (and counted toward the cap) before publishing runs, so an
      // "Auto posted" summary written at claim time is shown as an approval, not a delivery.
      const rawSummary = typeof metadata.summary === "string" ? metadata.summary : "";
      const summary = event.action === AUTOMATION_AUTO_ACTIONS.social_posts && delivery !== "sent"
        ? rawSummary.replace(/^Auto posted/, "Approved for publishing by the Auto rule:") : rawSummary;
      return {
        id: event.id, action: event.action, channel, createdAt: event.createdAt.toISOString(),
        ...(typeof metadata.confidenceScore === "number" ? { confidenceScore: metadata.confidenceScore } : {}),
        ...(Array.isArray(metadata.riskReasons) ? { riskReasons: metadata.riskReasons.filter((r): r is string => typeof r === "string") } : {}),
        actorLabel: event.actorLabel,
        // Settings summaries list every changed field; cutting them at 200 hid later changes.
        summary: SETTINGS_ACTIONS.has(event.action) ? summary.slice(0, 2000) : summary.slice(0, 200),
        delivery, reason,
        provenance: automationReceiptProvenance(event.action, channel, metadata)
      };
    });
    return {
      artistId, settings, isDefault, canEdit, today,
      inQuietHours: isInAutomationQuietHours(settings, now),
      recent, guardrail: AUTOMATION_GUARDRAIL_COPY
    };
  }

  /** Owner-only. The caller checks the role; this enforces the band scope and audit. */
  update(artistId: string, actor: RequestOperator, raw: unknown) {
    const patch = bandAutomationSettingsPatchSchema.safeParse(raw ?? {});
    if (!patch.success) {
      throw new BadRequestException(patch.error.issues.map(({ path, message }) => path.length ? `${path.join(".")}: ${message}` : message));
    }
    return this.prisma.client.$transaction(async (tx) => {
      await lockAutomationArtist(tx, artistId);
      const { settings: before } = await this.settings(artistId, tx);
      const after = bandAutomationSettingsSchema.parse({ ...before, ...patch.data });
      if (patch.data.bookingEmailRepliesLevel === "AUTO_WITHIN_RULES" ||
          patch.data.socialPostsLevel === "AUTO_WITHIN_RULES" ||
          patch.data.socialRepliesLevel === "AUTO_WITHIN_RULES") {
        await requireFeature(tx, artistId, "auto_within_rules");
      }
      const changes = diffAutomationSettings(before, after);
      if (!Object.keys(changes).length) return after;
      await tx.bandAutomationSettings.upsert({
        where: { artistId },
        create: { artistId, ...after, updatedByOperatorId: actor.id },
        update: { ...after, updatedByOperatorId: actor.id }
      });
      const action = "pausedAll" in changes && Object.keys(changes).length === 1
        ? after.pausedAll ? AUTOMATION_AUDIT_ACTIONS.paused : AUTOMATION_AUDIT_ACTIONS.resumed
        : AUTOMATION_AUDIT_ACTIONS.settingsChanged;
      await this.log(tx, artistId, actor, action, {
        before, after, changes,
        summary: action === AUTOMATION_AUDIT_ACTIONS.settingsChanged
          ? formatAutomationChangesSummary(changes)
          : after.pausedAll ? "Paused all automation." : "Resumed automation."
      });
      return after;
    });
  }

  setPaused(artistId: string, actor: RequestOperator, paused: boolean) {
    return this.update(artistId, actor, { pausedAll: paused });
  }

  /**
   * Decide one item on one channel. Callers that act on `auto_execute` must
   * hold the band lock in `tx` and record the run with `recordAuto` in it.
   */
  async decide(artistId: string, channel: AutomationChannel, flags: AutomationDecisionFlags, now: Date,
    candidates: AutomationCandidate[], db: Db = this.prisma.client): Promise<AutomationChannelDecision> {
    const { settings, ruleOwnerId } = await this.settings(artistId, db);
    const todayAutoCount = automationChannelLevel(settings, channel) === "AUTO_WITHIN_RULES"
      ? (await this.todayCounts(artistId, settings, now, db))[channel] : 0;
    // Each enabled caption must pass independently, even when another is longer.
    const scores = (candidates.length ? candidates : [{ text: "" }])
      .map(candidate => scoreAutomationCandidate({ ...candidate, channel }));
    const worst = scores.reduce((a, b) => a.confidenceScore <= b.confidenceScore ? a : b);
    const score = { ...worst, riskReasons: [...new Set(scores.flatMap(item => item.riskReasons))] };
    const decision = evaluateAutomationDecision({ settings, channel, todayAutoCount, now, flags, ...score });
    return { ...decision, score, settings, todayAutoCount, ruleOwnerId };
  }

  recordAuto(db: Db, artistId: string, channel: AutomationChannel, metadata: Record<string, unknown> & { summary: string },
    actorOperatorId: string | null = null) {
    return this.audit.log({
      artistId, aggregateType: AUTOMATION_AUDIT_AGGREGATE, aggregateId: artistId,
      action: AUTOMATION_AUTO_ACTIONS[channel], actorLabel: "Duder (auto within rules)", actorOperatorId,
      metadata: { channel, level: "AUTO_WITHIN_RULES", ...metadata }
    }, db);
  }

  /** Only written when a channel is on Auto within rules, so the log explains each hold. */
  recordHeld(db: Db, artistId: string, channel: AutomationChannel, decision: AutomationChannelDecision,
    metadata: Record<string, unknown> & { summary: string }) {
    if (automationChannelLevel(decision.settings, channel) !== "AUTO_WITHIN_RULES") return Promise.resolve(null);
    return this.audit.log({
      artistId, aggregateType: AUTOMATION_AUDIT_AGGREGATE, aggregateId: artistId,
      action: AUTOMATION_AUDIT_ACTIONS.held, actorLabel: "Duder (auto within rules)",
      metadata: { channel, reason: decision.reason, ...decision.score, ...metadata }
    }, db);
  }

  private log(tx: Prisma.TransactionClient, artistId: string, actor: RequestOperator, action: string, metadata: Record<string, unknown>) {
    return this.audit.log({
      artistId, aggregateType: AUTOMATION_AUDIT_AGGREGATE, aggregateId: artistId, action,
      actorLabel: actor.email, actorOperatorId: actor.id, metadata
    }, tx);
  }
}

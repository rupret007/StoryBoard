import { assertReplyDraftCurrent } from "../booking/reply-evidence";
import { assertQuietDraftCurrent } from "../booking/quiet-evidence";
import { canActOnApproval } from "@storyboard/shared";
import { cardSource, projectApprovalCard } from "./approval-card.projector";
import { surfaceReport } from "./approval-surface-sync";
import { readGrant } from "../plan/entitlements";

import { guarded, OutreachGuardrailService } from "../outreach-guardrails/outreach-guardrail.service";
import { RolePolicyService } from "../auth/role-policy.service";
import { ForbiddenException } from "@nestjs/common";
import { ApprovalExecutionService, type ExecutionOptions } from "./approval-execution.service";
import { ApprovalDecisionService, accepted, requireReview, type Actor, type Review } from "./approval-decision.service";
import { adapterMailbox, frozenMailbox, gmailAction, mailboxChanged, matchesBinding, approvalContentHash, bindApproval, freezeApproval, sha256 } from "./approval-content-hash";
import type { ApprovalCardMutation, ApprovalDecisionInput } from "@storyboard/shared";
import { isConfirmedGmailRejection, assertGmailProviderReady, assertReadonlyGrantDoesNotSimulate, classifyGmailSource, gmailRealRequired, classifyGmailDeliveryFailure } from "./gmail-provider-guard";
import { currentRequestIsDevBypass } from "../auth/dev-login-guard";
import { AnalyticsService } from "../observability/analytics.service";
import { randomUUID } from "node:crypto";
import { bookingFollowUpCadenceDays, nextFollowUpDueAt, parseBookingFollowUpCadence, scheduledCampaignFollowUpDueAt } from "@storyboard/shared";
import { applyVenueContactAdd, parseVenueContactAdd } from "./venue-contact-add";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional
} from "@nestjs/common";
import {
  campaignFollowUpHasMalformedDate,
  campaignFollowUpMalformedMessage,
  campaignFollowUpRepairNeeded,
  campaignFollowUpUnresolvedMessage,
  isCampaignOutboundActionType,
  outboundPayloadInvalidMessage,
  outboundPayloadIssueSummary,
  repairCampaignFollowUpDueAt,
  type CampaignFollowUpChange,
  type CampaignFollowUpLookup,
  CALENDAR_NOT_CONNECTED,
  calendarHoldBatchPayloadSchema,
  bookingReplyConfirmPayloadSchema,
  driveEnsureFolderPayloadSchema,
  outboundEmailBatchPayloadSchema,
  SHOW_PROMOTION_APPROVAL,
  showForecastOutboundAllowed,
  showForecastTextLeaks,
  venueContactEmailSchema,
  type OutboundEmailBatchPayload
} from "@storyboard/shared";
import {
  ApprovalReconciliationOutcome,
  ApprovalStatus,
  AuditSeverity,
  BookingCampaignDeliveryStatus,
  BookingCampaignRecipientStatus,
  BookingStage,
  ManagerRecommendationOutcome
} from "../generated/prisma/enums";
import type { ApprovalRequest, Prisma } from "../generated/prisma/client";
import { AuditService } from "../audit/audit.service";
import { AdapterRegistryResolver } from "../integrations/adapter-registry.resolver";
import { assertIntegrationsNotPaused } from "../common/band-kill-switches";
import type { CalendarHoldRequest } from "../integrations/adapters/adapter.types";
import type { GmailDraft, StoryboardAdapterRegistry } from "../integrations/adapters/adapter.types";
import { queueShowCalendarApproval } from "../operations/calendar-approval";
import {
  EVENT_LOGISTICS_POLICY_VERSION,
  eventLogisticsApprovalIsSimulated,
  eventLogisticsFingerprint,
  eventLogisticsCalendarInclude,
  eventLogisticsSimulatedLinkedValue,
  parseEventLogisticsApprovalSourceKey
} from "../operations/event-logistics";
import { assertAdvanceEmailCurrent } from "../operations/advance-email";
import { PrismaService } from "../prisma/prisma.service";
import { dateOnly, eventLocalDate } from "../operations/member-unavailability";
import { assertQuietNudgeMailbox } from "../booking/gmail-reply-tracking";
import { assertReminderCurrent } from "../booking/follow-up-calendar";
import { assertFollowUpStillAllowed, lockBookingRecipients } from "../booking/follow-up-guard";
import { assertShowDateReviewed } from "../booking/opportunity-conflicts";
import { assertOutboundStillContactable } from "../booking/venue-do-not-contact";
import { expireChangedNetworkIdentity, SIGNER_CHANGED } from "../networking/network-identity";
import { assertNetworkDraftStillSendable } from "../networking/networking-execute-guard";
import { DATE_SLATE_HOLD_ACTION } from "../booking/date-slate-hold";
import { dateSlateHoldProblem } from "../booking/date-slate-rows";
import { applyStageSignal } from "../booking/stage-automation";
import { assertBookingReplyCanAdvance, assertVenueHoldCanConfirm } from "../booking/venue-hold-review";
import { StoryboardQueueService } from "../queue/storyboard-queue.service";
import { assertSocialOwner } from "../social/social-owner";
import { approveApprovalBatch } from "./approval-batch";
import type { SocialPublisherPort } from "../social/social-publisher";
import { SOCIAL_SERVICE } from "../social/social.tokens";
import {
  APPROVAL_EXECUTION_LEASE_MS,
  APPROVAL_LIFECYCLE_POLICY_VERSION,
  APPROVAL_LIFECYCLE_RELEVANT_STATUSES,
  APPROVAL_EXECUTABLE_ACTION_TYPES,
  approvalActionIsExecutable,
  approvalExecutionLeaseIsActive,
  partitionApprovalLifecycle,
  projectApprovalLifecycleItem
} from "./approval-lifecycle";
import {
  APPROVAL_RECONCILIATION_POLICY_VERSION,
  approvalReconciliationEvidence,
  approvalReconciliationHasKnownExternalEffect,
  approvalReconciliationIntentMatches,
  approvalReconciliationIsConclusive,
  socialPostBatchApprovalIsSimulated,
  type ApprovalReconciliationInput
} from "./approval-reconciliation";
import { rankPendingPitches } from "./pitch-queue";

type OutboundDraftPayload = {
  venueId?: string;
  message: GmailDraft;
};

type ApprovalListPagination = {
  limit?: number;
  offset?: number;
};

const APPROVAL_LIST_DEFAULT_LIMIT = 100;
const APPROVAL_LIST_MAX_LIMIT = 200;
const APPROVAL_RECONCILIATION_FINAL_OUTCOMES = [
  ApprovalReconciliationOutcome.external_effect_observed,
  ApprovalReconciliationOutcome.no_external_effect_observed
] as const;

export type ApprovalCreateSpec = {
  title: string;
  actionType: string;
  payload: Record<string, unknown>;
  opportunityId?: string | null;
  eventId?: string | null;
  sourceKey?: string | null;
  managerRecommendationId?: string | null;
  proposedBy?: string | null;
  status?: ApprovalStatus;
  actorOperatorId?: string | null;
};

type ApprovalTransactionClient = Pick<
  Prisma.TransactionClient,
  | "approvalRequest"
  | "personalGoogleConnection"
  | "integrationConnection"
  | "approvalReconciliation"
  | "auditEvent"
  | "bandEvent"
  | "bookingCampaign"
  | "bookingReply"
  | "bookingOpportunity"
  | "managerRecommendation"
>;

const approvalLogger = new Logger("ApprovalsService");

type EventLogisticsSource = NonNullable<
  ReturnType<typeof parseEventLogisticsApprovalSourceKey>
>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function prismaErrorCode(error: unknown) {
  return isRecord(error) && typeof error.code === "string"
    ? error.code
    : null;
}

function projectReconciliationReceipt(row: {
  id: string;
  outcome: ApprovalReconciliationOutcome;
  note: string;
  evidence: unknown;
  policyVersion: string;
  observedAt: Date;
  actorLabel: string | null;
  createdAt: Date;
}) {
  return {
    id: row.id,
    outcome: row.outcome,
    note: row.note,
    evidence: row.evidence,
    policyVersion: row.policyVersion,
    observedAt: row.observedAt,
    actorLabel: row.actorLabel,
    createdAt: row.createdAt
  };
}

function stableJson(value: unknown): string {
  const normalize = (current: unknown): unknown => {
    if (Array.isArray(current)) return current.map(normalize);
    if (!isRecord(current)) return current;
    return Object.fromEntries(
      Object.entries(current)
        .filter(([, child]) => child !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, normalize(child)])
    );
  };
  return JSON.stringify(normalize(value));
}

function approvalIntentPayload(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const executionFields = new Set([
    "dryRunPreview",
    "executionResult",
    "executionError",
    "executionFailedAt",
    "rejectionReason"
  ]);
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !executionFields.has(key))
  );
}

function approvalIntentMatches(
  row: {
    title: string;
    actionType: string;
    payload: unknown;
    opportunityId: string | null;
    eventId: string | null;
  },
  spec: ApprovalCreateSpec
) {
  return (
    row.title === spec.title &&
    row.actionType === spec.actionType &&
    row.opportunityId === (spec.opportunityId ?? null) &&
    row.eventId === (spec.eventId ?? null) &&
    stableJson(approvalIntentPayload(row.payload)) ===
      stableJson(approvalIntentPayload(spec.payload))
  );
}

/**
 * A copy of a campaign pitch payload with every campaign recipient's follow-up date removed.
 * Lets a repeat create match a legacy stored row that is itself still missing its dates.
 */
function withoutCampaignFollowUpDates(payload: unknown): unknown {
  if (!isRecord(payload) || !isRecord(payload.campaign) || !Array.isArray(payload.campaign.recipients)) return payload;
  return {
    ...payload,
    campaign: {
      ...payload.campaign,
      recipients: payload.campaign.recipients.map((row) => {
        if (!isRecord(row)) return row;
        const rest = { ...row };
        delete rest.followUpDueAt;
        return rest;
      })
    }
  };
}

/** The follow-up dates an existing approval already stores, so a repeat create with the same unfilled payload still matches. */
function storedFollowUpLookup(payload: unknown): CampaignFollowUpLookup | null {
  if (!isRecord(payload) || !isRecord(payload.campaign) || typeof payload.campaign.campaignId !== "string" ||
      !Array.isArray(payload.campaign.recipients)) {
    return null;
  }
  const recipients = new Map<string, string | null>();
  for (const row of payload.campaign.recipients) {
    if (isRecord(row) && typeof row.recipientId === "string") {
      recipients.set(row.recipientId, typeof row.followUpDueAt === "string" ? row.followUpDueAt : null);
    }
  }
  return { campaignId: payload.campaign.campaignId, defaultFollowUpDays: null, recipients };
}

type OutboundPayloadIssues = Parameters<typeof outboundPayloadIssueSummary>[0];

/**
 * A saved pitch that fails the payload schema: log the approval id and the
 * issue paths and codes only (never addresses or message text), and return a
 * readable 400 that names the problem and ends with "Nothing was sent."
 */
function invalidOutboundPayload(issues: OutboundPayloadIssues, approvalId: string | null | undefined, stage: string) {
  approvalLogger.warn(`Refused a saved pitch payload ${JSON.stringify({
    approvalId: approvalId ?? null,
    stage,
    issues: outboundPayloadIssueSummary(issues)
  })}`);
  return new BadRequestException(outboundPayloadInvalidMessage(issues));
}

async function checkReminderDates(tx: Prisma.TransactionClient, artistId: string, now: Date,
  followUp: NonNullable<ReturnType<typeof parseOutboundPayload>["followUp"]>, drafts: { message: { subject: string; body: string } }[]) {
  const campaign = await tx.bookingCampaign.findFirst({ where: { id: followUp.campaignId, artistId },
    select: { id: true, dateWindowStart: true, dateWindowEnd: true } });
  if (!campaign) throw new BadRequestException("Check the original campaign before approving.");
  await assertReminderCurrent(tx, artistId, now, campaign, followUp.calendar, drafts.map(draft => draft.message));
}

export function parseOutboundPayload(payload: unknown, approvalId?: string) {
  const p = outboundEmailBatchPayloadSchema.safeParse(payload);
  if (!p.success) {
    throw invalidOutboundPayload(p.error.issues, approvalId, "execute");
  }
  // The show forecast is internal and read-only; it never goes into a draft or a send.
  // SHOW_FORECAST_POLICY is read on every parse, so the guard follows the policy as it is now.
  if (!showForecastOutboundAllowed() && p.data.drafts.some((d) => showForecastTextLeaks(`${d.message.subject}\n${d.message.body}`).length)) {
    throw new BadRequestException("Forecasts are internal only and cannot go into a draft.");
  }
  const drafts: OutboundDraftPayload[] = p.data.drafts.map((d) => {
    const row: OutboundDraftPayload = { message: d.message };
    if (d.venueId !== undefined) {
      row.venueId = d.venueId;
    }
    return row;
  });
  return { drafts, campaign: p.data.campaign, followUp: p.data.followUp };
}

async function assertVenueOutreachCurrent(tx: Prisma.TransactionClient, row: ApprovalRequest) {
  if (!gmailAction(row) || !isRecord(row.payload) || row.payload.proposedInCommand !== true) return;
  const { drafts } = parseOutboundPayload(row.payload, row.id);
  const contacts = await tx.contact.findMany({
    where: { artistId: row.artistId, venueId: { in: drafts.flatMap(d => d.venueId ? [d.venueId] : []) } },
    select: { venueId: true, email: true }
  });
  for (const { venueId, message } of drafts) {
    const to = message.to.trim().toLowerCase();
    if (!venueContactEmailSchema.safeParse(to).success ||
        !contacts.some(c => c.venueId === venueId && c.email?.trim().toLowerCase() === to)) {
      throw new BadRequestException("A venue email has changed. Check Contacts and ask Duder for a new draft.");
    }
  }
}

function parseCalendarHolds(payload: unknown): CalendarHoldRequest[] {
  const p = calendarHoldBatchPayloadSchema.safeParse(payload);
  if (!p.success) {
    throw new BadRequestException(p.error.flatten());
  }
  return p.data.holds.map((h) => {
    const req: CalendarHoldRequest = {
      title: h.title,
      start: h.start,
      end: h.end
    };
    if (h.timeZone !== undefined) {
      req.timeZone = h.timeZone;
    }
    if (h.kind !== undefined) {
      req.kind = h.kind;
    }
    if (h.location !== undefined) req.location = h.location;
    if (h.description !== undefined) req.description = h.description;
    return req;
  });
}

function parseDriveFolder(payload: unknown): string {
  const p = driveEnsureFolderPayloadSchema.safeParse(payload);
  if (!p.success) {
    throw new BadRequestException(p.error.flatten());
  }
  return p.data.folderName;
}

function parseBookingReplyConfirmation(payload: unknown) {
  const p = bookingReplyConfirmPayloadSchema.safeParse(payload);
  if (!p.success) {
    throw new BadRequestException(p.error.flatten());
  }
  return p.data;
}

@Injectable()
export class ApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly registryResolver: AdapterRegistryResolver,
    private readonly storyboardQueue: StoryboardQueueService,
    @Optional()
    @Inject(SOCIAL_SERVICE)
    private readonly social?: SocialPublisherPort,
    @Optional() private readonly guardrails: OutreachGuardrailService = new OutreachGuardrailService(),
    @Optional() private readonly analytics?: AnalyticsService
  ) {
    this.execution = new ApprovalExecutionService(prisma, (artistId, id) => this.get(artistId, id),
      (snapshot, label, options) => this.runExecution(snapshot, label, options));
    this.decisions = new ApprovalDecisionService(prisma, this.execution,
      (tx, row, actor, input) => this.applyDecision(tx, row, actor, input),
      row => this.notifyDecision(row));
  }

  /** Counts a band's first draft that was saved with its approval. Call it after the save has committed. */
  recordFirstDraft(artistId: string, event: "first_social_draft" | "first_booking_draft", operatorId?: string | null) {
    this.analytics?.captureFor({ id: operatorId ?? artistId, devBypass: currentRequestIsDevBypass() }, artistId, event, {});
  }

  readonly execution: ApprovalExecutionService;
  readonly decisions: ApprovalDecisionService;

  private notifyDecision(row: ApprovalRequest) {
    if (row.actionType !== SHOW_PROMOTION_APPROVAL)
      this.notifyApproval(row.artistId, row.id, row.status === "rejected" ? "rejected" : "approved");
  }

  private notifyApproval(
    artistId: string,
    approvalId: string,
    event: "created" | "approved" | "rejected" | "executed" | "failed"
  ) {
    void this.storyboardQueue
      .enqueueApprovalNotify({ artistId, approvalId, event })
      .catch(() => undefined);
  }

  private async reconcileManagerRecommendation(
    tx: ApprovalTransactionClient,
    artistId: string,
    managerRecommendationId: string,
    actorLabel: string,
    actorOperatorId: string | null
  ) {
    const recommendation = await tx.managerRecommendation.findFirst({
      where: {
        id: managerRecommendationId,
        managerRun: { artistId }
      },
      select: { id: true, outcome: true, outcomeReason: true }
    });
    if (!recommendation) {
      throw new NotFoundException("Related record not found");
    }
    const approvals = await tx.approvalRequest.findMany({
      where: { artistId, managerRecommendationId },
      select: {
        id: true,
        eventId: true,
        sourceKey: true,
        actionType: true,
        status: true,
        executionAttemptedAt: true,
        payload: true,
        reconciliations: {
          where: {
            outcome: {
              in: [
                ApprovalReconciliationOutcome.external_effect_observed,
                ApprovalReconciliationOutcome.no_external_effect_observed
              ]
            }
          },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { outcome: true, createdAt: true }
        }
      }
    });
    if (approvals.length === 0) return;

    let outcome: ManagerRecommendationOutcome =
      ManagerRecommendationOutcome.accepted;
    let outcomeReason = "approval_prepared";
    const unresolvedApproval = approvals.find((row) => {
      const needsReconciliation =
        row.status === ApprovalStatus.failed ||
        (row.status === ApprovalStatus.approved &&
          Boolean(row.executionAttemptedAt));
      return (
        needsReconciliation &&
        !approvalReconciliationIsConclusive(row.reconciliations[0]?.outcome)
      );
    });
    const noExternalEffect = approvals.find(
      (row) =>
        row.reconciliations[0]?.outcome ===
        ApprovalReconciliationOutcome.no_external_effect_observed
    );
    const externalEffect = approvals.find(
      (row) =>
        row.reconciliations[0]?.outcome ===
        ApprovalReconciliationOutcome.external_effect_observed
    );
    if (externalEffect) {
      outcome = ManagerRecommendationOutcome.blocked;
      outcomeReason = "approval_reconciled_external_effect_needs_repair";
    } else if (unresolvedApproval) {
      outcome = ManagerRecommendationOutcome.blocked;
      outcomeReason =
        unresolvedApproval.status === ApprovalStatus.failed
          ? "approval_failed"
          : "approval_execution_unknown";
    } else if (noExternalEffect) {
      outcome = ManagerRecommendationOutcome.blocked;
      outcomeReason = "approval_reconciled_no_external_effect";
    } else if (
      approvals.some(
        (row) =>
          row.status === ApprovalStatus.rejected ||
          row.status === ApprovalStatus.expired
      )
    ) {
      outcome = ManagerRecommendationOutcome.dismissed;
      outcomeReason = "approval_rejected";
    } else if (approvals.every((row) => row.status === ApprovalStatus.executed)) {
      if (
        approvals.some(
          (row) =>
            eventLogisticsApprovalIsSimulated(row) ||
            socialPostBatchApprovalIsSimulated(row)
        )
      ) {
        outcome = ManagerRecommendationOutcome.blocked;
        outcomeReason = "approval_simulated";
      } else {
        outcome = ManagerRecommendationOutcome.completed;
        outcomeReason = "action_executed";
      }
    }

    if (
      recommendation.outcome === outcome &&
      recommendation.outcomeReason === outcomeReason
    ) {
      return;
    }

    await tx.managerRecommendation.update({
      where: { id: managerRecommendationId },
      data: { outcome, outcomeReason, outcomeAt: new Date() }
    });
    await tx.auditEvent.create({
      data: {
        artistId,
        aggregateType: "ManagerRecommendation",
        aggregateId: managerRecommendationId,
        action: "manager.recommendation_approval_reconciled",
        actorLabel,
        actorOperatorId,
        severity:
          outcome === ManagerRecommendationOutcome.blocked ||
          outcome === ManagerRecommendationOutcome.dismissed
            ? AuditSeverity.warning
            : AuditSeverity.info,
        metadata: {
          previousOutcome: recommendation.outcome,
          outcome,
          outcomeReason,
          approvalIds: approvals.map((row) => row.id),
          approvalStatuses: approvals.map((row) => row.status),
          reconciliationOutcomes: approvals.map(
            (row) => row.reconciliations[0]?.outcome ?? null
          )
        }
      }
    });
  }

  private async reconcileApprovalRecommendation(
    tx: ApprovalTransactionClient,
    artistId: string,
    approvalId: string,
    actorLabel: string,
    actorOperatorId: string | null
  ) {
    const approval = await tx.approvalRequest.findFirst({
      where: { id: approvalId, artistId },
      select: { managerRecommendationId: true }
    });
    if (approval?.managerRecommendationId) {
      await this.reconcileManagerRecommendation(
        tx,
        artistId,
        approval.managerRecommendationId,
        actorLabel,
        actorOperatorId
      );
    }
  }

  private async validateCreateRelations(
    tx: ApprovalTransactionClient,
    artistId: string,
    specs: ApprovalCreateSpec[]
  ) {
    const opportunityIds = [
      ...new Set(
        specs
          .map((spec) => spec.opportunityId)
          .filter((id): id is string => Boolean(id))
      )
    ];
    const eventIds = [
      ...new Set(
        specs
          .map((spec) => spec.eventId)
          .filter((id): id is string => Boolean(id))
      )
    ];
    const recommendationIds = [
      ...new Set(
        specs
          .map((spec) => spec.managerRecommendationId)
          .filter((id): id is string => Boolean(id))
      )
    ];
    const [opportunityCount, eventCount, recommendationCount] =
      await Promise.all([
        opportunityIds.length
          ? tx.bookingOpportunity.count({
              where: { artistId, id: { in: opportunityIds } }
            })
          : 0,
        eventIds.length
          ? tx.bandEvent.count({ where: { artistId, id: { in: eventIds } } })
          : 0,
        recommendationIds.length
          ? tx.managerRecommendation.count({
              where: {
                id: { in: recommendationIds },
                managerRun: { artistId }
              }
            })
          : 0
      ]);
    if (
      opportunityCount !== opportunityIds.length ||
      eventCount !== eventIds.length ||
      recommendationCount !== recommendationIds.length
    ) {
      throw new NotFoundException("Related record not found");
    }
  }

  /**
   * Every campaign pitch approval is stored with a follow-up date for each
   * campaign recipient. A missing date is filled in this transaction from the
   * recipient's own date, else now + the campaign's default follow-up days.
   * When the campaign or recipient cannot be found, the approval is refused
   * with a readable 400 instead of being stored invalid. Follow-up approvals
   * (a `followUp` block, recipientId only) are left alone.
   */
  private async normalizeCampaignFollowUps(
    tx: ApprovalTransactionClient,
    artistId: string,
    spec: ApprovalCreateSpec,
    now: Date
  ): Promise<{ spec: ApprovalCreateSpec; changes: CampaignFollowUpChange[] }> {
    if (!isCampaignOutboundActionType(spec.actionType)) return { spec, changes: [] };
    if (campaignFollowUpHasMalformedDate(spec.payload)) {
      approvalLogger.warn("Refused a campaign pitch approval with a malformed follow-up date " + JSON.stringify({
        actionType: spec.actionType
      }));
      throw new BadRequestException(campaignFollowUpMalformedMessage());
    }
    const needed = campaignFollowUpRepairNeeded(spec.payload);
    if (!needed) return { spec, changes: [] };
    const campaign = needed.campaignId
      ? await tx.bookingCampaign.findFirst({
          where: { id: needed.campaignId, artistId },
          select: {
            id: true,
            defaultFollowUpDays: true,
            recipients: {
              where: { id: { in: needed.recipientIds } },
              select: { id: true, followUpDueAt: true }
            }
          }
        })
      : null;
    const lookup: CampaignFollowUpLookup | null = campaign
      ? {
          campaignId: campaign.id,
          defaultFollowUpDays: campaign.defaultFollowUpDays,
          recipients: new Map(campaign.recipients.map((row) => [row.id, row.followUpDueAt]))
        }
      : null;
    const repair = repairCampaignFollowUpDueAt(spec.payload, lookup, now);
    if (repair.problems.length) {
      approvalLogger.warn(`Refused a campaign pitch approval missing follow-up dates ${JSON.stringify({
        actionType: spec.actionType,
        campaignFound: Boolean(campaign),
        problems: repair.problems.map((problem) => problem.code)
      })}`);
      throw new BadRequestException(campaignFollowUpUnresolvedMessage(repair.problems));
    }
    approvalLogger.warn(`Filled missing follow-up dates on a campaign pitch approval ${JSON.stringify({
      actionType: spec.actionType,
      filled: repair.changes.length
    })}`);
    return { spec: { ...spec, payload: repair.payload as Record<string, unknown> }, changes: repair.changes };
  }

  private async createManyWithClient(
    tx: ApprovalTransactionClient,
    artistId: string,
    specs: ApprovalCreateSpec[]
  ) {
    await this.validateCreateRelations(tx, artistId, specs);
    const rows: ApprovalRequest[] = [];
    const createdIds: string[] = [];
    const recommendationIds = new Set<string>();
    const now = new Date();

    for (const original of specs) {
      const { spec, changes: followUpChanges } = await this.normalizeCampaignFollowUps(tx, artistId, original, now);
      const data = {
        artistId,
        title: spec.title,
        actionType: spec.actionType,
        payload: spec.payload as object,
        opportunityId: spec.opportunityId ?? null,
        eventId: spec.eventId ?? null,
        sourceKey: spec.sourceKey ?? null,
        managerRecommendationId: spec.managerRecommendationId ?? null,
        proposedBy: spec.proposedBy ?? null,
        status: spec.status ?? ApprovalStatus.pending
      };
      let row;
      let created = true;
      if (spec.sourceKey) {
        const candidateId = randomUUID();
        row = await tx.approvalRequest.upsert({
          where: {
            artistId_sourceKey: { artistId, sourceKey: spec.sourceKey }
          },
          create: { id: candidateId, ...data },
          update: {}
        });
        created = row.id === candidateId;
        const sameIntent = approvalIntentMatches(row, spec) || (followUpChanges.length > 0 && approvalIntentMatches(row, {
          ...original,
          payload: repairCampaignFollowUpDueAt(original.payload, storedFollowUpLookup(row.payload), now).payload as Record<string, unknown>
        })) || (campaignFollowUpRepairNeeded(row.payload) !== null && approvalIntentMatches(
          { ...row, payload: withoutCampaignFollowUpDates(row.payload) },
          { ...original, payload: withoutCampaignFollowUpDates(original.payload) as Record<string, unknown> }
        ));
        if (!sameIntent) {
          throw new BadRequestException(
            "Approval source key is already used for different work"
          );
        }
        if (
          row.managerRecommendationId &&
          spec.managerRecommendationId &&
          row.managerRecommendationId !== spec.managerRecommendationId
        ) {
          throw new BadRequestException(
            "Approval is already linked to another recommendation"
          );
        }
        if (!row.managerRecommendationId && spec.managerRecommendationId) {
          const linked = await tx.approvalRequest.updateMany({
            where: {
              id: row.id,
              artistId,
              managerRecommendationId: null
            },
            data: { managerRecommendationId: spec.managerRecommendationId }
          });
          row = await tx.approvalRequest.findUniqueOrThrow({
            where: { id: row.id }
          });
          if (
            linked.count === 0 &&
            row.managerRecommendationId !== spec.managerRecommendationId
          ) {
            throw new BadRequestException(
              "Approval is already linked to another recommendation"
            );
          }
        }
      } else {
        row = await tx.approvalRequest.create({ data });
      }

      if (created) {
        createdIds.push(row.id);
        await tx.auditEvent.create({
          data: {
            artistId,
            severity: AuditSeverity.warning,
            aggregateType: "ApprovalRequest",
            aggregateId: row.id,
            action: "approval.created",
            actorLabel: spec.proposedBy ?? "system",
            actorOperatorId: spec.actorOperatorId ?? null,
            metadata: {
              title: row.title,
              actionType: row.actionType,
              ...(followUpChanges.length
                ? { followUpDueAtFilled: followUpChanges.map(({ recipientId, source }) => ({ recipientId, source })) }
                : {})
            }
          }
        });
      }
      if (row.managerRecommendationId) {
        recommendationIds.add(row.managerRecommendationId);
      }
      rows.push(await bindApproval(tx, row));
    }

    for (const managerRecommendationId of recommendationIds) {
      const spec = specs.find(
        (candidate) =>
          candidate.managerRecommendationId === managerRecommendationId
      );
      await this.reconcileManagerRecommendation(
        tx,
        artistId,
        managerRecommendationId,
        spec?.proposedBy ?? "system",
        spec?.actorOperatorId ?? null
      );
    }
    return { rows, createdIds };
  }

  async createMany(
    artistId: string,
    specs: ApprovalCreateSpec[],
    options?: {
      tx?: Prisma.TransactionClient;
      collectCreatedIds?: string[];
    }
  ) {
    if (specs.length === 0) return [];
    const result = options?.tx
      ? await this.createManyWithClient(options.tx, artistId, specs)
      : await this.prisma.client.$transaction((tx) =>
          this.createManyWithClient(tx, artistId, specs)
        );
    options?.collectCreatedIds?.push(...result.createdIds);
    if (!options?.tx) {
      this.notifyCreatedApprovals(artistId, result.createdIds);
    }
    return result.rows;
  }

  /** Call only after a caller-owned transaction commits, with collected new IDs. */
  notifyCreatedApprovals(artistId: string, approvalIds: string[]) {
    for (const approvalId of new Set(approvalIds)) {
      this.notifyApproval(artistId, approvalId, "created");
    }
  }

  private eventLogisticsSourceFor(
    approval: {
      sourceKey: string | null;
      eventId: string | null;
      actionType: string;
    }
  ): EventLogisticsSource | null {
    if (!approval.sourceKey) return null;
    const parsed = parseEventLogisticsApprovalSourceKey(approval.sourceKey);
    if (!parsed) {
      if (approval.sourceKey.startsWith(`${EVENT_LOGISTICS_POLICY_VERSION}:`)) {
        throw new BadRequestException("Event logistics approval is invalid");
      }
      return null;
    }
    const expectedAction =
      parsed.channel === "calendar"
        ? "calendar_hold_batch"
        : "drive_ensure_folder";
    if (
      approval.eventId !== parsed.eventId ||
      approval.actionType !== expectedAction
    ) {
      throw new BadRequestException("Event logistics approval context changed");
    }
    return parsed;
  }

  private async assertCurrentEventLogistics(
    artistId: string,
    source: EventLogisticsSource
  ) {
    const event = await this.prisma.client.bandEvent.findFirst({
      where: { id: source.eventId, artistId },
      include: eventLogisticsCalendarInclude
    });
    if (
      !event ||
      event.type !== "gig" ||
      event.status !== "confirmed" ||
      eventLogisticsFingerprint(event, source.channel) !== source.eventFingerprint
    ) {
      throw new BadRequestException(
        "Event logistics changed; prepare a new approval"
      );
    }
    const linkedValue = source.channel === "calendar" ? event.calendarEventId : event.driveFolderUrl;
    if (linkedValue && !await this.isReplaceableEventLogisticsSimulation(this.prisma.client, artistId, source, linkedValue)) {
      throw new BadRequestException("Event logistics are already linked");
    }
    return event;
  }

  private async isReplaceableEventLogisticsSimulation(
    client: Pick<ApprovalTransactionClient, "approvalRequest">,
    artistId: string,
    source: EventLogisticsSource,
    linkedValue: string
  ) {
    const approvals = await client.approvalRequest.findMany({
      where: { artistId, eventId: source.eventId, status: ApprovalStatus.executed },
      select: { id: true, eventId: true, sourceKey: true, actionType: true, status: true, payload: true }
    });
    return approvals.some((approval) => {
      const priorSource = parseEventLogisticsApprovalSourceKey(approval.sourceKey);
      return priorSource?.channel === source.channel && eventLogisticsSimulatedLinkedValue(approval) === linkedValue;
    });
  }

  private async finalizeSimpleExecution(
    artistId: string,
    approvalId: string,
    status: "executed" | "failed",
    payload: object,
    actorLabel: string,
    actorOperatorId: string | null,
    failureState: "unknown" | "failed" = "unknown"
  ) {
    return this.prisma.client.$transaction(async (tx) => {
      const approval = await tx.approvalRequest.update({
        where: { id: approvalId, artistId },
        data: { status, payload, executionState: status === "executed" ? "confirmed" : failureState }
      });
      await this.reconcileApprovalRecommendation(
        tx,
        artistId,
        approvalId,
        actorLabel,
        actorOperatorId
      );
      return approval;
    });
  }

  private async finalizeEventLogisticsExecution(
    artistId: string,
    approvalId: string,
    source: EventLogisticsSource,
    linkedValue: string,
    payload: object,
    actorLabel: string,
    actorOperatorId: string | null
  ) {
    return this.prisma.client.$transaction(async (tx) => {
      const event = await tx.bandEvent.findFirst({
        where: { id: source.eventId, artistId },
        include: eventLogisticsCalendarInclude
      });
      if (
        !event ||
        event.type !== "gig" ||
        event.status !== "confirmed" ||
        eventLogisticsFingerprint(event, source.channel) !== source.eventFingerprint
      ) {
        throw new BadRequestException(
          "Event logistics changed during execution; review the provider result"
        );
      }
      const priorLinkedValue = source.channel === "calendar" ? event.calendarEventId : event.driveFolderUrl;
      if (priorLinkedValue && !await this.isReplaceableEventLogisticsSimulation(tx, artistId, source, priorLinkedValue)) {
        throw new BadRequestException(
          "Event logistics were linked during execution; review the provider result"
        );
      }
      const changed = await tx.bandEvent.updateMany({
        where: {
          id: event.id,
          artistId,
          type: "gig",
          status: "confirmed",
          title: event.title,
          startsAt: event.startsAt,
          endsAt: event.endsAt,
          timezone: event.timezone,
          ...(source.channel === "calendar"
            ? { calendarEventId: priorLinkedValue }
            : { driveFolderUrl: priorLinkedValue })
        },
        data:
          source.channel === "calendar"
            ? { calendarEventId: linkedValue }
            : { driveFolderUrl: linkedValue }
      });
      if (changed.count !== 1) {
        throw new BadRequestException(
          "Event logistics changed during execution; review the provider result"
        );
      }
      const approval = await tx.approvalRequest.update({
        where: { id: approvalId, artistId },
        data: { status: ApprovalStatus.executed, executionState: "confirmed", payload }
      });
      await tx.auditEvent.create({
        data: {
          artistId,
          aggregateType: "BandEvent",
          aggregateId: event.id,
          action:
            source.channel === "calendar"
              ? "event.calendar_linked"
              : "event.drive_folder_linked",
          actorLabel,
          actorOperatorId,
          metadata: {
            approvalId,
            policyVersion: source.policyVersion,
            sourceKey: approval.sourceKey,
            providerReference: linkedValue
          }
        }
      });
      await this.reconcileApprovalRecommendation(
        tx,
        artistId,
        approvalId,
        actorLabel,
        actorOperatorId
      );
      return approval;
    });
  }

  private async finalizeCampaignDrafts(
    artistId: string,
    approvalId: string,
    nextPayload: object,
    actorLabel: string,
    actorOperatorId: string | null,
    campaign: {
      campaignId: string;
      recipients: { recipientId: string; followUpDueAt: string }[];
    } | undefined,
    createdDrafts: { draftId: string; messageId?: string; threadId?: string }[] = []
  ) {
    return this.prisma.client.$transaction(async (tx) => {
      if (campaign) {
        const bookingCampaign = await tx.bookingCampaign.findFirst({
          where: {
            id: campaign.campaignId,
            artistId,
            approvalRequestId: approvalId
          }
        });
        if (!bookingCampaign) {
          throw new BadRequestException("Campaign approval context not found");
        }
        const ids = campaign.recipients.map((recipient) => recipient.recipientId);
        if (new Set(ids).size !== ids.length) {
          throw new BadRequestException("Campaign approval contains duplicate recipients");
        }
        const recipients = await tx.bookingCampaignRecipient.findMany({
          where: {
            id: { in: ids },
            campaignId: campaign.campaignId,
            status: BookingCampaignRecipientStatus.approval_requested
          },
          include: { prospect: true }
        });
        if (recipients.length !== ids.length) {
          throw new BadRequestException("Campaign recipients are not ready for draft execution");
        }
        const byId = new Map(recipients.map((recipient) => [recipient.id, recipient]));
        for (const [index, spec] of campaign.recipients.entries()) {
          const recipient = byId.get(spec.recipientId)!;
          const dueAt = new Date(spec.followUpDueAt);
          if (Number.isNaN(dueAt.getTime())) {
            throw new BadRequestException("Campaign follow-up date is invalid");
          }
          const task = await tx.task.create({
            data: {
              artistId,
              opportunityId: recipient.opportunityId,
              title: `Follow up with ${recipient.prospect.name}`,
              ownerLabel: "Booking campaign",
              dueAt
            }
          });
          await tx.auditEvent.create({
            data: {
              artistId,
              aggregateType: "Task",
              aggregateId: task.id,
              action: "task.created",
              actorLabel,
              actorOperatorId,
              metadata: {
                title: task.title,
                campaignId: campaign.campaignId,
                campaignRecipientId: recipient.id
              }
            }
          });
          await tx.bookingCampaignRecipient.update({
            where: { id: recipient.id },
            data: {
              status: BookingCampaignRecipientStatus.drafted,
              followUpDueAt: dueAt,
              followUpTaskId: task.id
            }
          });
          const created = createdDrafts[index];
          if (created) await tx.bookingCampaignDelivery.update({
            where: { artistId, approvalId_recipientId: { approvalId, recipientId: recipient.id } },
            data: { status: BookingCampaignDeliveryStatus.drafted, providerDraftId: created.draftId, providerMessageId: created.messageId ?? null, providerThreadId: created.threadId ?? null }
          });
        }
        await tx.auditEvent.create({
          data: {
            artistId,
            aggregateType: "BookingCampaign",
            aggregateId: campaign.campaignId,
            action: "booking_campaign.drafts_created",
            metadata: { approvalId, recipientCount: recipients.length }
          }
        });
      }
      const approval = await tx.approvalRequest.update({
        where: { id: approvalId, artistId },
        data: {
          status: ApprovalStatus.executed, executionState: "confirmed",
          payload: nextPayload
        }
      });
      await this.reconcileApprovalRecommendation(
        tx,
        artistId,
        approvalId,
        actorLabel,
        actorOperatorId
      );
      return approval;
    });
  }

  private async finalizeCampaignSends(
    artistId: string,
    approvalId: string,
    nextPayload: object,
    actorLabel: string,
    actorOperatorId: string | null,
    campaign: { campaignId: string; recipients: { recipientId: string; followUpDueAt: string }[] } | undefined,
    results: { recipientId: string; status: "sent" | "failed" | "unknown"; messageId?: string; threadId?: string; error?: string }[]
  ) {
    return this.prisma.client.$transaction(async (tx) => {
      if (!campaign) throw new BadRequestException("Campaign send approval context not found");
      const ids = campaign.recipients.map((row) => row.recipientId);
      const recipients = await tx.bookingCampaignRecipient.findMany({
        where: { id: { in: ids }, campaignId: campaign.campaignId, status: BookingCampaignRecipientStatus.approval_requested },
        include: { prospect: true }
      });
      if (recipients.length !== ids.length) throw new BadRequestException("Campaign recipients are not ready for sending");
      const byId = new Map(recipients.map((recipient) => [recipient.id, recipient]));
      const dueById = new Map(campaign.recipients.map((row) => [row.recipientId, new Date(row.followUpDueAt)]));
      for (const result of results) {
        await tx.bookingCampaignDelivery.update({ where: { artistId, approvalId_recipientId: { approvalId, recipientId: result.recipientId } }, data: {
          status: result.status === "sent" ? BookingCampaignDeliveryStatus.sent : result.status === "unknown" ? BookingCampaignDeliveryStatus.unknown : BookingCampaignDeliveryStatus.failed,
          providerMessageId: result.messageId ?? null, providerThreadId: result.threadId ?? null, error: result.error ?? null, sentAt: result.status === "sent" ? new Date() : null
        }});
        if (result.status !== "sent") continue;
        const recipient = byId.get(result.recipientId)!;
        const dueAt = dueById.get(result.recipientId)!;
        const task = await tx.task.create({ data: { artistId, opportunityId: recipient.opportunityId, title: `Follow up with ${recipient.prospect.name}`, ownerLabel: "Booking campaign", dueAt } });
        await tx.bookingCampaignRecipient.update({ where: { id: recipient.id }, data: { status: BookingCampaignRecipientStatus.sent, followUpDueAt: dueAt, followUpTaskId: task.id } });
        await tx.auditEvent.create({ data: { artistId, aggregateType: "Task", aggregateId: task.id, action: "task.created", actorLabel, actorOperatorId, metadata: { title: task.title, campaignId: campaign.campaignId, campaignRecipientId: recipient.id } } });
        await applyStageSignal(tx, artistId, recipient.opportunityId ?? recipient.prospect.opportunityId, "pitch_sent",
          { actorLabel, actorOperatorId }, { approvalId, campaignRecipientId: recipient.id });
      }
      const failed = results.some((result) => result.status !== "sent");
      await tx.auditEvent.create({ data: { artistId, aggregateType: "BookingCampaign", aggregateId: campaign.campaignId, action: failed ? "booking_campaign.send_partially_failed" : "booking_campaign.sent", actorLabel, actorOperatorId, metadata: { approvalId, sentCount: results.filter((result) => result.status === "sent").length, failedCount: results.filter((result) => result.status !== "sent").length } } });
      const approval = await tx.approvalRequest.update({ where: { id: approvalId, artistId }, data: { status: failed ? ApprovalStatus.failed : ApprovalStatus.executed, executionState: failed ? results.some(r => r.status === "unknown") ? "unknown" : "failed" : "confirmed", payload: nextPayload } });
      await this.reconcileApprovalRecommendation(tx, artistId, approvalId, actorLabel, actorOperatorId);
      return approval;
    });
  }

  private async finalizeFollowUps(
    artistId: string,
    approvalId: string,
    nextPayload: object,
    actorLabel: string,
    actorOperatorId: string | null,
    followUp: NonNullable<OutboundEmailBatchPayload["followUp"]>,
    results: { recipientId: string; status: "sent" | "drafted" | "failed" | "unknown"; messageId?: string; threadId?: string; draftId?: string; error?: string }[]
  ) {
    return this.prisma.client.$transaction(async (tx) => {
      const completedAt = new Date();
      // The provider call ran outside the claim transaction. Read any pause or
      // stop recorded during that call before replacing the linked reminder.
      const ids = followUp.recipients.map(row => row.recipientId);
      await lockBookingRecipients(tx, artistId, ids);
      const [recipients, artist] = await Promise.all([
        tx.bookingCampaignRecipient.findMany({
          where: { id: { in: ids }, campaignId: followUp.campaignId, campaign: { artistId } },
          include: { prospect: { select: { name: true, opportunityId: true } } }
        }),
        tx.artist.findUnique({
          where: { id: artistId },
          select: { followUpFirstDays: true, followUpSecondDays: true }
        })
      ]);
      const byId = new Map(recipients.map((recipient) => [recipient.id, recipient]));
      const cadence = parseBookingFollowUpCadence({
        firstDays: artist?.followUpFirstDays,
        secondDays: artist?.followUpSecondDays
      });
      const cadenceDue = followUp.scheduledPitchSentAt
        ? followUp.step === 1 ? scheduledCampaignFollowUpDueAt(2, new Date(followUp.scheduledPitchSentAt), cadence) : null
        : nextFollowUpDueAt(followUp.step, completedAt, bookingFollowUpCadenceDays(cadence));
      for (const result of results) {
        const ok = result.status === "sent" || result.status === "drafted";
        await tx.bookingCampaignDelivery.update({
          where: { artistId, approvalId_recipientId: { approvalId, recipientId: result.recipientId } },
          data: {
            status: result.status === "sent" ? BookingCampaignDeliveryStatus.sent
              : result.status === "drafted" ? BookingCampaignDeliveryStatus.drafted
              : result.status === "unknown" ? BookingCampaignDeliveryStatus.unknown : BookingCampaignDeliveryStatus.failed,
            providerMessageId: result.messageId ?? null,
            providerThreadId: result.threadId ?? null,
            providerDraftId: result.draftId ?? null,
            error: result.error ?? null,
            sentAt: result.status === "sent" ? completedAt : null
          }
        });
        const recipient = byId.get(result.recipientId);
        if (!ok && recipient && result.status === "unknown") {
          // The provider result is unknown, so the follow-up may have gone out. The recipient keeps its
          // follow-up count, but its delivery is unconfirmed, which stops every later prepare and execute
          // until a person looks. Put that on their task list.
          await tx.task.upsert({
            where: { artistId_sourceKey: { artistId, sourceKey: `follow_up_unconfirmed:${approvalId}:${recipient.id}` } },
            update: {},
            create: {
              artistId, opportunityId: recipient.opportunityId, ownerLabel: "Booking campaign",
              title: `Check whether the follow-up to ${recipient.prospect.name} went out`,
              sourceKey: `follow_up_unconfirmed:${approvalId}:${recipient.id}`
            }
          });
        }
        if (!ok || !recipient) continue;
        if (recipient.followUpTaskId) {
          await tx.task.updateMany({ where: { id: recipient.followUpTaskId, artistId, status: { not: "done" } }, data: { status: "done" } });
        }
        const stopped = !recipient.followUpDueAt || (recipient.status !== BookingCampaignRecipientStatus.sent &&
          recipient.status !== BookingCampaignRecipientStatus.drafted);
        const nextDue = stopped ? null : cadenceDue;
        const task = nextDue ? await tx.task.create({ data: {
          artistId, opportunityId: recipient.opportunityId, title: `Last follow-up with ${recipient.prospect.name}`,
          ownerLabel: "Booking campaign", dueAt: nextDue
        } }) : null;
        const changed = await tx.bookingCampaignRecipient.updateMany({
          where: { id: recipient.id, followUpCount: followUp.step - 1 },
          data: { followUpCount: followUp.step, lastFollowUpAt: completedAt, followUpDueAt: nextDue, followUpTaskId: task?.id ?? null }
        });
        if (changed.count !== 1) throw new ConflictException("Follow-up changed while it was being recorded");
        if (result.status === "sent") {
          await applyStageSignal(tx, artistId, recipient.opportunityId ?? recipient.prospect.opportunityId, "pitch_sent",
            { actorLabel, actorOperatorId }, { approvalId, campaignRecipientId: recipient.id });
        }
      }
      const okCount = results.filter((result) => result.status === "sent" || result.status === "drafted").length;
      const failed = okCount !== results.length;
      await tx.auditEvent.create({ data: {
        artistId, aggregateType: "BookingCampaign", aggregateId: followUp.campaignId,
        action: failed ? "booking_campaign.follow_up_partially_failed" : "booking_campaign.follow_up_completed",
        actorLabel, actorOperatorId,
        metadata: { approvalId, step: followUp.step, completedCount: okCount, failedCount: results.length - okCount }
      } });
      const approval = await tx.approvalRequest.update({
        where: { id: approvalId, artistId },
        data: { status: failed ? ApprovalStatus.failed : ApprovalStatus.executed, executionState: failed ? results.some(r => r.status === "unknown") ? "unknown" : "failed" : "confirmed", payload: nextPayload }
      });
      await this.reconcileApprovalRecommendation(tx, artistId, approvalId, actorLabel, actorOperatorId);
      return approval;
    });
  }

  private async finalizeBookingReplyConfirmation(
    artistId: string,
    approvalId: string,
    replyId: string,
    opportunityId: string,
    basePayload: Record<string, unknown>,
    actorLabel: string,
    actorOperatorId: string | null
  ) {
    return this.prisma.client.$transaction(async (tx) => {
      const reply = await tx.bookingReply.findFirst({
        where: { id: replyId, artistId },
        select: { id: true, termsAppliedAt: true, opportunityId: true, receivedAt: true, intent: true }
      });
      if (!reply) {
        throw new NotFoundException("Reply not found");
      }
      if (reply.opportunityId !== opportunityId) {
        throw new BadRequestException("Reply is no longer linked to that opportunity");
      }
      if (!reply.termsAppliedAt) {
        throw new BadRequestException("Apply terms before confirming the booking");
      }
      await assertBookingReplyCanAdvance(tx, artistId, reply);

      const opportunity = await tx.bookingOpportunity.findFirst({
        where: { id: opportunityId, artistId },
        include: { venue: true }
      });
      if (!opportunity) {
        throw new NotFoundException("Booking opportunity not found");
      }
      if (opportunity.stage === BookingStage.closed) {
        throw new BadRequestException("Cannot confirm a closed opportunity");
      }

      const previouslyConfirmed = opportunity.stage === BookingStage.confirmed;
      const existingEvent = await tx.bandEvent.findFirst({ where: { artistId, opportunityId } });
      const day = (existingEvent && eventLocalDate(existingEvent)) ?? (opportunity.targetDate && dateOnly(opportunity.targetDate));
      if ((!previouslyConfirmed || existingEvent?.status === "draft" || existingEvent?.status === "hold") && day) {
        if (!previouslyConfirmed) await assertVenueHoldCanConfirm(tx, artistId, opportunity, day);
        await assertShowDateReviewed(tx, artistId, { date: day, excludeOpportunityId: opportunity.id });
      }
      const updatedOpportunity = previouslyConfirmed
        ? opportunity
        : await tx.bookingOpportunity.update({
            where: { id: opportunity.id },
            data: { stage: BookingStage.confirmed },
            include: { venue: true }
          });

      const event = await tx.bandEvent.upsert({
        where: { opportunityId: updatedOpportunity.id, artistId },
        create: {
          artistId,
          opportunityId: updatedOpportunity.id,
          venueId: updatedOpportunity.venueId,
          type: "gig",
          status: "confirmed",
          title: updatedOpportunity.title,
          startsAt: updatedOpportunity.targetDate,
          locationName: updatedOpportunity.venue?.name ?? null
        },
        // Operations may have recorded a precise show time after the booking was confirmed.
        update: previouslyConfirmed ? { status: "confirmed" } : {
          status: "confirmed",
          venueId: updatedOpportunity.venueId,
          title: updatedOpportunity.title,
          startsAt: existingEvent?.startsAt ?? updatedOpportunity.targetDate,
          locationName: updatedOpportunity.venue?.name ?? null
        }
      });
      if (!previouslyConfirmed || existingEvent?.status !== "confirmed") {
        await queueShowCalendarApproval(tx, this, artistId, event, { actorLabel, actorOperatorId });
      }

      const executionResult = {
        at: new Date().toISOString(),
        opportunityId: updatedOpportunity.id,
        eventId: event.id,
        replyId,
        wasAlreadyConfirmed: previouslyConfirmed
      };

      if (!previouslyConfirmed) {
        await tx.auditEvent.create({
          data: {
            artistId,
            severity: AuditSeverity.info,
            aggregateType: "BookingOpportunity",
            aggregateId: updatedOpportunity.id,
            action: "booking.stage_changed",
            actorLabel,
            actorOperatorId,
            metadata: { from: opportunity.stage, to: BookingStage.confirmed }
          }
        });
      }

      const approval = await tx.approvalRequest.update({
        where: { id: approvalId, artistId },
        data: {
          status: ApprovalStatus.executed, executionState: "confirmed",
          payload: {
            ...basePayload,
            executionResult
          } as object
        }
      });

      await tx.auditEvent.create({
        data: {
          artistId,
          severity: AuditSeverity.info,
          aggregateType: "BookingReply",
          aggregateId: reply.id,
          action: "booking_reply.confirmed",
          actorLabel,
          actorOperatorId,
          metadata: executionResult
        }
      });

      await this.reconcileApprovalRecommendation(
        tx,
        artistId,
        approvalId,
        actorLabel,
        actorOperatorId
      );

      return approval;
    }, { isolationLevel: "Serializable" });
  }

  private approvalPagination(input: ApprovalListPagination = {}) {
    const limit = Number.isInteger(input.limit as number)
      ? (input.limit as number)
      : APPROVAL_LIST_DEFAULT_LIMIT;
    const offset = Number.isInteger(input.offset as number)
      ? (input.offset as number)
      : 0;
    return {
      take: Math.min(APPROVAL_LIST_MAX_LIMIT, Math.max(1, limit)),
      skip: Math.max(0, offset)
    };
  }

  private async workQueueCounts(
    artistId: string,
    observedAt: Date,
    excludeSocialPostBatch = false
  ) {
    const socialVisibility =
      excludeSocialPostBatch
        ? { actionType: { not: "social_post_batch" as const } }
        : {};
    const executableActionTypes = excludeSocialPostBatch
      ? APPROVAL_EXECUTABLE_ACTION_TYPES.filter(
          (actionType) => actionType !== "social_post_batch"
        )
      : [...APPROVAL_EXECUTABLE_ACTION_TYPES];
    const leaseWindowStart = new Date(
      observedAt.getTime() - APPROVAL_EXECUTION_LEASE_MS
    );
    const finalOutcomes = APPROVAL_RECONCILIATION_FINAL_OUTCOMES;
    const terminalReconciliation = {
      reconciliations: {
        some: {
          outcome: { in: [...finalOutcomes] },
          artistId
        }
      }
    };
    const nonTerminalReconciliation = {
      reconciliations: {
        none: {
          outcome: { in: [...finalOutcomes] },
          artistId
        }
      }
    };

    const [
      pendingDecisionCount,
      readyToExecuteCount,
      executionInProgressCount,
      needsReconciliationCount,
      reconciledCount,
      approvedNotExecutableCount
    ] = await Promise.all([
      this.prisma.client.approvalRequest.count({
        where: {
          artistId,
          status: { in: [ApprovalStatus.proposed, ApprovalStatus.pending] },
          ...socialVisibility
        }
      }),
      this.prisma.client.approvalRequest.count({
        where: {
          artistId,
          status: ApprovalStatus.approved,
          actionType: { in: [...executableActionTypes] },
          executionAttemptedAt: null
        }
      }),
      this.prisma.client.approvalRequest.count({
        where: {
          artistId,
          status: ApprovalStatus.approved,
          executionAttemptedAt: { gt: leaseWindowStart },
          ...socialVisibility
        }
      }),
      this.prisma.client.approvalRequest.count({
        where: {
          artistId,
          ...socialVisibility,
          OR: [
            {
              status: ApprovalStatus.failed,
              ...nonTerminalReconciliation
            },
            {
              status: ApprovalStatus.approved,
              executionAttemptedAt: { lte: leaseWindowStart },
              ...nonTerminalReconciliation
            }
          ]
        }
      }),
      this.prisma.client.approvalRequest.count({
        where: {
          artistId,
          status: { in: [ApprovalStatus.approved, ApprovalStatus.failed] },
          ...socialVisibility,
          ...terminalReconciliation
        }
      }),
      this.prisma.client.approvalRequest.count({
        where: {
          artistId,
          status: ApprovalStatus.approved,
          executionAttemptedAt: null,
          actionType: { notIn: [...APPROVAL_EXECUTABLE_ACTION_TYPES] }
        }
      })
    ]);

    return {
      pendingDecision: pendingDecisionCount,
      readyToExecute: readyToExecuteCount,
      executionInProgress: executionInProgressCount,
      needsReconciliation: needsReconciliationCount,
      reconciled: reconciledCount,
      approvedNotExecutable: approvedNotExecutableCount,
      attentionTotal:
        pendingDecisionCount +
        readyToExecuteCount +
        needsReconciliationCount
    };
  }

  list(artistId: string, status?: ApprovalStatus, pagination: ApprovalListPagination = {}) {
    const queryWindow = this.approvalPagination(pagination);
    return this.prisma.client.approvalRequest.findMany({
      where: {
        artistId,
        ...(status ? { status } : {})
      },
      orderBy: { createdAt: "desc" },
      ...queryWindow
    }).then(rows => Promise.all(rows.map(row => bindApproval(this.prisma.client, row))));
  }

  async workQueue(
    artistId: string,
    canMutate: boolean,
    pagination: ApprovalListPagination = {},
    isOwner = false
  ) {
    const observedAt = new Date();
    const excludeSocialPostBatch = canMutate && !isOwner;
    const operatorCapabilities = {
      canDecide: canMutate,
      canExecute: canMutate,
      canReconcile: canMutate
    };
    const socialCapabilities = {
      canDecide: canMutate && isOwner,
      canExecute: canMutate && isOwner,
      canReconcile: canMutate && isOwner
    };
    const queryWindow = this.approvalPagination(pagination);
    const completeCounts = await this.workQueueCounts(
      artistId,
      observedAt,
      excludeSocialPostBatch
    );
    const capabilities =
      isOwner || !canMutate
        ? operatorCapabilities
        : {
            canDecide: completeCounts.pendingDecision > 0,
            canExecute: completeCounts.readyToExecute > 0 || completeCounts.pendingDecision > 0,
            canReconcile: completeCounts.needsReconciliation > 0
          };
    const socialVisibility = excludeSocialPostBatch
      ? { actionType: { not: "social_post_batch" as const } }
      : {};
    const terminalReconciliation = {
      reconciliations: {
        some: {
          outcome: { in: [...APPROVAL_RECONCILIATION_FINAL_OUTCOMES] },
          artistId
        }
      }
    };
    const queueQuery = {
      where: {
        artistId,
        status: { in: [...APPROVAL_LIFECYCLE_RELEVANT_STATUSES] },
        ...socialVisibility,
        // Reconciled receipts stay out of this window so older closed checks
        // cannot push a still-waiting pitch off the first page.
        reconciliations: {
          none: {
            outcome: { in: [...APPROVAL_RECONCILIATION_FINAL_OUTCOMES] },
            artistId
          }
        }
      },
      include: {
        bookingCampaign: {
          select: { id: true, artistId: true }
        },
        campaignDeliveries: {
          where: { artistId },
          select: { status: true }
        },
        reconciliations: {
          where: { artistId },
          orderBy: { createdAt: "desc" },
          take: 20,
          select: {
            id: true,
            outcome: true,
            resolutionKey: true,
            note: true,
            evidence: true,
            idempotencyKey: true,
            policyVersion: true,
            observedAt: true,
            actorLabel: true,
            actorOperatorId: true,
            createdAt: true
          }
        }
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    } satisfies Prisma.ApprovalRequestFindManyArgs;
    const [attentionRows, reconciledRows] = await Promise.all([
      this.prisma.client.approvalRequest.findMany({ ...queueQuery, ...queryWindow }),
      this.prisma.client.approvalRequest.findMany({
        ...queueQuery,
        where: {
          artistId,
          status: { in: [ApprovalStatus.approved, ApprovalStatus.failed] },
          ...socialVisibility,
          ...terminalReconciliation
        },
        ...queryWindow
      })
    ]);
    const rows = [...attentionRows, ...reconciledRows];
    await Promise.all(rows.map(row => bindApproval(this.prisma.client, row)));
    const projectRows = (results: typeof rows) => results.flatMap((row) => {
      const item = projectApprovalLifecycleItem(
        row,
        row.actionType === "social_post_batch"
          ? socialCapabilities
          : operatorCapabilities,
        observedAt
      );
      return item ? [item] : [];
    });
    const {
      pendingDecision,
      readyToExecute,
      executionInProgress,
      needsReconciliation,
      reconciled,
      approvedNotExecutable
    } = partitionApprovalLifecycle(projectRows(rows), observedAt);
    const rankedPending = await rankPendingPitches(this.prisma.client, artistId, pendingDecision, observedAt, async (ids) => {
      const replacements = await this.prisma.client.approvalRequest.findMany({
        ...queueQuery,
        where: { ...queueQuery.where, id: { in: ids }, status: { in: [ApprovalStatus.proposed, ApprovalStatus.pending] } }
      });
      return projectRows(await Promise.all(replacements.map(row => bindApproval(this.prisma.client, row))));
    });
    return {
      policyVersion: APPROVAL_LIFECYCLE_POLICY_VERSION,
      observedAt: observedAt.toISOString(),
      capabilities,
      counts: completeCounts,
      pendingDecision: rankedPending,
      readyToExecute,
      executionInProgress,
      needsReconciliation,
      reconciled,
      approvedNotExecutable
    };
  }

  pending(artistId: string, pagination: ApprovalListPagination = {}) {
    const queryWindow = this.approvalPagination(pagination);
    return this.prisma.client.approvalRequest.findMany({
      where: {
        artistId,
        status: { in: [ApprovalStatus.proposed, ApprovalStatus.pending] }
      },
      orderBy: { createdAt: "asc" },
      ...queryWindow
    }).then(rows => Promise.all(rows.map(row => bindApproval(this.prisma.client, row))));
  }

  /** Approved items that can still be executed */
  async readyToExecute(
    artistId: string,
    pagination: ApprovalListPagination = {}
  ) {
    const queryWindow = this.approvalPagination(pagination);
    const rows = await this.prisma.client.approvalRequest.findMany({
      where: {
        artistId,
        status: ApprovalStatus.approved,
        actionType: { in: [...APPROVAL_EXECUTABLE_ACTION_TYPES] },
        executionAttemptedAt: null
      },
      orderBy: { approvedAt: "asc" },
      ...queryWindow
    });
    return Promise.all(rows.map(row => bindApproval(this.prisma.client, row)));
  }

  async get(artistId: string, id: string) {
    const row = await this.prisma.client.approvalRequest.findFirst({
      where: { id, artistId }
    });
    if (!row) {
      throw new NotFoundException("Approval not found");
    }
    return bindApproval(this.prisma.client, row);
  }

  async reconciliations(
    artistId: string,
    approvalId: string,
    canMutate: boolean,
    isOwner = false
  ) {
    const approval = await this.prisma.client.approvalRequest.findFirst({
      where: { id: approvalId, artistId },
      select: { id: true, status: true, executionAttemptedAt: true, actionType: true }
    });
    if (!approval) throw new NotFoundException("Approval not found");
    const [rows, terminal] = await Promise.all([
      this.prisma.client.approvalReconciliation.findMany({
        where: { artistId, approvalId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 50
      }),
      this.prisma.client.approvalReconciliation.findFirst({
        where: {
          artistId,
          approvalId,
          outcome: {
            in: [
              ApprovalReconciliationOutcome.external_effect_observed,
              ApprovalReconciliationOutcome.no_external_effect_observed
            ]
          }
        },
        orderBy: { createdAt: "desc" }
      })
    ]);
    const executionLeaseActive = approvalExecutionLeaseIsActive(approval);
    const needsReconciliation =
      approval.status === ApprovalStatus.failed ||
      (approval.status === ApprovalStatus.approved &&
        Boolean(approval.executionAttemptedAt));
    return {
      policyVersion: APPROVAL_RECONCILIATION_POLICY_VERSION,
      approvalId,
      resolved: Boolean(terminal),
      resolutionOutcome: terminal?.outcome ?? null,
      capabilities: {
        canReconcile:
          canMutate &&
          needsReconciliation &&
          !executionLeaseActive &&
          !terminal &&
          (approval.actionType !== "social_post_batch" || isOwner),
        canRetry: false as const
      },
      receipts: rows.map(projectReconciliationReceipt)
    };
  }

  private async recordReconciliationOnce(
    artistId: string,
    approvalId: string,
    input: ApprovalReconciliationInput,
    actorLabel: string,
    actorOperatorId: string
  ) {
    return this.prisma.client.$transaction(
      async (tx) => {
        const approval = await tx.approvalRequest.findFirst({
          where: { id: approvalId, artistId },
          select: {
            id: true,
            status: true,
            actionType: true,
            payload: true,
            executionAttemptedAt: true,
            managerRecommendationId: true,
            campaignDeliveries: {
              where: { artistId },
              select: {
                status: true,
                providerDraftId: true,
                providerMessageId: true,
                providerThreadId: true
              }
            },
            reconciliations: {
              where: {
                outcome: {
                  in: [
                    ApprovalReconciliationOutcome.external_effect_observed,
                    ApprovalReconciliationOutcome.no_external_effect_observed
                  ]
                }
              },
              orderBy: { createdAt: "desc" },
              take: 1
            }
          }
        });
        if (!approval) throw new NotFoundException("Approval not found");
        if (approval.actionType === "social_post_batch") {
          await assertSocialOwner(tx, artistId, actorOperatorId);
        }

        const existing = await tx.approvalReconciliation.findUnique({
          where: {
            artistId_idempotencyKey: {
              artistId,
              idempotencyKey: input.idempotencyKey
            }
          }
        });
        if (existing) {
          if (
            existing.approvalId !== approvalId ||
            !approvalReconciliationIntentMatches(existing, input)
          ) {
            throw new ConflictException(
              "Reconciliation idempotency key is already used for different evidence"
            );
          }
          return { created: false, receipt: existing };
        }

        const needsReconciliation =
          approval.status === ApprovalStatus.failed ||
          (approval.status === ApprovalStatus.approved &&
            Boolean(approval.executionAttemptedAt));
        if (!needsReconciliation) {
          throw new BadRequestException(
            "Approval does not have an uncertain or failed execution to reconcile"
          );
        }
        if (approvalExecutionLeaseIsActive(approval)) {
          throw new ConflictException(
            "Approval execution is still in progress; wait for it to finish before reconciling"
          );
        }
        if (
          approvalReconciliationIsConclusive(
            approval.reconciliations[0]?.outcome
          )
        ) {
          throw new ConflictException("Approval reconciliation is already final");
        }

        const observedAt = new Date(input.observedAt);
        if (observedAt.getTime() > Date.now() + 5 * 60 * 1000) {
          throw new BadRequestException(
            "Reconciliation observation time cannot be in the future"
          );
        }
        if (
          approval.executionAttemptedAt &&
          observedAt.getTime() < approval.executionAttemptedAt.getTime()
        ) {
          throw new BadRequestException(
            "Reconciliation evidence must be observed after the execution attempt"
          );
        }
        if (
          approval.status === ApprovalStatus.approved &&
          approval.executionAttemptedAt &&
          observedAt.getTime() <
            approval.executionAttemptedAt.getTime() +
              APPROVAL_EXECUTION_LEASE_MS
        ) {
          throw new BadRequestException(
            "Reconciliation evidence must be collected after the execution lease ends"
          );
        }
        if (
          input.outcome === "no_external_effect_observed" &&
          approvalReconciliationHasKnownExternalEffect(approval)
        ) {
          throw new ConflictException(
            "BandDuder already has a recorded external effect; review and repair the saved provider result"
          );
        }
        const conclusive = approvalReconciliationIsConclusive(input.outcome);
        const receipt = await tx.approvalReconciliation.create({
          data: {
            artistId,
            approvalId,
            outcome: ApprovalReconciliationOutcome[input.outcome],
            resolutionKey: conclusive ? "terminal" : null,
            note: input.note,
            evidence: approvalReconciliationEvidence(input),
            idempotencyKey: input.idempotencyKey,
            policyVersion: APPROVAL_RECONCILIATION_POLICY_VERSION,
            observedAt,
            actorLabel,
            actorOperatorId
          }
        });
        await tx.auditEvent.create({
          data: {
            artistId,
            severity: conclusive ? AuditSeverity.warning : AuditSeverity.info,
            aggregateType: "ApprovalReconciliation",
            aggregateId: receipt.id,
            action: "approval.reconciliation_recorded",
            actorLabel,
            actorOperatorId,
            metadata: {
              approvalId,
              outcome: receipt.outcome,
              observedAt: receipt.observedAt.toISOString(),
              evidenceCount:
                input.providerReference == null ? 1 : 2,
              policyVersion: APPROVAL_RECONCILIATION_POLICY_VERSION
            }
          }
        });
        if (approval.managerRecommendationId) {
          await this.reconcileManagerRecommendation(
            tx,
            artistId,
            approval.managerRecommendationId,
            actorLabel,
            actorOperatorId
          );
        }
        return { created: true, receipt };
      },
      { isolationLevel: "Serializable" }
    );
  }

  async recordReconciliation(
    artistId: string,
    approvalId: string,
    input: ApprovalReconciliationInput,
    actorLabel: string,
    actorOperatorId: string
  ) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const result = await this.recordReconciliationOnce(
          artistId,
          approvalId,
          input,
          actorLabel,
          actorOperatorId
        );
        return {
          policyVersion: APPROVAL_RECONCILIATION_POLICY_VERSION,
          approvalId,
          created: result.created,
          receipt: projectReconciliationReceipt(result.receipt)
        };
      } catch (error) {
        if (prismaErrorCode(error) === "P2034") {
          if (attempt < 2) continue;
          throw new ConflictException(
            "Approval reconciliation changed; try again"
          );
        }
        if (prismaErrorCode(error) === "P2002") {
          const replay =
            await this.prisma.client.approvalReconciliation.findUnique({
              where: {
                artistId_idempotencyKey: {
                  artistId,
                  idempotencyKey: input.idempotencyKey
                }
              }
            });
          if (
            replay?.approvalId === approvalId &&
            approvalReconciliationIntentMatches(replay, input)
          ) {
            return {
              policyVersion: APPROVAL_RECONCILIATION_POLICY_VERSION,
              approvalId,
              created: false,
              receipt: projectReconciliationReceipt(replay)
            };
          }
          throw new ConflictException(
            "Approval reconciliation is already final"
          );
        }
        throw error;
      }
    }
    throw new ConflictException("Approval reconciliation changed; try again");
  }

  async create(
    artistId: string,
    data: ApprovalCreateSpec
  ) {
    return (await this.createMany(artistId, [data]))[0]!;
  }

  auditRefusal(artistId: string, id: string, actor: Actor, kind: string) {
    return this.audit.log({ artistId, aggregateType: kind === "batch" ? "Artist" : "ApprovalRequest",
      aggregateId: id, action: "approval.decided", actorLabel: actor.email, actorOperatorId: actor.id,
      metadata: { kind, outcome: "forbidden", surface: kind === "quick" ? "web_quick" : "web_approvals" } });
  }

  // The card always advertises the live adapter mailbox, never the mailbox a follow-up
  // was originally scheduled against or inferred for a quiet-venue nudge. A divergence
  // (mailbox rotation, or a reply-mailbox that can no longer be verified) is surfaced
  // as `mailboxChanged` instead of silently binding Approve to the wrong account, so
  // card(), mutateCard(), and applyDecision all refuse the same way.
  private async resolveCardMailbox(artistId: string, operatorId: string, row: ApprovalRequest,
    source: ReturnType<typeof cardSource>) {
    const frozen = frozenMailbox(row);
    if (frozen) return { mailbox: frozen, mismatch: false };
    const registry = await this.registryResolver.resolveForArtist(artistId, operatorId);
    const mailbox = adapterMailbox(registry);
    if (source.sourceMailbox && source.sourceMailbox !== mailbox) return { mailbox, mismatch: true };
    if (isRecord(row.payload) && typeof row.payload.quietNudgeFor === "string" && registry.gmailReplyTracking) {
      try {
        await assertQuietNudgeMailbox(this.prisma.client, artistId, row.payload.quietNudgeFor,
          registry.gmailReplyTracking, source.threadId ?? undefined);
      } catch {
        return { mailbox, mismatch: true };
      }
    }
    return { mailbox, mismatch: false };
  }

  async card(artistId: string, id: string, operatorId: string) {
    const role = await new RolePolicyService(this.prisma).getRole(operatorId, artistId);
    const row = await this.get(artistId, id);
    const source = cardSource(row, role === "owner");
    const { mailbox, mismatch } = await this.resolveCardMailbox(artistId, operatorId, row, source);
    const saved = await this.guardrails.evaluate(this.prisma.client, row);
    return projectApprovalCard(row, source, mailbox, role !== "viewer", surfaceReport(row, saved), mismatch);
  }

  async mutateCard(artistId: string, id: string, actor: Actor, input: ApprovalCardMutation) {
    const row = await this.get(artistId, id);
    const source = cardSource(row, true);
    // Manual single-message review is included on Free and Pro. Fail closed if the grant cannot be read.
    await readGrant(this.prisma.client, artistId);
    const { mailbox, mismatch } = await this.resolveCardMailbox(artistId, actor.id, row, source);
    if (input.mailbox !== mailbox) throw new ConflictException(mailboxChanged);
    if (mismatch && input.decision !== "reject" && input.decision !== "edit") throw new ConflictException(mailboxChanged);
    if (input.decision === "approve_and_send" && !source.sendable)
      throw new BadRequestException("This request creates a draft only.");
    const result = input.decision === "edit"
      ? await this.decisions.editCard(artistId, id, actor, input)
      : await this.decisions.decide(artistId, id, actor, { ...input, surface: "web_chat" });
    if (result.outcome !== "execution_unknown") accepted(result);
    return this.card(artistId, id, actor.id);
  }

  async guardrailReport(artistId: string, id: string) {
    const row = await this.get(artistId, id);
    if (!guarded(row.actionType)) throw new NotFoundException("No email to check");
    const saved = await this.guardrails.evaluate(this.prisma.client, row);
    return { ...saved, ...surfaceReport(row, saved) };
  }

  async approve(artistId: string, id: string, email: string, operatorId: string, options: Review & { send?: boolean; batchKey?: string }) {
    requireReview(options);
    return accepted(await this.decisions.decide(artistId, id, { id: operatorId, email },
      { ...options, decision: "approve", surface: "web_approvals" }));
  }

  async reject(artistId: string, id: string, email: string, reason: string | undefined, operatorId: string, review: Review) {
    requireReview(review);
    return accepted(await this.decisions.decide(artistId, id, { id: operatorId, email },
      { ...review, decision: "reject", surface: "web_approvals", reason }));
  }

  private async checkGmailProvider(
    artistId: string, operatorId: string, actionType: string, registry: StoryboardAdapterRegistry
  ) {
    const { mode } = registry.gmail;
    // A shared adapter stays ineligible even if a grant appears after resolution.
    const connected = registry.gmailReplyTracking?.kind !== "untracked" &&
      (await this.registryResolver.artistHasGoogleConnection?.(artistId, operatorId) ?? false);
    const readiness = {
      mode, source: classifyGmailSource(connected, mode), simulation: registry.gmailSimulation === true
    };
    assertReadonlyGrantDoesNotSimulate(actionType, readiness, connected);
    assertGmailProviderReady(actionType, readiness, gmailRealRequired());
  }

  private async applyDecision(tx: Prisma.TransactionClient, approvalRow: ApprovalRequest, actor: Actor,
    options: ApprovalDecisionInput & { mailbox?: string; send?: boolean; batchKey?: string }) {
    const { id, artistId, revision, contentHash } = approvalRow;
    const { email: actorLabel, id: actorOperatorId } = actor;
    const reject = options.decision === "reject";
    const execute = options.decision === "approve_and_send";
    let sendFields: { actionType?: string; payload?: object } = {};
    if (!reject) {
      // A broken campaign must stay reviewable so its follow-up dates can be repaired.
      if (isCampaignOutboundActionType(approvalRow.actionType) &&
          isRecord(approvalRow.payload) && (isRecord(approvalRow.payload.campaign) || "followUp" in approvalRow.payload)) {
        const saved = outboundEmailBatchPayloadSchema.safeParse(approvalRow.payload);
        if (!saved.success) throw invalidOutboundPayload(saved.error.issues, approvalRow.id, "approve");
        const { followUp, drafts } = saved.data;
        if (followUp) await checkReminderDates(tx, artistId, new Date(), followUp, drafts);
      }
      if (await expireChangedNetworkIdentity(tx, artistId, approvalRow, actorLabel, actorOperatorId)) return SIGNER_CHANGED;
      if (options.send || (execute && approvalRow.actionType === "outbound_email_batch" &&
          isRecord(approvalRow.payload) && approvalRow.payload.campaign))
        sendFields = await this.reviewedCampaignSend(tx, artistId, approvalRow);
      if (execute && !approvalActionIsExecutable(approvalRow.actionType))
        throw new BadRequestException("This approval has no delivery step.");
      if (approvalRow.actionType === DATE_SLATE_HOLD_ACTION) {
        const problem = await dateSlateHoldProblem(tx, artistId, approvalRow.payload, new Date());
        if (problem) {
          await this.expireStaleHoldRequest(tx, artistId, approvalRow, problem, actorLabel, actorOperatorId);
          return `${problem}${/[.!?]$/.test(problem) ? "" : "."} This hold request is out of date, so it was closed and nothing was approved. Ask again from Best dates if the night opens up.`;
        }
      }
    }
    const outbound = { ...approvalRow, ...sendFields };
    // Check the exact content being approved, after payload validation so a broken campaign keeps its repair message.
    if (!reject && (guarded(outbound.actionType) || guarded(approvalRow.actionType))) await this.guardrails.enforce(tx, outbound);
    const registry = !reject && gmailAction(outbound)
      ? await this.registryResolver.resolveForArtist(artistId, actor.id) : undefined;
    // An approval freezes the mailbox. Refuse any disconnected email before saving
    // either the decision or a draft-to-send conversion.
    if (registry) {
      await this.checkGmailProvider(artistId, actor.id, outbound.actionType, registry);
      await assertVenueOutreachCurrent(tx, outbound);
    }
    const mailbox = registry ? adapterMailbox(registry) : undefined;
    if (options.surface === "web_chat" && registry && isRecord(outbound.payload) && typeof outbound.payload.quietNudgeFor === "string") {
      if (outbound.payload.quietNudgeFor !== outbound.opportunityId) throw new ConflictException(mailboxChanged);
      await assertQuietNudgeMailbox(tx, artistId, outbound.payload.quietNudgeFor, registry.gmailReplyTracking,
        cardSource(approvalRow, true).threadId ?? undefined);
    }
    if (!reject && options.mailbox && options.mailbox !== mailbox) throw new ConflictException(mailboxChanged);
    const approvedHash = approvalContentHash(outbound, mailbox);
    const changed = await tx.approvalRequest.updateMany({
      where: { id, artistId, revision, contentHash, executionClaimId: null, executionAttemptedAt: null,
        status: { in: ["pending", "proposed"] } },
      data: {
        approvedBy: actorLabel, approvedAt: new Date(),
        ...(reject ? { status: "rejected", payload: { ...(approvalRow.payload as object), rejectionReason: options.reason ?? null } }
          : { status: "approved", ...sendFields, approvedSnapshot: freezeApproval(outbound, mailbox),
            revision: revision + Number(approvedHash !== contentHash), contentHash: approvedHash, executionState: execute ? "pending" : "none" })
      }
    });
    if (!changed.count) throw new ConflictException("Approval is not pending");
    const row = await tx.approvalRequest.findUniqueOrThrow({ where: { id, artistId } });
    await tx.auditEvent.create({ data: {
      artistId, severity: reject ? "warning" : "info", aggregateType: "ApprovalRequest", aggregateId: id,
      action: reject ? "approval.rejected" : "approval.approved", actorLabel, actorOperatorId,
      metadata: { actionType: row.actionType, ...(options.batchKey ? { batchKey: options.batchKey } : {}),
        ...(!reject && row.actionType === "social_post_batch" ? { ownerApproved: true } : {}) }
    } });
    await this.reconcileApprovalRecommendation(tx, artistId, id, actorLabel, actorOperatorId);
    return row;
  }

  /**
   * Approve several drafts one by one. Every item goes through the same single
   * approval path (role checks, band scope, audit) and gets its own batch audit
   * record. Nothing is sent: a batch can only record a person's approval.
   */
  approveBatch(artistId: string, items: (Omit<Review, "idempotencyKey"> & { id: string })[], batchKey: string, actorLabel: string, actorOperatorId: string) {
    const byId = new Map(items.map(item => [item.id, item]));
    if (items.some(item => item.expectedRevision !== byId.get(item.id)!.expectedRevision || item.contentHash !== byId.get(item.id)!.contentHash))
      throw new BadRequestException("Conflicting reviews for the same draft.");
    return approveApprovalBatch(items.map(item => item.id), batchKey, {
      load: async id => {
        const row = await this.prisma.client.approvalRequest.findFirst({ where: { id, artistId } });
        if (row && ["approved", "executed"].includes(row.status)) {
          const role = await new RolePolicyService(this.prisma).getRole(actorOperatorId, artistId);
          if (!canActOnApproval(role, row.actionType))
            throw new ForbiddenException();
          const item = byId.get(id)!;
          if (row.revision !== item.expectedRevision || row.contentHash !== item.contentHash || !matchesBinding(row))
            throw new ConflictException("This draft changed since you opened it.");
        }
        return row;
      },
      approveOne: (id, key) => this.approve(artistId, id, actorLabel, actorOperatorId, { ...items.find(item => item.id === id)!, idempotencyKey: sha256(JSON.stringify([key, id])), send: false, batchKey: key }),
      audit: async ({ approvalId, action, severity, metadata }) => {
        await this.audit.log({
          artistId,
          severity: severity === "warning" ? AuditSeverity.warning : AuditSeverity.info,
          aggregateType: "ApprovalRequest",
          aggregateId: approvalId,
          action,
          actorLabel,
          actorOperatorId,
          metadata
        });
      }
    });
  }

  /** Closes a hold request whose night or venue no longer fits. Expired, not rejected: nobody said no. */
  private async expireStaleHoldRequest(
    tx: Prisma.TransactionClient, artistId: string, approval: ApprovalRequest, problem: string, actorLabel: string, actorOperatorId: string | null
  ) {
    const expired = await tx.approvalRequest.updateMany({
      where: { id: approval.id, artistId, status: { in: [ApprovalStatus.pending, ApprovalStatus.proposed] } },
      data: { status: ApprovalStatus.expired, payload: { ...(approval.payload as object), staleReason: problem } as object }
    });
    if (expired.count !== 1) throw new BadRequestException("Approval is not pending");
    await tx.auditEvent.create({
      data: {
        artistId,
        severity: AuditSeverity.warning,
        aggregateType: "ApprovalRequest",
        aggregateId: approval.id,
        action: "approval.expired",
        actorLabel,
        actorOperatorId,
        metadata: { actionType: approval.actionType, stale: true }
      }
    });
  }

  /** An explicit send decision on the saved campaign message, including older draft-only pitches. */
  private async reviewedCampaignSend(tx: Prisma.TransactionClient, artistId: string, approval: ApprovalRequest) {
    const payload = outboundEmailBatchPayloadSchema.safeParse(approval.payload);
    if (approval.actionType === "outbound_email_batch" && !payload.success) {
      throw invalidOutboundPayload(payload.error.issues, approval.id, "approve_send");
    }
    const campaign = payload.success ? payload.data.campaign : undefined;
    if (approval.actionType !== "outbound_email_batch" || !payload.success || !campaign || payload.data.bookingReplyId ||
        campaign.recipients.length !== payload.data.drafts.length || campaign.recipients.length > 25) {
      throw new BadRequestException("Only a pending campaign pitch can be approved to send here. Open Approvals to review the saved request.");
    }
    await this.assertCurrentCampaignRecipient(tx, artistId, approval, campaign, payload.data.drafts);
    return {
      actionType: "outbound_email_send_batch",
      payload: { ...(approval.payload as object), campaign: { ...campaign, deliveryMode: "send_on_execution" } }
    };
  }

  private async assertCurrentCampaignRecipient(
    tx: Prisma.TransactionClient,
    artistId: string,
    approval: ApprovalRequest,
    campaign: NonNullable<OutboundEmailBatchPayload["campaign"]>,
    drafts: { message: { to: string } }[]
  ) {
    await lockBookingRecipients(tx, artistId, campaign.recipients.map(r => r.recipientId));
    const deliveries = await tx.bookingCampaignDelivery.findMany({
      where: {
        artistId, approvalId: approval.id, status: "pending",
        recipientId: { in: campaign.recipients.map(({ recipientId }) => recipientId) },
        recipient: {
          campaign: {
            id: campaign.campaignId, artistId,
            ...(approval.actionType === "outbound_email_batch" ? { approvalRequestId: approval.id } : {})
          },
          prospect: { artistId },
          manualSendReportedAt: null,
          status: "approval_requested"
        }
      },
      select: {
        recipientId: true,
        recipient: {
          select: {
            campaign: { select: { approvalRequestId: true } },
            contact: { select: { artistId: true, email: true } }
          }
        }
      }
    });
    const recipients = new Map(deliveries.map(({ recipientId, recipient }) => [recipientId, recipient]));
    const addressesMatch = campaign.recipients.every(({ recipientId }, index) => {
      const recipient = recipients.get(recipientId);
      if (!recipient) return false;
      const { contact } = recipient;
      // Some saved approvals carry the reviewed address only in the payload.
      // Campaign preparation records both the delivery mode and the approval link.
      if (!contact && campaign.deliveryMode === undefined && recipient.campaign.approvalRequestId === null) {
        return true;
      }
      return contact?.artistId === artistId &&
        contact.email?.trim().toLowerCase() === drafts[index]?.message.to.trim().toLowerCase();
    });
    if (drafts.length !== campaign.recipients.length || recipients.size !== campaign.recipients.length || !addressesMatch) {
      throw new BadRequestException("The campaign or a recipient has changed. Nothing was sent.");
    }
  }

  async executeApproved(artistId: string, id: string, email: string, options: Review & { actorOperatorId: string; dryRun?: boolean }) {
    requireReview(options);
    const result = await this.execution.execute(artistId, id, { id: options.actorOperatorId, email }, options);
    if (!result) throw new ConflictException("This draft changed since you opened it. Refresh to see its status.");
    return result;
  }

  private async runExecution(approvalRow: ApprovalRequest, actorLabel: string, options: ExecutionOptions) {
    if (guarded(approvalRow.actionType)) {
      parseOutboundPayload(approvalRow.payload, approvalRow.id);
      await this.guardrails.enforce(this.prisma.client, approvalRow);
    }
    const { artistId, id } = approvalRow;
    if (approvalRow.actionType === "social_post_batch") {
      await assertSocialOwner(this.prisma.client, artistId, options?.actorOperatorId);
    }
    if (currentRequestIsDevBypass()) {
      // Before the one-shot claim, so a refused Dev login execute leaves the approval executable.
      await this.registryResolver.assertRealGoogleAllowed(artistId);
    }
    const dryRun = options?.dryRun === true;
    if (!dryRun) await assertIntegrationsNotPaused(this.prisma, artistId);
    const actorOperatorId = options?.actorOperatorId ?? null;
    const now = new Date();
    const basePayload = isRecord(approvalRow.payload)
      ? { ...approvalRow.payload }
      : {};
    const bookingReplyConfirmationPayload =
      approvalRow.actionType === "booking_reply_confirm"
        ? parseBookingReplyConfirmation(approvalRow.payload)
        : null;

    const followUpContext = approvalRow.actionType === "outbound_email_batch" || approvalRow.actionType === "outbound_email_send_batch"
      ? parseOutboundPayload(approvalRow.payload, approvalRow.id)
      : null;
    const checkBookingDraft = async (tx: Prisma.TransactionClient, tracking: Parameters<typeof assertQuietNudgeMailbox>[3]) => {
      await assertVenueOutreachCurrent(tx, approvalRow);
      if (approvalRow.actionType === "outbound_email_batch" && isRecord(approvalRow.payload) &&
          typeof approvalRow.payload.bookingReplyId === "string") {
        await assertReplyDraftCurrent(tx, artistId, approvalRow.payload.bookingReplyId, approvalRow.opportunityId,
          followUpContext?.drafts.map(draft => draft.message) ?? [],
          approvalRow.payload.offerCoachKey === `campaign:${approvalRow.payload.bookingReplyId}`);
      }
      if (isRecord(approvalRow.payload) && typeof approvalRow.payload.quietNudgeFor === "string") {
        if (approvalRow.payload.quietNudgeFor !== approvalRow.opportunityId) {
          throw new BadRequestException("The quiet-venue approval no longer matches its booking. Nothing was sent.");
        }
        await assertQuietNudgeMailbox(tx, artistId, approvalRow.payload.quietNudgeFor, tracking,
          followUpContext?.drafts[0]?.message.threadId);
        await assertQuietDraftCurrent(tx, artistId, id, approvalRow.payload.quietNudgeFor, approvalRow.payload,
          followUpContext?.drafts.map(draft => draft.message) ?? [], now);
      }
    };

    if (dryRun) {
      const adapters = await this.registryResolver.resolveForArtist(artistId);
      let preview: Record<string, unknown> = {};
      if (approvalRow.actionType === "outbound_email_batch" || approvalRow.actionType === "outbound_email_send_batch") {
        const drafts = followUpContext!.drafts;
        preview = {
          ...(approvalRow.actionType === "outbound_email_send_batch" ? { wouldSendEmails: drafts.length } : { wouldCreateDrafts: drafts.length }),
          gmailMode: adapters.gmail.mode,
          samples: drafts.map((d) => ({
            venueId: d.venueId,
            to: d.message.to,
            subject: d.message.subject
          }))
        };
      } else if (approvalRow.actionType === "calendar_hold_batch") {
        const holds = parseCalendarHolds(approvalRow.payload);
        preview = {
          wouldCreateHolds: holds.length,
          calendarMode: adapters.calendar.mode,
          samples: holds.map((h) => ({ title: h.title, start: h.start }))
        };
      } else if (approvalRow.actionType === "drive_ensure_folder") {
        const folderName = parseDriveFolder(approvalRow.payload);
        preview = {
          folderName,
          driveMode: adapters.drive.mode
        };
      } else if (approvalRow.actionType === "booking_reply_confirm") {
        preview = {
          opportunityId: bookingReplyConfirmationPayload!.opportunityId,
          replyId: bookingReplyConfirmationPayload!.replyId
        };
      } else if (approvalRow.actionType === "venue_contact_add") {
        const contact = parseVenueContactAdd(approvalRow.payload);
        preview = { wouldAddContact: contact.email, prospectId: contact.prospectId, sendsNothing: true };
      } else if (approvalRow.actionType === "social_post_batch") {
        preview = this.social?.previewApproved(approvalRow.payload) ?? {
          wouldPublish: [],
          socialMode: "mock"
        };
      }
      const nextPayload = {
        ...basePayload,
        dryRunPreview: { at: now.toISOString(), ...preview }
      };
      return this.prisma.client.$transaction(async (tx) => {
        await checkBookingDraft(tx, adapters.gmailReplyTracking);
        if (followUpContext?.followUp) await checkReminderDates(tx, artistId, now, followUpContext.followUp, followUpContext.drafts);
        const changed = await tx.approvalRequest.updateMany({
          where: {
            id,
            artistId,
            status: ApprovalStatus.approved, revision: approvalRow.revision, contentHash: approvalRow.contentHash, executionClaimId: null,
            updatedAt: approvalRow.updatedAt,
            executionAttemptedAt: null
          },
          data: { payload: nextPayload as object }
        });
        if (changed.count !== 1) {
          throw new BadRequestException(
            "Approval execution has already been attempted"
          );
        }
        await options.record(tx);
        const updated = await tx.approvalRequest.findUniqueOrThrow({
          where: { id, artistId }
        });
        await tx.auditEvent.create({
          data: {
            artistId,
            severity: AuditSeverity.info,
            aggregateType: "ApprovalRequest",
            aggregateId: id,
            action: "approval.execution.dry_run",
            actorLabel,
            actorOperatorId,
            metadata: { actionType: approvalRow.actionType }
          }
        });
        return updated;
      });
    }

    let outboundAdapters: StoryboardAdapterRegistry | undefined;
    if (approvalRow.actionType === "calendar_hold_batch") {
      // Refuse before the one-shot claim. Reuse this band's adapter after the claim
      // so a second lookup cannot fall back to a shared account or a mock.
      outboundAdapters = await this.registryResolver.resolveForArtist(artistId);
      const { calendar, calendarSource } = outboundAdapters;
      const connected = calendarSource === "band" && calendar.mode === "real";
      const simulation = calendarSource === "simulation" && calendar.mode === "mock" && process.env.NODE_ENV !== "production";
      if (!connected && !simulation) throw new BadRequestException(CALENDAR_NOT_CONNECTED);
    } else if (approvalRow.actionType === "outbound_email_batch" || approvalRow.actionType === "outbound_email_send_batch") {
      // Checked before the one-shot claim so a refused execute leaves the approval executable after Gmail is connected.
      // mode === "real" is not enough: a shared GOOGLE_OAUTH_REFRESH_TOKEN also yields a real adapter.
      const gmailAdapters = await this.registryResolver.resolveForArtist(artistId, options?.actorOperatorId);
      outboundAdapters = gmailAdapters;
      if (gmailAdapters.gmailReplyTracking?.kind === "unverified_band" && isRecord(approvalRow.payload) &&
          ("campaign" in approvalRow.payload || "followUp" in approvalRow.payload)) {
        throw new BadRequestException("Reconnect the band Google account to verify its mailbox before drafting or sending. Nothing was sent.");
      }
      await this.checkGmailProvider(artistId, options.actorOperatorId, approvalRow.actionType, gmailAdapters);
      if (adapterMailbox(gmailAdapters) !== frozenMailbox(approvalRow)) throw new ConflictException(mailboxChanged);
    }

    if (followUpContext?.followUp?.scheduledPitchSentAt && approvalRow.actionType !== "outbound_email_batch") {
      throw new BadRequestException("Scheduled follow-ups are Gmail drafts.");
    }

    const claimed = await this.prisma.client.$transaction(async (tx) => {
      if (guarded(approvalRow.actionType)) await this.guardrails.enforce(tx, approvalRow);
      if (await expireChangedNetworkIdentity(tx, artistId, approvalRow, actorLabel, actorOperatorId)) {
        return "signer_changed" as const;
      }
      // Recheck the link at write time too. A read inside the transaction
      // alone cannot prevent a concurrent relink before the claim.
      const networkTouch = await assertNetworkDraftStillSendable(tx, artistId, approvalRow, actorLabel, actorOperatorId, now, this.prisma.client);
      await checkBookingDraft(tx, outboundAdapters?.gmailReplyTracking);
      // The whole follow-up stop list is rechecked here, in the claim's own
      // transaction and before any provider call. A refusal rolls the claim
      // back, so the approval stays unclaimed and nothing is sent or drafted.
      if (followUpContext?.followUp) {
        await assertFollowUpStillAllowed(tx, artistId, id, followUpContext.followUp, followUpContext.drafts.map((draft) => draft.message), now, outboundAdapters?.gmailReplyTracking,
          followUpContext.followUp.scheduledPitchSentAt &&
            approvalRow.sourceKey?.startsWith("campaign_follow_up_schedule:") &&
            approvalRow.proposedBy === "campaign follow-up scheduler" ? followUpContext.followUp.scheduledMailboxId : undefined,
          outboundAdapters?.gmail.mode);
      }
      // Every outbound booking email: a venue marked do not contact, or an
      // address that opted out, since this approval was prepared stops it here.
      if (followUpContext) {
        await assertOutboundStillContactable(tx, artistId, approvalRow, followUpContext);
        await assertAdvanceEmailCurrent(tx, artistId, approvalRow);
      }
      const changed = await this.execution.claim(tx, approvalRow, now, {
          // A missing network key must not turn a linked draft into ordinary mail.
          ...(followUpContext && { networkTouch, updatedAt: approvalRow.updatedAt, actionType: approvalRow.actionType }),
          ...(networkTouch && {
            actionType: approvalRow.actionType, sourceKey: approvalRow.sourceKey, updatedAt: approvalRow.updatedAt
          })
      });
      if (changed.count === 1) {
        await options.record(tx);
        if (followUpContext?.campaign) {
          await this.assertCurrentCampaignRecipient(tx, artistId, approvalRow, followUpContext.campaign, followUpContext.drafts);
        }
        await tx.auditEvent.create({
          data: {
            artistId,
            severity: AuditSeverity.warning,
            aggregateType: "ApprovalRequest",
            aggregateId: id,
            action: "approval.execution.started",
            actorLabel,
            actorOperatorId,
            metadata: { actionType: approvalRow.actionType, dryRun: false }
          }
        });
      }
      return changed.count === 1;
    });
    if (claimed === "signer_changed") throw new ConflictException(SIGNER_CHANGED);
    if (!claimed) {
      if (followUpContext) await this.audit.log({
        artistId, aggregateType: "ApprovalRequest", aggregateId: id, actorLabel, actorOperatorId,
        action: "network.execution_refused", metadata: { code: "claim_mismatch" }
      });
      return null;
    }

    let providerExecutionResult: Record<string, unknown> | null = null;
    try {
      const logisticsSource = this.eventLogisticsSourceFor(approvalRow);
      const adapters = outboundAdapters ?? await this.registryResolver.resolveForArtist(artistId);
      if (approvalRow.actionType === "venue_contact_add") {
        const payload = parseVenueContactAdd(approvalRow.payload);
        const updated = await this.prisma.client.$transaction(async (tx) => {
          const result = await applyVenueContactAdd(tx, artistId, payload);
          const executionResult = { at: new Date().toISOString(), ...result, bookingReplyId: payload.bookingReplyId };
          const row = await tx.approvalRequest.update({
            where: { id, artistId },
            data: { status: ApprovalStatus.executed, executionState: "confirmed", payload: { ...basePayload, executionResult } as object }
          });
          await tx.auditEvent.create({
            data: {
              artistId, severity: AuditSeverity.info, aggregateType: "Contact", aggregateId: result.contactId,
              action: "venue_contact.added_from_reply", actorLabel, actorOperatorId,
              metadata: { approvalId: id, bookingReplyId: payload.bookingReplyId, created: result.created, prospectUpdated: result.prospectUpdated }
            }
          });
          return row;
        });
        await this.audit.log({
          artistId, aggregateType: "ApprovalRequest", aggregateId: id, severity: AuditSeverity.info,
          action: "approval.execution.succeeded", actorLabel, actorOperatorId,
          metadata: { actionType: approvalRow.actionType, bookingReplyId: payload.bookingReplyId }
        });
        this.notifyApproval(artistId, id, "executed");
        return updated;
      }
      if (approvalRow.actionType === "booking_reply_confirm") {
        const payload = parseBookingReplyConfirmation(approvalRow.payload);
        const updated = await this.finalizeBookingReplyConfirmation(
          artistId,
          id,
          payload.replyId,
          payload.opportunityId,
          basePayload,
          actorLabel,
          actorOperatorId
        );
        const confirmedEventId = typeof updated.payload === "object" && updated.payload !== null && !Array.isArray(updated.payload)
          && typeof (updated.payload as { executionResult?: { eventId?: unknown } }).executionResult?.eventId === "string"
          ? (updated.payload as { executionResult: { eventId: string } }).executionResult.eventId
          : null;
        const { prepareShowPromotionIfReady } = await import("../operations/prepare-show-promotion");
        await prepareShowPromotionIfReady(this.prisma, this, this.audit, artistId, confirmedEventId, actorOperatorId, actorLabel);
        await this.audit.log({
          artistId,
          aggregateType: "ApprovalRequest",
          aggregateId: id,
          severity: AuditSeverity.info,
          action: "approval.execution.succeeded",
          actorLabel,
          actorOperatorId,
          metadata: {
            actionType: approvalRow.actionType,
            opportunityId: payload.opportunityId,
            replyId: payload.replyId
          }
        });
        this.notifyApproval(artistId, id, "executed");
        return updated;
      }
      if (approvalRow.actionType === "outbound_email_send_batch") {
        const outbound = parseOutboundPayload(approvalRow.payload, approvalRow.id);
        if (outbound.drafts.length > 25) throw new BadRequestException("A send batch may contain at most 25 recipients");
        if (outbound.followUp) {
          const results: { recipientId: string; status: "sent" | "failed" | "unknown"; messageId?: string; threadId?: string; error?: string }[] = [];
          providerExecutionResult = { at: now.toISOString(), sent: results, gmailMode: adapters.gmail.mode };
          for (let index = 0; index < outbound.drafts.length; index += 1) {
            const recipientId = outbound.followUp.recipients[index]!.recipientId;
            await this.prisma.client.bookingCampaignDelivery.update({ where: { artistId, approvalId_recipientId: { approvalId: id, recipientId } }, data: { status: BookingCampaignDeliveryStatus.sending, attemptedAt: new Date() } });
            try {
              const sent = await adapters.gmail.sendMessage(outbound.drafts[index]!.message);
              if (!sent.messageId) throw new Error("The provider did not confirm delivery.");
              results.push({ recipientId, status: "sent", messageId: sent.messageId, ...(sent.threadId ? { threadId: sent.threadId } : {}) });
            } catch (error) {
              results.push({ recipientId, ...classifyGmailDeliveryFailure(error) });
            }
          }
          const executionResult = { at: now.toISOString(), sent: results, gmailMode: adapters.gmail.mode,
            ...(adapters.gmailReplyTracking ? { gmailReplyTracking: adapters.gmailReplyTracking } : {}) };
          providerExecutionResult = executionResult;
          const updated = await this.finalizeFollowUps(artistId, id, { ...basePayload, executionResult } as object, actorLabel, actorOperatorId, outbound.followUp, results);
          const failedCount = results.filter((result) => result.status !== "sent").length;
          await this.audit.log({ artistId, severity: failedCount ? AuditSeverity.warning : AuditSeverity.info, aggregateType: "ApprovalRequest", aggregateId: id, action: failedCount ? "approval.execution.failed" : "approval.execution.succeeded", actorLabel, actorOperatorId, metadata: { actionType: approvalRow.actionType, followUpStep: outbound.followUp.step, sentCount: results.length - failedCount, failedCount, gmailMode: adapters.gmail.mode } });
          this.notifyApproval(artistId, id, updated.status === ApprovalStatus.executed ? "executed" : "failed");
          return updated;
        }
        if (!outbound.campaign) throw new BadRequestException("Campaign send approval context not found");
        const deliveryRows = await this.prisma.client.bookingCampaignDelivery.findMany({ where: { artistId, approvalId: id }, select: { recipientId: true, status: true } });
        if (deliveryRows.length !== outbound.campaign.recipients.length) throw new BadRequestException("Campaign delivery context not found");
        const results: { recipientId: string; status: "sent" | "failed" | "unknown"; messageId?: string; threadId?: string; error?: string }[] = [];
        providerExecutionResult = {
          at: now.toISOString(),
          sent: results,
          gmailMode: adapters.gmail.mode
        };
        for (let index = 0; index < outbound.drafts.length; index += 1) {
          const recipientId = outbound.campaign.recipients[index]!.recipientId;
          const delivery = deliveryRows.find((row) => row.recipientId === recipientId);
          if (!delivery || delivery.status !== BookingCampaignDeliveryStatus.pending) throw new BadRequestException("Campaign delivery was already attempted; create a new approval to resend");
          await this.prisma.client.bookingCampaignDelivery.update({ where: { artistId, approvalId_recipientId: { approvalId: id, recipientId } }, data: { status: BookingCampaignDeliveryStatus.sending, attemptedAt: new Date() } });
          try {
            const sent = await adapters.gmail.sendMessage(outbound.drafts[index]!.message);
            if (!sent.messageId) throw new Error("The provider did not confirm delivery.");
            results.push({ recipientId, status: "sent", messageId: sent.messageId, ...(sent.threadId ? { threadId: sent.threadId } : {}) });
          } catch (error) {
            results.push({ recipientId, ...classifyGmailDeliveryFailure(error) });
          }
        }
        const executionResult = { at: now.toISOString(), sent: results, gmailMode: adapters.gmail.mode,
          ...(adapters.gmailReplyTracking ? { gmailReplyTracking: adapters.gmailReplyTracking } : {}) };
        providerExecutionResult = executionResult;
        const updated = await this.finalizeCampaignSends(artistId, id, { ...basePayload, executionResult } as object, actorLabel, actorOperatorId, outbound.campaign, results);
        await this.audit.log({ artistId, severity: results.some((result) => result.status !== "sent") ? AuditSeverity.warning : AuditSeverity.info, aggregateType: "ApprovalRequest", aggregateId: id, action: results.some((result) => result.status !== "sent") ? "approval.execution.failed" : "approval.execution.succeeded", actorLabel, actorOperatorId, metadata: { actionType: approvalRow.actionType, sentCount: results.filter((result) => result.status === "sent").length, failedCount: results.filter((result) => result.status !== "sent").length, gmailMode: adapters.gmail.mode } });
        this.notifyApproval(artistId, id, updated.status === ApprovalStatus.executed ? "executed" : "failed");
        return updated;
      }
      if (approvalRow.actionType === "outbound_email_batch") {
        const outbound = parseOutboundPayload(approvalRow.payload, approvalRow.id);
        const draftsSpec = outbound.drafts;
        if (draftsSpec.length > 25) {
          throw new BadRequestException(
            "A Gmail draft batch may contain at most 25 recipients"
          );
        }
        type CreatedDraft = {
          venueId?: string;
          draftId: string;
          preview: string;
          providerMode: string;
          messageId?: string;
          threadId?: string;
        };
        const created: CreatedDraft[] = [];
        providerExecutionResult = {
          at: now.toISOString(),
          drafts: created,
          gmailMode: adapters.gmail.mode
        };
        for (const d of draftsSpec) {
          const r = await adapters.gmail.draftMessage(d.message);
          if (!r.draftId) throw new Error("The provider did not confirm delivery.");
          const entry: CreatedDraft = {
            draftId: r.draftId,
            preview: r.preview,
            providerMode: adapters.gmail.mode
          };
          if (r.messageId) entry.messageId = r.messageId;
          if (r.threadId) entry.threadId = r.threadId;
          if (d.venueId !== undefined) {
            entry.venueId = d.venueId;
          }
          created.push(entry);
        }
        const executionResult = {
          at: now.toISOString(),
          drafts: created,
          gmailMode: adapters.gmail.mode,
          ...(adapters.gmailReplyTracking ? { gmailReplyTracking: adapters.gmailReplyTracking } : {})
        };
        providerExecutionResult = executionResult;
        const nextPayload = {
          ...basePayload,
          executionResult
        };
        const updated = outbound.followUp
          ? await this.finalizeFollowUps(artistId, id, nextPayload as object, actorLabel, actorOperatorId, outbound.followUp,
            outbound.followUp.recipients.map((row, index) => ({
              recipientId: row.recipientId, status: "drafted" as const, draftId: created[index]!.draftId,
              ...(created[index]!.messageId ? { messageId: created[index]!.messageId } : {}),
              ...(created[index]!.threadId ? { threadId: created[index]!.threadId } : {})
            })))
          : await this.finalizeCampaignDrafts(
          artistId,
          id,
          nextPayload as object,
          actorLabel,
          actorOperatorId,
          outbound.campaign,
          created
        );
        await this.audit.log({
          artistId,
          severity: AuditSeverity.info,
          aggregateType: "ApprovalRequest",
          aggregateId: id,
          action: "approval.execution.succeeded",
          actorLabel,
          actorOperatorId,
          metadata: {
            actionType: approvalRow.actionType,
            draftCount: created.length,
            gmailMode: adapters.gmail.mode
          }
        });
        this.notifyApproval(artistId, id, "executed");
        return updated;
      }

      if (approvalRow.actionType === "calendar_hold_batch") {
        const holds = parseCalendarHolds(approvalRow.payload);
        if (logisticsSource) {
          if (logisticsSource.channel !== "calendar" || holds.length !== 1) {
            throw new BadRequestException(
              "Event calendar approval context is invalid"
            );
          }
          await this.assertCurrentEventLogistics(artistId, logisticsSource);
        }
        const created: {
          title: string;
          start: string;
          end: string;
          eventId: string;
          htmlLink: string | null;
          providerMode: string;
        }[] = [];
        providerExecutionResult = {
          at: now.toISOString(),
          holds: created,
          calendarMode: adapters.calendar.mode
        };
        for (const h of holds) {
          const r = await adapters.calendar.proposeHold(h);
          if (!r.eventId) throw new Error("The provider did not confirm delivery.");
          created.push({
            title: h.title,
            start: h.start,
            end: h.end,
            eventId: r.eventId,
            htmlLink: r.htmlLink,
            providerMode: adapters.calendar.mode
          });
        }
        const executionResult = {
          at: now.toISOString(),
          holds: created,
          calendarMode: adapters.calendar.mode
        };
        providerExecutionResult = executionResult;
        const nextPayload = { ...basePayload, executionResult };
        const updated = logisticsSource
          ? await this.finalizeEventLogisticsExecution(
              artistId,
              id,
              logisticsSource,
              created[0]!.eventId,
              nextPayload as object,
              actorLabel,
              actorOperatorId
            )
          : await this.finalizeSimpleExecution(
              artistId,
              id,
              ApprovalStatus.executed,
              nextPayload as object,
              actorLabel,
              actorOperatorId
            );
        await this.audit.log({
          artistId,
          severity: AuditSeverity.info,
          aggregateType: "ApprovalRequest",
          aggregateId: id,
          action: "approval.execution.succeeded",
          actorLabel,
          actorOperatorId,
          metadata: {
            actionType: approvalRow.actionType,
            holdCount: created.length,
            calendarMode: adapters.calendar.mode
          }
        });
        this.notifyApproval(artistId, id, "executed");
        return updated;
      }

      if (approvalRow.actionType === "drive_ensure_folder") {
        const folderName = parseDriveFolder(approvalRow.payload);
        if (logisticsSource) {
          if (logisticsSource.channel !== "drive") {
            throw new BadRequestException(
              "Event Drive approval context is invalid"
            );
          }
          await this.assertCurrentEventLogistics(artistId, logisticsSource);
        }
        const r = await adapters.drive.ensureStoryboardFolder(folderName);
        if (!r.folderId) throw new Error("The provider did not confirm delivery.");
        const executionResult = {
          at: now.toISOString(),
          folderName,
          folderId: r.folderId,
          webViewLink: r.webViewLink,
          driveMode: adapters.drive.mode
        };
        providerExecutionResult = executionResult;
        const nextPayload = { ...basePayload, executionResult };
        const updated = logisticsSource
          ? await this.finalizeEventLogisticsExecution(
              artistId,
              id,
              logisticsSource,
              r.webViewLink ??
                `https://drive.google.com/drive/folders/${encodeURIComponent(r.folderId)}`,
              nextPayload as object,
              actorLabel,
              actorOperatorId
            )
          : await this.finalizeSimpleExecution(
              artistId,
              id,
              ApprovalStatus.executed,
              nextPayload as object,
              actorLabel,
              actorOperatorId
            );
        await this.audit.log({
          artistId,
          severity: AuditSeverity.info,
          aggregateType: "ApprovalRequest",
          aggregateId: id,
          action: "approval.execution.succeeded",
          actorLabel,
          actorOperatorId,
          metadata: {
            actionType: approvalRow.actionType,
            driveMode: adapters.drive.mode
          }
        });
        this.notifyApproval(artistId, id, "executed");
        return updated;
      }

      if (approvalRow.actionType === "social_post_batch") {
        if (!this.social) {
          throw new BadRequestException("Social publisher is not configured");
        }
        const published = await this.social.executeApproved(artistId, id, {
          label: actorLabel,
          operatorId: actorOperatorId
        }, { ...approvalRow, executionAttemptedAt: now });
        const executionResult = published.executionResult;
        providerExecutionResult = executionResult;
        const nextPayload = { ...basePayload, executionResult };
        const updated = await this.finalizeSimpleExecution(
          artistId,
          id,
          published.approvalStatus === "failed" ? ApprovalStatus.failed : ApprovalStatus.executed,
          nextPayload as object,
          actorLabel,
          actorOperatorId
        );
        await this.audit.log({
          artistId,
          severity:
            published.approvalStatus === "failed"
              ? AuditSeverity.critical
              : AuditSeverity.info,
          aggregateType: "ApprovalRequest",
          aggregateId: id,
          action:
            published.approvalStatus === "failed"
              ? "approval.execution.failed"
              : "approval.execution.succeeded",
          actorLabel,
          actorOperatorId,
          metadata: { actionType: approvalRow.actionType }
        });
        this.notifyApproval(
          artistId,
          id,
          published.approvalStatus === "failed" ? "failed" : "executed"
        );
        return updated;
      }

      throw new BadRequestException("Unhandled action type");
    } catch (err) {
      // Provider work and its authoritative local link may already have committed.
      // A later audit failure must not reverse that terminal success into a retryable
      // failure, which could create a duplicate external resource.
      const finalized = await this.get(artistId, id).catch(() => null);
      if (finalized?.status === ApprovalStatus.executed) {
        this.notifyApproval(artistId, id, "executed");
        return finalized;
      }
      const message = approvalRow.actionType === "social_post_batch"
        ? "Social execution stopped. Review recorded platform outcomes before creating a new approval."
        : err instanceof Error ? err.message : String(err);
      const nextPayload = {
        ...basePayload,
        ...(providerExecutionResult
          ? { executionResult: providerExecutionResult }
          : {}),
        executionError: message,
        executionFailedAt: now.toISOString()
      };
      const updated = await this.finalizeSimpleExecution(
        artistId,
        id,
        ApprovalStatus.failed,
        nextPayload as object,
        actorLabel,
        actorOperatorId,
        (gmailAction(approvalRow) && isConfirmedGmailRejection(err)) ||
          (err instanceof BadRequestException && !providerExecutionResult && approvalRow.actionType !== "social_post_batch")
          ? "failed" : "unknown"
      );
      await this.audit.log({
        artistId,
        severity: AuditSeverity.critical,
        aggregateType: "ApprovalRequest",
        aggregateId: id,
        action: "approval.execution.failed",
        actorLabel,
        actorOperatorId,
        metadata: { actionType: approvalRow.actionType, error: message }
      });
      this.notifyApproval(artistId, id, "failed");
      return updated;
    }
  }
}

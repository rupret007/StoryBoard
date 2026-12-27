import { taskOverdueUtcCutoff } from "@storyboard/shared";
import { Injectable, Logger } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import type { Job } from "bullmq";
import { AuditService } from "../audit/audit.service";
import {
  approvalLifecycleStage,
  partitionApprovalLifecycle
} from "../approvals/approval-lifecycle";
import type { Prisma } from "../generated/prisma/client";
import {
  ApprovalStatus,
  InviteDeliveryChannel,
  MembershipInviteStatus,
  TaskStatus,
  WorkflowNotificationKind
} from "../generated/prisma/enums";
import { AdapterRegistryResolver } from "../integrations/adapter-registry.resolver";
import { IntegrationCredentialsService } from "../integrations/integration-credentials.service";
import { PrismaService } from "../prisma/prisma.service";
import { TasksService } from "../tasks/tasks.service";
import { OperationalIntelligenceService } from "../operational-intelligence/operational-intelligence.service";
import { ManagerService } from "../manager/manager.service";
import { ArtistDeletionService } from "../artists/artist-deletion.service";
import {
  BOOKING_FOLLOW_UPS_SCHEDULED, BOOKING_REPLIES_SYNC,
  type BookingRepliesSyncPort, type CheckedCampaignPitch, type ScheduledCampaignFollowUpsPort
} from "../booking/booking-replies.tokens";
import { APPROVAL_CREATED_EMAIL_WINDOW_MS, decideApprovalEmail } from "./approval-email-plan";
import { MembershipNotifyTargetsService } from "./membership-notify-targets.service";
import { WorkflowEmailService } from "./workflow-email.service";
import { WorkflowNotificationService } from "./workflow-notification.service";
import { WorkflowNotifyPreferenceService } from "./workflow-notify-preference.service";
import { WorkflowTelegramService } from "./workflow-telegram.service";
import { ShowDayReminderService } from "./show-day-reminder.service";
import { isScan, type ScanName } from "../queue/workflow-jobs";
import { runAsJob } from "../queue/job-dev-origin";
import {
  JOBS_PAUSED_REASON,
  OUTBOUND_JOB_NAMES,
  pausedJobArtistIds,
  readBandKillSwitches
} from "../common/band-kill-switches";

function startOfUtcDay(d: Date): Date {
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0)
  );
}

/** Monday 00:00 UTC for the ISO week containing `d`. */
function startOfUtcIsoWeek(d: Date): Date {
  const day = d.getUTCDay();
  const diff = (day + 6) % 7;
  return new Date(
    Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate() - diff,
      0,
      0,
      0,
      0
    )
  );
}

@Injectable()
export class WorkflowJobProcessorService {
  private readonly log = new Logger(WorkflowJobProcessorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly registry: AdapterRegistryResolver,
    private readonly tasks: TasksService,
    private readonly targets: MembershipNotifyTargetsService,
    private readonly notifications: WorkflowNotificationService,
    private readonly email: WorkflowEmailService,
    private readonly prefs: WorkflowNotifyPreferenceService,
    private readonly telegram: WorkflowTelegramService,
    private readonly operationalIntelligence: OperationalIntelligenceService,
    private readonly moduleRef: ModuleRef,
    private readonly showDayReminders: ShowDayReminderService
  ) {}

  async process(job: Job): Promise<Record<string, unknown>> {
    return runAsJob(job, () => this.dispatch(job));
  }

  async bandJobsPaused(artistId: string): Promise<boolean> {
    return (await readBandKillSwitches(this.prisma, artistId)).jobsPaused;
  }

  /** Parent scans only select IDs. No band work or provider calls here. */
  async scanTargets(name: ScanName, now: Date): Promise<string[]> {
    const ids = await this.collectScanTargets(name, now);
    // Match dispatch: pausing background work does not extend the deletion grace period.
    if (name === "band.deletion.execute") return ids;
    const paused = await pausedJobArtistIds(this.prisma, ids);
    return paused.size ? ids.filter((artistId) => !paused.has(artistId)) : ids;
  }

  private async collectScanTargets(name: ScanName, now: Date): Promise<string[]> {
    const db = this.prisma.client;
    switch (name) {
      case "task.check-overdue":
      case "followup.check-stale":
        return (await db.task.groupBy({
          by: ["artistId"],
          where: {
            status: { not: TaskStatus.done },
            ...(name === "task.check-overdue"
              ? { dueAt: { lt: taskOverdueUtcCutoff(now) } }
              : { updatedAt: { lt: new Date(now.getTime() - 86400000) } })
          }
        })).map((row) => row.artistId);
      case "booking-replies.sync":
        if (!this.config.get<boolean>("GMAIL_REPLY_SYNC_ENABLED")) return [];
        return (await db.artistBookingReplySettings.findMany({
          where: { syncEnabled: true }, select: { artistId: true }
        })).map((row) => row.artistId);
      case "manager.schedule.scan":
        return (await db.managerSettings.findMany({
          where: { scheduleEnabled: true, timezone: { not: null } }, select: { artistId: true }
        })).map((row) => row.artistId);
      case "urgent.telegram.scan":
      case "showday.telegram.scan":
        return (await db.artist.findMany({
          where: { telegramUrgentEnabled: true, telegramChatId: { not: null } }, select: { id: true }
        })).map((row) => row.id);
      case "digest.generate.daily":
      case "digest.generate.weekly":
        return (await db.artist.findMany({ select: { id: true } })).map((row) => row.id);
      case "integrations.token-health":
        return this.moduleRef.get(IntegrationCredentialsService, { strict: false }).healthScanTargets();
      case "band.deletion.execute":
        return (await db.artist.findMany({
          where: { deletionRequestedAt: { not: null }, deletionScheduledFor: { lte: now } },
          select: { id: true }
        })).map((row) => row.id);
    }
  }

  private async dispatch(job: Job): Promise<Record<string, unknown>> {
    const artistId = job.data?.artistId;
    if (isScan(job.name) && (typeof artistId !== "string" || !artistId.trim())) {
      throw new Error("Band required for scheduled work");
    }
    if (typeof artistId === "string" && artistId.trim() && job.name !== "band.deletion.execute") {
      const switches = await readBandKillSwitches(this.prisma, artistId);
      if (switches.jobsPaused) {
        return { ok: true, skipped: true, reason: JOBS_PAUSED_REASON };
      }
      if (switches.integrationsPaused && OUTBOUND_JOB_NAMES.has(job.name)) {
        return { ok: true, skipped: true, reason: "integrationsPaused" };
      }
    }
    // A retry after midnight still belongs to the original digest or brief.
    const scheduledAt = new Date(job.data?.windowMs ?? Date.now());
    switch (job.name) {
      case "venue.enrich":
        return this.venueEnrich(job);
      case "research.refresh":
        return this.researchRefresh(job);
      case "invite.send":
        return this.inviteSend(job);
      case "approval.notify":
        return this.approvalNotify(job);
      case "membership.invite_accepted":
        return this.membershipInviteAccepted(job);
      case "integration.connection_changed":
        return this.integrationConnectionChanged(job);
      case "task.check-overdue":
        return this.taskCheckOverdue(artistId, scheduledAt);
      case "followup.check-stale":
        return this.followupCheckStale(artistId, scheduledAt);
      case "digest.generate.daily":
        return this.digestGenerate(artistId, "daily", scheduledAt);
      case "digest.generate.weekly":
        return this.digestGenerate(artistId, "weekly", scheduledAt);
      case "urgent.telegram.scan":
        return this.urgentTelegramScan(artistId);
      case "showday.telegram.scan":
        return this.showDayTelegramScan(artistId, scheduledAt);
      case "booking-replies.sync":
        return this.bookingRepliesSync(artistId);
      case "manager.schedule.scan":
        return this.managerScheduleScan(artistId, scheduledAt);
      case "integrations.token-health":
        return this.tokenHealth(artistId);
      case "band.deletion.execute":
        return this.bandDeletionExecute(artistId, scheduledAt);
    }
    this.log.warn(`unknown job: ${job.name}`);
    return { ok: false, unknown: job.name };
  }

  /** Read-only provider check for one band's stored credentials. Tokens are never logged. */
  private async tokenHealth(artistId: string) {
    const service = this.moduleRef.get(IntegrationCredentialsService, { strict: false });
    const { checks } = await service.checkBand(artistId);
    return {
      ok: true,
      checked: checks.length,
      unhealthy: checks.filter((row) => !row.ok).map((row) => ({ provider: row.provider, status: row.status }))
    };
  }

  private async managerScheduleScan(artistId: string, now: Date) {
    const service = this.moduleRef.get(ManagerService, { strict: false });
    const result = await service.runScheduledBriefScan(now, artistId);
    if (result.failed) throw new Error("Scheduled brief failed");
    return result;
  }

  private async bookingRepliesSync(artistId: string) {
    // A band may opt out while the job is waiting or backing off.
    if (!this.config.get<boolean>("GMAIL_REPLY_SYNC_ENABLED") ||
        !await this.prisma.client.artistBookingReplySettings.findFirst({
          where: { artistId, syncEnabled: true }, select: { artistId: true }
        })) return { ok: true, skipped: true };
    const service = this.moduleRef.get<BookingRepliesSyncPort>(BOOKING_REPLIES_SYNC, { strict: false });
    const followUps = this.moduleRef.get<ScheduledCampaignFollowUpsPort>(BOOKING_FOLLOW_UPS_SCHEDULED, { strict: false });
    const pitches: CheckedCampaignPitch[] = [];
    const result = await service.sync(artistId, undefined, null, (pitch) => pitches.push(pitch));
    const { prepared } = await followUps.prepareScheduled(artistId, pitches);
    if (result.failed) throw new Error("Campaign reply read failed");
    return { ok: true, artists: 1, created: result.created, prepared, failed: 0 };
  }

  private async venueEnrich(job: Job) {
    const venueId = job.data?.venueId as string | undefined;
    const venue = venueId
      ? await this.prisma.client.venue.findUnique({ where: { id: venueId }, select: { artistId: true } })
      : null;
    await this.audit.log({
      artistId: venue?.artistId ?? null,
      aggregateType: "Venue",
      aggregateId: venueId ?? "unknown",
      action: "job.venue_enrich.completed",
      actorLabel: "bullmq",
      metadata: { jobId: job.id, venueId: venueId ?? null }
    });
    return { ok: true };
  }

  private async researchRefresh(job: Job) {
    const artistId = job.data?.artistId as string | undefined;
    const city = job.data?.city as string | undefined;
    await this.audit.log({
      artistId: artistId ?? null,
      aggregateType: "Artist",
      aggregateId: artistId ?? "unknown",
      action: "job.research_refresh.completed",
      actorLabel: "bullmq",
      metadata: { jobId: job.id, city: city ?? null }
    });
    return { ok: true };
  }

  private async inviteSend(job: Job) {
    const inviteId = job.data?.inviteId as string | undefined;
    const artistId = job.data?.artistId as string | undefined;
    const acceptUrl = job.data?.acceptUrl as string | undefined;
    const inviteeEmail = job.data?.inviteeEmail as string | undefined;
    const artistName = job.data?.artistName as string | undefined;
    const role = job.data?.role as string | undefined;
    if (!inviteId || !artistId || !acceptUrl || !inviteeEmail) {
      await this.audit.log({
        artistId: artistId ?? null,
        aggregateType: "membership_invite",
        aggregateId: inviteId ?? "unknown",
        action: "invite.delivery.skipped",
        actorLabel: "bullmq",
        metadata: { reason: "missing_payload" }
      });
      return { ok: false, reason: "missing_payload" };
    }

    const invite = await this.prisma.client.artistMembershipInvite.findFirst({
      where: { id: inviteId, artistId }
    });
    if (!invite || invite.status !== MembershipInviteStatus.pending) {
      await this.audit.log({
        artistId,
        aggregateType: "membership_invite",
        aggregateId: inviteId,
        action: "invite.delivery.skipped",
        actorLabel: "bullmq",
        metadata: { status: invite?.status ?? "not_found" }
      });
      return { ok: true, skipped: true };
    }
    const checkedAt = new Date();
    if (invite.expiresAt <= checkedAt) {
      await this.prisma.client.artistMembershipInvite.updateMany({
        where: {
          id: inviteId,
          artistId,
          status: MembershipInviteStatus.pending,
          expiresAt: { lte: checkedAt }
        },
        data: { status: MembershipInviteStatus.expired }
      });
      await this.audit.log({
        artistId,
        aggregateType: "membership_invite",
        aggregateId: inviteId,
        action: "invite.delivery.skipped",
        actorLabel: "bullmq",
        metadata: { reason: "expired" }
      });
      return { ok: true, skipped: true };
    }

    const subject = `You're invited to join ${artistName ?? "BandDuder"}`;
    const body = [
      `You've been invited to collaborate on ${artistName ?? "an artist workspace"} as ${role ?? "member"}.`,
      "",
      `Accept your invitation here (link expires as shown in BandDuder):`,
      acceptUrl,
      "",
      "If you did not expect this, you can ignore this message."
    ].join("\n");

    try {
      const adapters = await this.registry.resolveForArtist(artistId);
      const r = await adapters.gmail.draftMessage({
        to: inviteeEmail,
        subject,
        body
      });
      const channel =
        adapters.gmail.mode === "real"
          ? InviteDeliveryChannel.gmail_draft
          : InviteDeliveryChannel.mock;
      await this.prisma.client.artistMembershipInvite.update({
        where: { id: inviteId },
        data: {
          deliveredAt: new Date(),
          deliveryChannel: channel,
          deliveryLastError: null
        }
      });
      await this.audit.log({
        artistId,
        aggregateType: "membership_invite",
        aggregateId: inviteId,
        action: "invite.delivery.completed",
        actorLabel: "bullmq",
        metadata: {
          gmailMode: adapters.gmail.mode,
          draftId: r.draftId,
          channel
        }
      });
      return { ok: true, channel };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.prisma.client.artistMembershipInvite.update({
        where: { id: inviteId },
        data: {
          deliveryChannel: InviteDeliveryChannel.failed,
          deliveryLastError: message.slice(0, 500)
        }
      });
      await this.audit.log({
        artistId,
        aggregateType: "membership_invite",
        aggregateId: inviteId,
        action: "invite.delivery.failed",
        actorLabel: "bullmq",
        metadata: { error: message.slice(0, 500) }
      });
      return { ok: false, error: message };
    }
  }

  private async approvalNotify(job: Job) {
    const artistId = job.data?.artistId as string | undefined;
    const approvalId = job.data?.approvalId as string | undefined;
    const event = (job.data?.event as string | undefined) ?? "created";
    if (!artistId || !approvalId) {
      return { ok: false, reason: "missing_payload" };
    }
    const row = await this.prisma.client.approvalRequest.findFirst({
      where: { id: approvalId, artistId }
    });
    if (!row) {
      return { ok: false, reason: "approval_not_found" };
    }

    const { kind, title, body } = this.approvalCopy(row.title, row.actionType, event);
    const recipients = await this.targets.listOwnerAndMembers(artistId);
    if (recipients.length === 0) {
      return { ok: true, skipped: true };
    }
    const prefsMap = await this.prefs.prefsForOperators(
      artistId,
      recipients.map((x) => x.operatorId)
    );
    const inAppRecipients = recipients.filter((r) =>
      this.prefs.channelAllows(kind, "inApp", prefsMap.get(r.operatorId)!)
    );
    if (inAppRecipients.length > 0) {
      await this.notifications.createForRecipients({
        artistId,
        recipients: inAppRecipients,
        kind,
        title,
        body,
        metadata: {
          approvalId,
          event,
          status: row.status,
          actionType: row.actionType,
          href: "/approvals"
        }
      });
    }
    const emailRecipients = recipients.filter((r) =>
      this.prefs.channelAllows(kind, "email", prefsMap.get(r.operatorId)!)
    );
    const emailDecision =
      emailRecipients.length === 0
        ? null
        : await decideApprovalEmail(event, { title, body }, {
            recentCreatedDraft: async () =>
              (await this.prisma.client.auditEvent.count({
                where: {
                  artistId,
                  action: "workflow.email.approval_notify",
                  createdAt: { gte: new Date(Date.now() - APPROVAL_CREATED_EMAIL_WINDOW_MS) },
                  metadata: { path: ["event"], equals: "created" }
                }
              })) > 0,
            pendingCount: () =>
              this.prisma.client.approvalRequest.count({
                where: { artistId, status: { in: [ApprovalStatus.pending, ApprovalStatus.proposed] } }
              })
          });
    if (emailDecision?.send) {
      for (const r of emailRecipients) {
        try {
          await this.email.draftForOperatorIfEnabled({
            artistId,
            recipient: r,
            subject: emailDecision.subject,
            body: emailDecision.body,
            auditAction: "workflow.email.approval_notify",
            auditMetadata: { approvalId, event, actionType: row.actionType }
          });
        } catch {
          /* logged in email service */
        }
      }
    }
    await this.audit.log({
      artistId,
      aggregateType: "ApprovalRequest",
      aggregateId: approvalId,
      action: "workflow.approval_notified",
      actorLabel: "bullmq",
      metadata: { event, recipientCount: recipients.length }
    });
    if (event === "failed") {
      await this.telegram.trySendApprovalFailed({
        artistId,
        approvalId,
        title: row.title,
        actionType: row.actionType
      });
    }
    return { ok: true, event };
  }

  private async showDayTelegramScan(artistId: string, now: Date) {
    const r = await this.showDayReminders.scanArtist(artistId, now);
    await this.audit.log({
      artistId,
      aggregateType: "Artist",
      aggregateId: "showday_telegram_scan",
      action: "automation.telegram.showday_scan",
      actorLabel: "bullmq",
      metadata: { events: r.events, sends: r.sends }
    });
    return { ok: true, ...r };
  }

  private async urgentTelegramScan(artistId: string) {
    const r = await this.operationalIntelligence.runUrgentTelegramScan(
      this.telegram, artistId
    );
    await this.audit.log({
      artistId,
      aggregateType: "Artist",
      aggregateId: "urgent_telegram_scan",
      action: "automation.telegram.scan",
      actorLabel: "bullmq",
      metadata: { artists: r.artists, sends: r.sends }
    });
    return { ok: true, ...r };
  }

  private approvalCopy(
    title: string,
    actionType: string,
    event: string
  ): { kind: WorkflowNotificationKind; title: string; body: string } {
    switch (event) {
      case "approved":
        return {
          kind: WorkflowNotificationKind.approval_approved,
          title: `Approval approved: ${title}`,
          body: `"${title}" (${actionType}) was approved. Review its current status in BandDuder.`
        };
      case "rejected":
        return {
          kind: WorkflowNotificationKind.approval_rejected,
          title: `Approval rejected: ${title}`,
          body: `"${title}" (${actionType}) was rejected.`
        };
      case "executed":
        return {
          kind: WorkflowNotificationKind.approval_executed,
          title: `Approval executed: ${title}`,
          body: `"${title}" (${actionType}) finished execution successfully.`
        };
      case "failed":
        return {
          kind: WorkflowNotificationKind.approval_failed,
          title: `Approval execution failed: ${title}`,
          body: `Execution failed for "${title}" (${actionType}). Open the approval in BandDuder for details.`
        };
      default:
        return {
          kind: WorkflowNotificationKind.approval_created,
          title: `New approval: ${title}`,
          body: `An approval was created: "${title}" (${actionType}). Please review in BandDuder.`
        };
    }
  }

  private async membershipInviteAccepted(job: Job) {
    const artistId = job.data?.artistId as string | undefined;
    const inviteeEmail = job.data?.inviteeEmail as string | undefined;
    const role = job.data?.role as string | undefined;
    if (!artistId || !inviteeEmail) {
      return { ok: false, reason: "missing_payload" };
    }
    const recipients = await this.targets.listOwners(artistId);
    const title = "Invitation accepted";
    const body = `${inviteeEmail} accepted an invitation and joined as ${role ?? "member"}.`;
    const kind = WorkflowNotificationKind.membership_invite_accepted;
    const prefsMap = await this.prefs.prefsForOperators(
      artistId,
      recipients.map((x) => x.operatorId)
    );
    const inAppRecipients = recipients.filter((r) =>
      this.prefs.channelAllows(kind, "inApp", prefsMap.get(r.operatorId)!)
    );
    if (inAppRecipients.length > 0) {
      await this.notifications.createForRecipients({
        artistId,
        recipients: inAppRecipients,
        kind,
        title,
        body,
        metadata: { inviteeEmail, role }
      });
    }
    for (const r of recipients) {
      if (!this.prefs.channelAllows(kind, "email", prefsMap.get(r.operatorId)!)) {
        continue;
      }
      try {
        await this.email.draftForOperatorIfEnabled({
          artistId,
          recipient: r,
          subject: title,
          body,
          auditAction: "workflow.email.invite_accepted",
          auditMetadata: { inviteeEmail, role }
        });
      } catch {
        /* logged in email service */
      }
    }
    await this.audit.log({
      artistId,
      aggregateType: "membership_invite",
      aggregateId: inviteeEmail,
      action: "workflow.invite_accepted_notified",
      actorLabel: "bullmq",
      metadata: { role, ownerCount: recipients.length }
    });
    return { ok: true };
  }

  private async integrationConnectionChanged(job: Job) {
    const artistId = job.data?.artistId as string | undefined;
    const provider = (job.data?.provider as string | undefined) ?? "unknown";
    if (!artistId) {
      return { ok: false, reason: "missing_payload" };
    }
    const recipients = await this.targets.listOwnerAndMembers(artistId);
    const title = "Integration connection updated";
    const body = `The ${provider} connection for this artist was updated. Verify integrations in BandDuder.`;
    const kind = WorkflowNotificationKind.integration_connection_changed;
    const prefsMap = await this.prefs.prefsForOperators(
      artistId,
      recipients.map((x) => x.operatorId)
    );
    const inAppRecipients = recipients.filter((r) =>
      this.prefs.channelAllows(kind, "inApp", prefsMap.get(r.operatorId)!)
    );
    if (inAppRecipients.length > 0) {
      await this.notifications.createForRecipients({
        artistId,
        recipients: inAppRecipients,
        kind,
        title,
        body,
        metadata: { provider }
      });
    }
    for (const r of recipients) {
      if (!this.prefs.channelAllows(kind, "email", prefsMap.get(r.operatorId)!)) {
        continue;
      }
      try {
        await this.email.draftForOperatorIfEnabled({
          artistId,
          recipient: r,
          subject: title,
          body,
          auditAction: "workflow.email.integration_changed",
          auditMetadata: { provider }
        });
      } catch {
        /* logged in email service */
      }
    }
    await this.audit.log({
      artistId,
      aggregateType: "IntegrationConnection",
      aggregateId: provider,
      action: "workflow.integration_notified",
      actorLabel: "bullmq",
      metadata: { provider, recipientCount: recipients.length }
    });
    return { ok: true };
  }

  private async taskCheckOverdue(artistId: string, now: Date) {
    const utcDayStart = taskOverdueUtcCutoff(now);
    let notified = 0;
    const digestKind = WorkflowNotificationKind.task_overdue_digest;
    const artist = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: { workflowOverdueGraceDays: true }
    });
    const overdue = await this.tasks.overdueByDueDate(
      artistId,
      artist?.workflowOverdueGraceDays ?? null,
      now
    );
    if (!overdue.length) return { ok: true, artists: 1, notifiedOperators: 0 };
    const recipients = await this.targets.listOwnerAndMembers(artistId);
    const prefsMap = await this.prefs.prefsForOperators(
      artistId,
      recipients.map((x) => x.operatorId)
    );
    const lines = overdue
      .slice(0, 12)
      .map((t) => `- ${t.title}${t.dueAt ? ` (due ${t.dueAt.toISOString().slice(0, 10)})` : ""}`);
    const title = `${overdue.length} overdue task(s)`;
    const body = [
      `BandDuder automation: you have ${overdue.length} overdue task(s).`,
      "",
      ...lines,
      overdue.length > 12 ? `\n… and ${overdue.length - 12} more` : ""
    ].join("\n");
    for (const r of recipients) {
      const pref = prefsMap.get(r.operatorId)!;
      const allowInApp = this.prefs.channelAllows(digestKind, "inApp", pref);
      const allowEmail = this.prefs.channelAllows(digestKind, "email", pref);
      if (!allowInApp && !allowEmail) {
        continue;
      }
      const already = await this.notifications.hasDigestToday(
        artistId,
        r.operatorId,
        digestKind,
        utcDayStart
      );
      if (already) {
        continue;
      }
      if (allowInApp) {
        await this.notifications.createForRecipients({
          artistId,
          recipients: [r],
          kind: digestKind,
          title,
          body,
          metadata: { taskCount: overdue.length }
        });
      }
      if (allowEmail) {
        try {
          await this.email.draftForOperatorIfEnabled({
            artistId,
            recipient: r,
            subject: title,
            body,
            auditAction: "workflow.email.task_overdue_digest",
            auditMetadata: { taskCount: overdue.length }
          });
        } catch {
          /* logged */
        }
      }
      notified += 1;
    }
    await this.audit.log({
      artistId,
      aggregateType: "Task",
      aggregateId: "overdue_scan",
      action: "automation.task_overdue.scan",
      actorLabel: "bullmq",
      metadata: { taskCount: overdue.length, artistsProcessed: 1 }
    });
    return { ok: true, artists: 1, notifiedOperators: notified };
  }

  private async followupCheckStale(artistId: string, now: Date) {
    const globalStale = this.config.get<number>("WORKFLOW_STALE_FOLLOWUP_DAYS") ?? 7;
    const dayStart = startOfUtcDay(now);
    let notified = 0;
    const digestKind = WorkflowNotificationKind.followup_stale_digest;
    const artist = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: { workflowStaleFollowupDays: true }
    });
    const staleDays =
      artist?.workflowStaleFollowupDays ?? globalStale;
    const stale = await this.tasks.followUpsOlderThan(artistId, staleDays);
    if (!stale.length) return { ok: true, artists: 1, notifiedOperators: 0 };
    const recipients = await this.targets.listOwnerAndMembers(artistId);
    const prefsMap = await this.prefs.prefsForOperators(
      artistId,
      recipients.map((x) => x.operatorId)
    );
    const lines = stale.slice(0, 12).map((t) => `- ${t.title}`);
    const title = `${stale.length} stale follow-up(s)`;
    const body = [
      `BandDuder automation: ${stale.length} incomplete task(s) have not been updated in ${staleDays}+ days.`,
      "",
      ...lines,
      stale.length > 12 ? `\n… and ${stale.length - 12} more` : ""
    ].join("\n");
    for (const r of recipients) {
      const pref = prefsMap.get(r.operatorId)!;
      const allowInApp = this.prefs.channelAllows(digestKind, "inApp", pref);
      const allowEmail = this.prefs.channelAllows(digestKind, "email", pref);
      if (!allowInApp && !allowEmail) {
        continue;
      }
      const already = await this.notifications.hasDigestToday(
        artistId,
        r.operatorId,
        digestKind,
        dayStart
      );
      if (already) {
        continue;
      }
      if (allowInApp) {
        await this.notifications.createForRecipients({
          artistId,
          recipients: [r],
          kind: digestKind,
          title,
          body,
          metadata: { taskCount: stale.length, staleDays }
        });
      }
      if (allowEmail) {
        try {
          await this.email.draftForOperatorIfEnabled({
            artistId,
            recipient: r,
            subject: title,
            body,
            auditAction: "workflow.email.followup_stale_digest",
            auditMetadata: { taskCount: stale.length, staleDays }
          });
        } catch {
          /* logged */
        }
      }
      notified += 1;
    }
    await this.audit.log({
      artistId,
      aggregateType: "Task",
      aggregateId: "stale_scan",
      action: "automation.followup_stale.scan",
      actorLabel: "bullmq",
      metadata: { taskCount: stale.length, staleDays }
    });
    return { ok: true, artists: 1, notifiedOperators: notified };
  }

  private async digestGenerate(
    artistId: string,
    cadence: "daily" | "weekly",
    now: Date
  ): Promise<Record<string, unknown>> {
    const windowStart =
      cadence === "daily" ? startOfUtcDay(now) : startOfUtcIsoWeek(now);
    const kind =
      cadence === "daily"
        ? WorkflowNotificationKind.digest_daily
        : WorkflowNotificationKind.digest_weekly;
    const globalStale =
      this.config.get<number>("WORKFLOW_STALE_FOLLOWUP_DAYS") ?? 7;
    const artist = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: {
        id: true,
        name: true,
        workflowOverdueGraceDays: true,
        workflowStaleFollowupDays: true,
        workflowPendingApprovalDays: true
      }
    });
    let digestSent = 0;

    if (!artist) return { ok: true, skipped: true };
    const staleDays =
      artist.workflowStaleFollowupDays ?? globalStale;
    const overdue = await this.tasks.overdueByDueDate(
      artist.id,
      artist.workflowOverdueGraceDays ?? null,
      now
    );
    const stale = await this.tasks.followUpsOlderThan(artist.id, staleDays);

    const pendingCutoffDays = artist.workflowPendingApprovalDays ?? 0;
    const pendingBranch: Prisma.ApprovalRequestWhereInput = {
      status: { in: [ApprovalStatus.proposed, ApprovalStatus.pending] }
    };
    if (pendingCutoffDays > 0) {
      pendingBranch.createdAt = {
        lt: new Date(now.getTime() - pendingCutoffDays * 86400000)
      };
    }
    const approvalRows = await this.prisma.client.approvalRequest.findMany({
      where: {
        artistId: artist.id,
        OR: [
          pendingBranch,
          { status: ApprovalStatus.approved },
          { status: ApprovalStatus.failed }
        ]
      },
      include: {
        reconciliations: {
          select: { outcome: true, createdAt: true }
        }
      },
      orderBy: { updatedAt: "asc" }
    });
    const approvalWorkQueue = partitionApprovalLifecycle(approvalRows);

    const weekAgo = new Date(now.getTime() - 7 * 86400000);
    const recentInvites =
      await this.prisma.client.artistMembershipInvite.findMany({
        where: { artistId: artist.id, createdAt: { gte: weekAgo } },
        orderBy: { createdAt: "desc" },
        take: 5
      });
    const recentAudit = await this.prisma.client.auditEvent.findMany({
      where: { artistId: artist.id, createdAt: { gte: weekAgo } },
      orderBy: { createdAt: "desc" },
      take: 6
    });

    const recipients = await this.targets.listOwnerAndMembers(artist.id);
    const prefsMap = await this.prefs.prefsForOperators(
      artist.id,
      recipients.map((x) => x.operatorId)
    );

    for (const r of recipients) {
      const p = prefsMap.get(r.operatorId)!;
      if (!this.prefs.digestEnabled(p, cadence)) {
        continue;
      }
      const dup = await this.notifications.hasNotificationSince(
        artist.id,
        r.operatorId,
        kind,
        windowStart
      );
      if (dup) {
        continue;
      }

      const sections: string[] = [];
      if (
        this.prefs.includeDigestSection(p, "overdueTasks") &&
        overdue.length > 0
      ) {
        const lines = overdue
          .slice(0, 8)
          .map(
            (t) =>
              `- ${t.title}${t.dueAt ? ` (due ${t.dueAt.toISOString().slice(0, 10)})` : ""}`
          );
        sections.push(
          `Overdue tasks (${overdue.length})`,
          ...lines,
          ...(overdue.length > 8 ? [`… and ${overdue.length - 8} more`] : [])
        );
      }
      if (
        this.prefs.includeDigestSection(p, "staleFollowUps") &&
        stale.length > 0
      ) {
        const lines = stale.slice(0, 8).map((t) => `- ${t.title}`);
        sections.push(
          `Stale follow-ups (${stale.length}, ${staleDays}+ days without update)`,
          ...lines,
          ...(stale.length > 8 ? [`… and ${stale.length - 8} more`] : [])
        );
      }
      const includeApprovals = this.prefs.includeDigestSection(
        p,
        "approvals"
      );
      let hasApprovalSection = false;
      if (
        includeApprovals &&
        approvalWorkQueue.needsReconciliation.length > 0
      ) {
        hasApprovalSection = true;
        sections.push(
          `Approval outcomes needing reconciliation (${approvalWorkQueue.needsReconciliation.length})`,
          ...approvalWorkQueue.needsReconciliation.slice(0, 8).map((a) =>
            approvalLifecycleStage(a) === "execution_unknown"
              ? `- ${a.title} (provider outcome unknown; do not retry)`
              : `- ${a.title} (failed; verify before any replacement)`
          )
        );
      }
      if (includeApprovals && approvalWorkQueue.readyToExecute.length > 0) {
        hasApprovalSection = true;
        sections.push(
          `Approved and ready for execution (${approvalWorkQueue.readyToExecute.length})`,
          ...approvalWorkQueue.readyToExecute
            .slice(0, 8)
            .map((a) => `- ${a.title}`)
        );
      }
      if (includeApprovals && approvalWorkQueue.pendingDecision.length > 0) {
        hasApprovalSection = true;
        sections.push(
          `Pending approval decisions (${approvalWorkQueue.pendingDecision.length})`,
          ...approvalWorkQueue.pendingDecision
            .slice(0, 8)
            .map((a) => `- ${a.title} (${a.status})`)
        );
      }
      if (
        includeApprovals &&
        approvalWorkQueue.approvedNotExecutable.length > 0
      ) {
        hasApprovalSection = true;
        sections.push(
          `Approved status to review (${approvalWorkQueue.approvedNotExecutable.length})`,
          ...approvalWorkQueue.approvedNotExecutable
            .slice(0, 8)
            .map((a) => `- ${a.title} (no executable BandDuder action)`)
        );
      }
      if (
        this.prefs.includeDigestSection(p, "invites") &&
        recentInvites.length > 0
      ) {
        sections.push(
          `Recent invites`,
          ...recentInvites.map((i) => `- ${i.email} (${i.status})`)
        );
      }
      const wantActivity =
        this.prefs.includeDigestSection(p, "invites") ||
        this.prefs.includeDigestSection(p, "approvals");
      if (wantActivity && recentAudit.length > 0) {
        sections.push(
          `Recent activity`,
          ...recentAudit.map(
            (e) => `- ${e.action} · ${e.aggregateType} (${e.createdAt.toISOString().slice(0, 10)})`
          )
        );
      }

      if (sections.length === 0) {
        continue;
      }

      const title = `BandDuder ${cadence} digest - ${artist.name}`;
      const body = sections.join("\n\n");
      await this.notifications.createForRecipients({
        artistId: artist.id,
        recipients: [r],
        kind,
        title,
        body,
        metadata: {
          cadence,
          sectionBlocks: sections.length,
          href: hasApprovalSection ? "/approvals" : "/dashboard"
        }
      });
      try {
        await this.email.draftForOperatorIfEnabled({
          artistId: artist.id,
          recipient: r,
          subject: title,
          body,
          auditAction:
            cadence === "daily"
              ? "workflow.email.digest_daily"
              : "workflow.email.digest_weekly",
          auditMetadata: { cadence }
        });
      } catch {
        /* logged */
      }
      digestSent += 1;
    }

    if (digestSent > 0) {
      await this.audit.log({
        artistId: artist.id,
        aggregateType: "Artist",
        aggregateId: artist.id,
        action:
          cadence === "daily"
            ? "automation.digest.daily"
            : "automation.digest.weekly",
        actorLabel: "bullmq",
        metadata: { digestCount: digestSent, cadence }
      });
    }
    return { ok: true, cadence, artists: 1, digestSent };
  }

  private async bandDeletionExecute(artistId: string, scheduledAt: Date) {
    const deletion = this.moduleRef?.get(ArtistDeletionService, { strict: false });
    if (!deletion) throw new Error("Band deletion is unavailable");
    return deletion.executeDue(artistId, scheduledAt);
  }
}

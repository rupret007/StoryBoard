import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { closeRedisQuietly, withDeadline } from "../common/shutdown";
import { reportFailedJob } from "../observability/sentry";
import { assertJobDevMarker, runAsJob, stampJobDevOrigin } from "./job-dev-origin";
import { WorkflowJobProcessorService } from "../workflow-automation/workflow-job-processor.service";
import {
  approvalNotifyJobId,
  inviteSendJobId,
  type ApprovalNotifyEvent
} from "./storyboard-job-ids";

export const STORYBOARD_ENRICHMENT_QUEUE = "storyboard-enrichment";
export const BOOKING_AGENT_RUN_JOB = "booking-agent.run";
const bookingAgentSchedulePrefix = "booking-agent-run-";

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const ONE_DAY_MS = 86400000;
const SEVEN_DAYS_MS = 7 * ONE_DAY_MS;
const JOB_COUNTS_TIMEOUT_MS = 1000;

@Injectable()
export class StoryboardQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(StoryboardQueueService.name);
  private connection?: Redis;
  private worker?: Worker;
  private pendingJobCounts: Promise<Record<string, number> | null> | undefined;
  bookingAgentRunner?: (artistId: string) => Promise<unknown>;
  /** Present after module initialization, including with the worker disabled. */
  queue?: Queue;

  constructor(
    private readonly config: ConfigService,
    private readonly jobProcessor: WorkflowJobProcessorService
  ) {}

  onModuleInit() {
    const url = this.config.getOrThrow<string>("REDIS_URL");
    this.connection = new Redis(url, { maxRetriesPerRequest: null });
    this.queue = new Queue(STORYBOARD_ENRICHMENT_QUEUE, {
      connection: this.connection
    });

    const repeatMs =
      this.config.get<number>("WORKFLOW_AUTOMATION_REPEAT_MS") ?? SIX_HOURS_MS;
    const digestDailyMs =
      this.config.get<number>("WORKFLOW_DIGEST_DAILY_MS") ?? ONE_DAY_MS;
    const digestWeeklyMs =
      this.config.get<number>("WORKFLOW_DIGEST_WEEKLY_MS") ?? SEVEN_DAYS_MS;
    const replySyncMs = this.config.get<number>("GMAIL_REPLY_SYNC_REPEAT_MS") ?? 15 * 60 * 1000;
    const managerScheduleScanMs = this.config.get<number>("MANAGER_SCHEDULE_SCAN_MS") ?? FIFTEEN_MINUTES_MS;

    if (this.config.get<string>("ENABLE_QUEUE_WORKER") !== "false") {
      // Startup has no HTTP request. Stamp these false so they are ordinary
      // jobs, and any child they queue inherits that.
      const background = () => stampJobDevOrigin({});
      void this.queue
        .add(
          "task.check-overdue",
          background(),
          {
            repeat: { every: repeatMs },
            jobId: "repeat-task-check-overdue"
          }
        )
        .catch((e) =>
          this.log.warn(`schedule task.check-overdue failed: ${String(e)}`)
        );
      if (this.config.get<boolean>("GMAIL_REPLY_SYNC_ENABLED")) void this.queue.add("booking-replies.sync", background(), { repeat: { every: replySyncMs }, jobId: "repeat-booking-replies-sync" }).catch((e) => this.log.warn(`schedule booking-replies.sync failed: ${String(e)}`));
      void this.queue
        .add(
          "followup.check-stale",
          background(),
          {
            repeat: { every: repeatMs },
            jobId: "repeat-followup-check-stale"
          }
        )
        .catch((e) =>
          this.log.warn(`schedule followup.check-stale failed: ${String(e)}`)
        );
      void this.queue
        .add(
          "urgent.telegram.scan",
          background(),
          {
            repeat: { every: repeatMs },
            jobId: "repeat-urgent-telegram-scan"
          }
        )
        .catch((e) =>
          this.log.warn(`schedule urgent.telegram.scan failed: ${String(e)}`)
        );
      void this.queue
        .add(
          "digest.generate.daily",
          background(),
          {
            repeat: { every: digestDailyMs },
            jobId: "repeat-digest-daily"
          }
        )
        .catch((e) =>
          this.log.warn(`schedule digest.generate.daily failed: ${String(e)}`)
        );
      void this.queue
        .add(
          "digest.generate.weekly",
          background(),
          {
            repeat: { every: digestWeeklyMs },
            jobId: "repeat-digest-weekly"
          }
        )
        .catch((e) =>
          this.log.warn(`schedule digest.generate.weekly failed: ${String(e)}`)
        );
      void this.queue
        .add(
          "manager.schedule.scan",
          background(),
          {
            repeat: { every: managerScheduleScanMs },
            jobId: "repeat-manager-schedule-scan"
          }
        )
        .catch((e) =>
          this.log.warn(`schedule manager.schedule.scan failed: ${String(e)}`)
        );
    }

    if (this.config.get<string>("ENABLE_QUEUE_WORKER") === "false") {
      return;
    }
    this.worker = new Worker(
      STORYBOARD_ENRICHMENT_QUEUE,
      async (job) => runAsJob(job, () => job.name === BOOKING_AGENT_RUN_JOB
        ? this.runScheduledBookingAgent(job.data.artistId)
        : this.jobProcessor.process(job)),
      { connection: this.connection }
    );
    this.worker.on("failed", reportFailedJob);
  }

  bookingAgentSchedulerEnabled() {
    return this.config.get<boolean>("BOOKING_AGENT_SCHEDULER_ENABLED") === true;
  }

  runScheduledBookingAgent(artistId: unknown) {
    if (!this.bookingAgentSchedulerEnabled() || typeof artistId !== "string" || !artistId) return;
    return this.bookingAgentRunner?.(artistId);
  }

  async syncBookingAgentSchedule(artistId: string, active: boolean) {
    const key = bookingAgentSchedulePrefix + artistId;
    if (active && this.bookingAgentSchedulerEnabled()) {
      const data = stampJobDevOrigin({ artistId });
      assertJobDevMarker(data);
      await this.queue?.upsertJobScheduler(key, { every: FIFTEEN_MINUTES_MS }, {
        name: BOOKING_AGENT_RUN_JOB, data, opts: { removeOnComplete: true, removeOnFail: 100 }
      });
    } else {
      await this.queue?.removeJobScheduler(key);
    }
  }

  async scheduledBookingAgentArtists() {
    return (await this.queue?.getJobSchedulers() ?? [])
      .filter(({ key }) => key.startsWith(bookingAgentSchedulePrefix))
      .map(({ key }) => key.slice(bookingAgentSchedulePrefix.length));
  }

  /**
   * Drops schedules a Dev login session armed. Startup calls this before it
   * rewrites the rest, so those bands are not re-armed without the stamp.
   */
  async clearDevLoginBookingAgentSchedules(): Promise<string[]> {
    const rows = await this.queue?.getJobSchedulers() ?? [];
    const cleared: string[] = [];
    for (const row of rows) {
      if (!row.key.startsWith(bookingAgentSchedulePrefix)) continue;
      const data = row.template?.data as { originatedFromDevLogin?: unknown } | undefined;
      if (data?.originatedFromDevLogin !== true) continue;
      await this.queue?.removeJobScheduler(row.key);
      const artistId = row.key.slice(bookingAgentSchedulePrefix.length);
      cleared.push(artistId);
      this.log.warn(`cleared dev-login booking agent schedule for artist ${artistId}`);
    }
    return cleared;
  }

  /**
   * Every newly queued job carries `originatedFromDevLogin` and
   * `jobPayloadVersion`. A request uses that session. A running job passes its
   * stamp to children. A queue with no session is stamped false.
   */
  private async addJob(name: string, data: Record<string, unknown>, opts?: Parameters<Queue["add"]>[2]) {
    if (!this.queue) return;
    const stamped = stampJobDevOrigin(data);
    assertJobDevMarker(stamped);
    await this.queue.add(name, stamped, opts);
  }

  async enqueueVenueEnrich(venueId: string) {
    await this.addJob("venue.enrich", { venueId });
  }

  async enqueueResearchRefresh(artistId: string, city?: string) {
    await this.addJob("research.refresh", { artistId, city });
  }

  async enqueueInviteSend(input: {
    inviteId: string;
    artistId: string;
    acceptUrl: string;
    inviteeEmail: string;
    artistName: string;
    role: string;
  }) {
    await this.addJob("invite.send", { ...input }, { jobId: inviteSendJobId(input.inviteId) });
  }

  async enqueueApprovalNotify(input: {
    artistId: string;
    approvalId: string;
    event: ApprovalNotifyEvent;
    occurredAtMs?: number;
  }) {
    const occurredAtMs = input.occurredAtMs ?? Date.now();
    await this.addJob(
      "approval.notify",
      { artistId: input.artistId, approvalId: input.approvalId, event: input.event },
      { jobId: approvalNotifyJobId(input.approvalId, input.event, occurredAtMs) }
    );
  }

  async enqueueMembershipInviteAccepted(input: {
    artistId: string;
    inviteeEmail: string;
    role: string;
  }) {
    await this.addJob("membership.invite_accepted", { ...input });
  }

  async enqueueIntegrationConnectionChanged(input: {
    artistId: string;
    provider: string;
  }) {
    await this.addJob("integration.connection_changed", { ...input });
  }

  readiness() {
    return {
      redis: this.connection?.status === "ready",
      workerEnabled: this.config.get<string>("ENABLE_QUEUE_WORKER") !== "false",
      workerRunning: Boolean(this.worker)
    };
  }

  async jobCounts() {
    const queue = this.queue;
    if (!queue || this.connection?.status !== "ready") return null;

    // Redis may keep a command pending during reconnect. Share the result with
    // later polls until the command settles, even after the response deadline.
    this.pendingJobCounts ??= new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(null), JOB_COUNTS_TIMEOUT_MS);
      void queue.getJobCounts().catch(() => null).then((counts) => {
        clearTimeout(timeout);
        this.pendingJobCounts = undefined;
        resolve(counts);
      });
    });
    return this.pendingJobCounts;
  }

  /** About 3 s in total: 2 s for BullMQ, then 1 s for the shared connection. */
  async onModuleDestroy() {
    // Without Redis, a graceful worker close waits for jobs it can never
    // acknowledge. BullMQ ignores a later force call, so decide up front.
    const force = this.connection?.status !== "ready";
    const closed = await withDeadline((async () => {
      await this.worker?.close(force);
      await this.queue?.close();
    })(), 2000);
    if (!closed) this.log.warn("Queue did not close in time; dropping the Redis connection");
    await closeRedisQuietly(this.connection, 1000);
  }
}

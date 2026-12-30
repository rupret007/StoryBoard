import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { type Job, Queue, UnrecoverableError, Worker } from "bullmq";
import Redis from "ioredis";
import { closeRedisQuietly, withDeadline } from "../common/shutdown";
import { captureApiError, reportFailedJob } from "../observability/sentry";
import {
  buildQueueHealthSnapshot,
  detectStuckQueue,
  nextStuckQueueAlert,
  stuckQueueThresholdMs,
  type QueueHealthSnapshot,
  type StuckQueueAlertState
} from "../health-release";
import { assertJobDevMarker, runAsJob, stampJobDevOrigin } from "./job-dev-origin";
import { bandJobOptions, isScan, jobOptions, scanIds, type ScanName } from "./workflow-jobs";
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
const STUCK_QUEUE_CHECK_MS = 60 * 1000;
const SHOW_DAY_SCAN_MS = 5 * 60 * 1000;

@Injectable()
export class StoryboardQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(StoryboardQueueService.name);
  private connection?: Redis;
  private worker?: Worker;
  private pendingJobCounts: Promise<Record<string, number> | null> | undefined;
  private lastCompletedAtMs: number | null = null;
  private stuckAlert: StuckQueueAlertState = { firing: false, lastFiredAtMs: null };
  private stuckTimer?: ReturnType<typeof setInterval>;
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
    const tokenHealthMs = this.config.get<number>("INTEGRATION_TOKEN_HEALTH_MS") ?? ONE_DAY_MS;

    if (this.config.get<string>("ENABLE_QUEUE_WORKER") === "false") return;

    const intervals: Record<ScanName, number> = {
      "task.check-overdue": repeatMs,
      "followup.check-stale": repeatMs,
      "urgent.telegram.scan": repeatMs,
      "showday.telegram.scan": this.config.get<number>("SHOW_DAY_SCAN_MS") ?? SHOW_DAY_SCAN_MS,
      "digest.generate.daily": digestDailyMs,
      "digest.generate.weekly": digestWeeklyMs,
      "manager.schedule.scan": managerScheduleScanMs,
      "booking-replies.sync": replySyncMs,
      "integrations.token-health": tokenHealthMs,
      "band.deletion.execute": ONE_DAY_MS
    };
    for (const name of Object.keys(intervals) as ScanName[]) {
      if (name === "booking-replies.sync" && !this.config.get<boolean>("GMAIL_REPLY_SYNC_ENABLED")) continue;
      void this.addJob(name, {}, { repeat: { every: intervals[name] }, jobId: scanIds[name] })
        .catch(() => this.log.warn(`Could not schedule ${name}`));
    }

    this.worker = this.createWorker(this.queue.name, this.connection);
    this.worker.on("failed", reportFailedJob);
    this.worker.on("completed", () => {
      this.lastCompletedAtMs = Date.now();
    });
    this.stuckTimer = setInterval(() => {
      void this.evaluateStuckQueueAlert();
    }, STUCK_QUEUE_CHECK_MS);
    this.stuckTimer.unref?.();
  }

  private createWorker(name: string, connection: Redis) {
    return new Worker(
      name,
      (job) => this.processJob(job),
      { connection, concurrency: 8 }
    );
  }

  private processJob(job: Job) {
    return runAsJob(job, async () => {
      // A stalled job can be started again even when attempts is one.
      if ((job.attemptsStarted > 1 || job.attemptsMade > 0) && jobOptions(job.name).attempts === 1) {
        throw new UnrecoverableError("Refusing to repeat a one-shot operation");
      }
      if (job.name === BOOKING_AGENT_RUN_JOB) {
        const artistId = job.data?.artistId;
        if (typeof artistId === "string" && artistId && await this.jobProcessor.bandJobsPaused?.(artistId)) {
          return { ok: true, skipped: true, reason: "jobsPaused" };
        }
        return this.runScheduledBookingAgent(artistId);
      }
      if (isScan(job.name) && job.opts.repeat) return this.fanOut(job.name, job);
      return this.jobProcessor.process(job);
    });
  }

  private async fanOut(name: ScanName, job: Job) {
    if (!this.queue) throw new Error("Queue unavailable");
    // BullMQ records the scheduled occurrence in prevMillis. Retries keep
    // that instant even across midnight and never wait for child execution.
    const windowMs = job.opts.prevMillis ?? job.timestamp + job.delay;
    const artists = await this.jobProcessor.scanTargets(name, new Date(windowMs));
    const children = artists.map((artistId) => ({
      name,
      data: stampJobDevOrigin({ artistId, windowMs }),
      opts: bandJobOptions(name, artistId, windowMs)
    }));
    if (children.length) await this.queue.addBulk(children);
    return { artists: children.length };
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
        name: BOOKING_AGENT_RUN_JOB, data, opts: { ...jobOptions(BOOKING_AGENT_RUN_JOB), removeOnComplete: true }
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
    await this.queue.add(name, stamped, { ...jobOptions(name), ...opts });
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

  async recentFailures() {
    if (!this.queue || this.connection?.status !== "ready") return null;
    const read = this.queue.getFailed(0, 99).catch(() => null);
    if (!await withDeadline(read, JOB_COUNTS_TIMEOUT_MS)) return null;
    const rows = await read;
    return rows?.filter(Boolean).map((job) => ({
      name: job.name,
      artistId: typeof job.data?.artistId === "string" ? job.data.artistId : null,
      attempts: Number.isSafeInteger(job.attemptsMade) ? job.attemptsMade : 0,
      failedAt: typeof job.finishedOn === "number" ? new Date(job.finishedOn).toISOString() : null
    })) ?? null;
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

  async healthSnapshot(nowMs = Date.now()): Promise<QueueHealthSnapshot | null> {
    const counts = await this.jobCounts();
    if (!counts) return null;
    const thresholdMs = stuckQueueThresholdMs(this.config.get<string | number>("STUCK_QUEUE_THRESHOLD_MS"));
    const ages = await this.oldestJobAges();
    const readiness = this.readiness();
    const stuck = detectStuckQueue({
      nowMs,
      thresholdMs,
      waiting: counts.waiting ?? 0,
      delayed: counts.delayed ?? 0,
      active: counts.active ?? 0,
      oldestWaitingAtMs: ages.oldestWaitingAtMs,
      oldestActiveAtMs: ages.oldestActiveAtMs,
      lastCompletedAtMs: this.lastCompletedAtMs,
      workerEnabled: readiness.workerEnabled,
      workerRunning: readiness.workerRunning
    });
    return buildQueueHealthSnapshot({ counts, stuck, thresholdMs, workerEnabled: readiness.workerEnabled });
  }

  async evaluateStuckQueueAlert(nowMs = Date.now()): Promise<boolean> {
    const snapshot = await this.healthSnapshot(nowMs);
    const next = nextStuckQueueAlert(this.stuckAlert, Boolean(snapshot?.stuck), nowMs);
    this.stuckAlert = next.state;
    if (next.fire) {
      this.log.warn(`Queue stuck: ${snapshot?.reason ?? "unknown"}`);
      captureApiError(new Error("Queue stuck"), { kind: "job", name: "queue.stuck" });
    }
    return next.fire;
  }

  private async oldestJobAges(): Promise<{ oldestWaitingAtMs: number | null; oldestActiveAtMs: number | null }> {
    const queue = this.queue;
    if (!queue || this.connection?.status !== "ready") {
      return { oldestWaitingAtMs: null, oldestActiveAtMs: null };
    }
    try {
      const [waiting, active] = await Promise.all([
        queue.getJobs(["waiting"], 0, 0, true),
        queue.getJobs(["active"], 0, 20, true)
      ]);
      const oldestWaitingAtMs = waiting[0]?.timestamp ?? null;
      const activeTimes = active
        .map((job) => job.processedOn ?? job.timestamp)
        .filter((value): value is number => typeof value === "number");
      return {
        oldestWaitingAtMs,
        oldestActiveAtMs: activeTimes.length ? Math.min(...activeTimes) : null
      };
    } catch {
      return { oldestWaitingAtMs: null, oldestActiveAtMs: null };
    }
  }

  /** About 3 s in total: 2 s for BullMQ, then 1 s for the shared connection. */
  async onModuleDestroy() {
    if (this.stuckTimer) clearInterval(this.stuckTimer);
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

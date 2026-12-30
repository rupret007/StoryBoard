import { sentryReleaseName } from "@storyboard/shared";

/**
 * The one release name for the API: exactly what the Sentry client tags events
 * with (observability/sentry.ts calls this too), so /api/health can never report
 * a release that Sentry does not know. Only SENTRY_RELEASE counts, and only when
 * it is a safe, non-secret Sentry release name.
 */
export function apiReleaseName(env: { SENTRY_RELEASE?: string | undefined } = process.env): string | undefined {
  return sentryReleaseName(env.SENTRY_RELEASE);
}

export const DEFAULT_STUCK_QUEUE_THRESHOLD_MS = 5 * 60 * 1000;
export const MIN_STUCK_QUEUE_THRESHOLD_MS = 60 * 1000;
export const MAX_STUCK_QUEUE_THRESHOLD_MS = 60 * 60 * 1000;

export type QueueHealthCounts = {
  waiting?: number;
  delayed?: number;
  active?: number;
  paused?: number;
  failed?: number;
  completed?: number;
};

export type StuckQueueInput = {
  nowMs: number;
  thresholdMs: number;
  waiting: number;
  delayed: number;
  active: number;
  oldestWaitingAtMs: number | null;
  oldestActiveAtMs: number | null;
  lastCompletedAtMs: number | null;
  workerEnabled: boolean;
  workerRunning: boolean;
};

export type QueueHealthSnapshot = {
  workerEnabled: boolean;
  depth: number;
  failed: number;
  waiting: number;
  active: number;
  delayed: number;
  stuck: boolean;
  thresholdMs: number;
  reason: string | null;
};

export function stuckQueueThresholdMs(
  raw: string | number | undefined = process.env.STUCK_QUEUE_THRESHOLD_MS
): number {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) return DEFAULT_STUCK_QUEUE_THRESHOLD_MS;
  return Math.min(MAX_STUCK_QUEUE_THRESHOLD_MS, Math.max(MIN_STUCK_QUEUE_THRESHOLD_MS, Math.trunc(value)));
}

export function queueDepth(counts: QueueHealthCounts | null | undefined): number {
  if (!counts) return 0;
  return (counts.waiting ?? 0) + (counts.delayed ?? 0) + (counts.active ?? 0) + (counts.paused ?? 0);
}

/** An enabled queue worker can be stuck when work is waiting or running past the configured threshold. */
export function detectStuckQueue(input: StuckQueueInput): { stuck: boolean; reason: string | null } {
  if (!input.workerEnabled) return { stuck: false, reason: "worker_disabled" };
  const backlog = input.waiting + input.delayed;
  if (!input.workerRunning && backlog > 0) {
    return { stuck: true, reason: "worker_stopped" };
  }
  if (input.oldestWaitingAtMs !== null && input.nowMs - input.oldestWaitingAtMs >= input.thresholdMs && input.waiting > 0) {
    return { stuck: true, reason: "waiting_too_long" };
  }
  if (input.oldestActiveAtMs !== null && input.nowMs - input.oldestActiveAtMs >= input.thresholdMs && input.active > 0) {
    return { stuck: true, reason: "active_too_long" };
  }
  if (
    backlog > 0 &&
    input.lastCompletedAtMs !== null &&
    input.nowMs - input.lastCompletedAtMs >= input.thresholdMs
  ) {
    return { stuck: true, reason: "no_progress" };
  }
  if (backlog > 0 && input.lastCompletedAtMs === null && input.oldestWaitingAtMs !== null &&
      input.nowMs - input.oldestWaitingAtMs >= input.thresholdMs) {
    return { stuck: true, reason: "no_progress" };
  }
  return { stuck: false, reason: null };
}

export function buildQueueHealthSnapshot(input: {
  counts: QueueHealthCounts | null;
  workerEnabled: boolean;
  stuck: { stuck: boolean; reason: string | null };
  thresholdMs: number;
}): QueueHealthSnapshot | null {
  if (!input.counts) return null;
  return {
    workerEnabled: input.workerEnabled,
    depth: queueDepth(input.counts),
    failed: input.counts.failed ?? 0,
    waiting: input.counts.waiting ?? 0,
    active: input.counts.active ?? 0,
    delayed: input.counts.delayed ?? 0,
    stuck: input.stuck.stuck,
    thresholdMs: input.thresholdMs,
    reason: input.stuck.reason
  };
}

export type StuckQueueAlertState = {
  firing: boolean;
  lastFiredAtMs: number | null;
};

/** Fire once when a queue becomes stuck, then stay quiet until it recovers. */
export function nextStuckQueueAlert(
  previous: StuckQueueAlertState,
  stuck: boolean,
  nowMs: number
): { state: StuckQueueAlertState; fire: boolean } {
  if (stuck && !previous.firing) {
    return { state: { firing: true, lastFiredAtMs: nowMs }, fire: true };
  }
  if (!stuck && previous.firing) {
    return { state: { firing: false, lastFiredAtMs: previous.lastFiredAtMs }, fire: false };
  }
  return { state: previous, fire: false };
}

import type { JobsOptions } from "bullmq";
import { encodeStoryboardJobId } from "./storyboard-job-ids";

// Keep the existing repeat IDs so a rollout doesn't install a second schedule.
export const scanIds = {
  "task.check-overdue": "repeat-task-check-overdue",
  "followup.check-stale": "repeat-followup-check-stale",
  "digest.generate.daily": "repeat-digest-daily",
  "digest.generate.weekly": "repeat-digest-weekly",
  "manager.schedule.scan": "repeat-manager-schedule-scan",
  "booking-replies.sync": "repeat-booking-replies-sync",
  "urgent.telegram.scan": "repeat-urgent-telegram-scan",
  "showday.telegram.scan": "repeat-showday-telegram-scan",
  "integrations.token-health": "repeat-integrations-token-health",
  "band.deletion.execute": "repeat-band-deletion-execute"
};
export type ScanName = keyof typeof scanIds;

export function isScan(name: string): name is ScanName {
  return Object.hasOwn(scanIds, name);
}

// Default to one attempt. In particular, never replay an approved delivery,
// a Telegram send, or a booking agent run with an unknown provider outcome.
const retryable = new Set([
  "task.check-overdue", "followup.check-stale", "digest.generate.daily",
  "digest.generate.weekly", "manager.schedule.scan", "booking-replies.sync",
  "venue.enrich", "research.refresh", "showday.telegram.scan",
  "integrations.token-health", "band.deletion.execute"
]);

export function jobOptions(name: string): JobsOptions {
  return {
    removeOnFail: 500,
    removeOnComplete: { age: 86400, count: 10000 },
    ...(retryable.has(name)
      ? { attempts: 3, backoff: { type: "exponential", delay: 2000 } }
      : { attempts: 1 })
  };
}

export function bandJobOptions(name: ScanName, artistId: string, windowMs: number) {
  return {
    ...jobOptions(name),
    jobId: encodeStoryboardJobId([name, artistId, String(windowMs)])
  };
}

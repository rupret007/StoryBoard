import {
  currentRequestIsDevBypass,
  requestAuthContextActive,
  runWithRequestAuthContext
} from "../auth/dev-login-guard";

/**
 * Jobs a person can queue from an HTTP request. A copy of one of these that is
 * already waiting in Redis from before `jobPayloadVersion` existed has no
 * stamp. Those still use mock Google until BullMQ finishes them. Every job
 * queued after this deploy carries the version and an explicit boolean.
 */
const LEGACY_REQUEST_ORIGIN_JOBS = new Set([
  "invite.send",
  "approval.notify",
  "membership.invite_accepted",
  "integration.connection_changed",
  "venue.enrich",
  "research.refresh"
]);

/** Bumped when the dev-login stamp became mandatory on newly queued jobs. */
export const JOB_PAYLOAD_VERSION = 1;

/**
 * Stamps whether this job came from Dev login.
 * An HTTP request uses that request. A job the worker is running inherits its
 * stamp, so a Dev login parent stays Dev login for every child it queues.
 * Anything else (a repeat schedule, process startup) is explicitly not Dev
 * login, so a real band's background work still uses real Gmail.
 */
export function stampJobDevOrigin<T extends Record<string, unknown>>(data: T): T & {
  originatedFromDevLogin: boolean;
  jobPayloadVersion: number;
} {
  const devLogin = requestAuthContextActive() ? currentRequestIsDevBypass() : false;
  if ("originatedFromDevLogin" in data && data.originatedFromDevLogin !== devLogin) {
    throw new Error("Refusing to enqueue a job whose dev-login marker does not match this request.");
  }
  return { ...data, originatedFromDevLogin: devLogin, jobPayloadVersion: JOB_PAYLOAD_VERSION };
}

/** A request must not enqueue a job that forgot its Dev login marker. */
export function assertJobDevMarker(data: object): void {
  if (!requestAuthContextActive()) return;
  if (typeof (data as { originatedFromDevLogin?: unknown }).originatedFromDevLogin !== "boolean") {
    throw new Error("Refusing to enqueue a job from a request without a dev-login marker.");
  }
}

/**
 * True when this job must use mock Google adapters. An explicit Dev login
 * stamp forces that. An explicit false uses real Google. A request-origin job
 * with no stamp is a leftover from before this deploy (or a forgotten stamp)
 * and still fails closed to mock.
 */
export function jobMustUseMockGoogle(job: { name?: string | undefined; data?: unknown }): boolean {
  const data = job.data && typeof job.data === "object" ? job.data as { originatedFromDevLogin?: unknown } : null;
  if (data?.originatedFromDevLogin === true) return true;
  if (data?.originatedFromDevLogin === false) return false;
  return LEGACY_REQUEST_ORIGIN_JOBS.has(job.name ?? "");
}

/**
 * Runs a job body with the Google mode its stamp requires. Dev login jobs get
 * mock adapters. Every other job runs in an explicit non-dev context, so a
 * child it queues is stamped false and still reaches the band's real Gmail.
 */
export function runAsJob<T>(job: { name?: string | undefined; data?: unknown }, fn: () => T): T {
  if (jobMustUseMockGoogle(job)) {
    return runWithRequestAuthContext(fn, { devBypass: true, googleMode: "mock" });
  }
  return runWithRequestAuthContext(fn, { devBypass: false, googleMode: "forbid" });
}

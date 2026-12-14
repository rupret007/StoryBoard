import {
  currentRequestIsDevBypass,
  requestAuthContextActive,
  runWithRequestAuthContext
} from "../auth/dev-login-guard";

/**
 * Jobs a person queues from an HTTP request. A repeat job (reply sync, digests,
 * overdue tasks) is not in this set: it has no session to stamp.
 * `booking-agent.run` is also left out. The scheduler rewrites it on startup,
 * outside any request, so a missing marker there is not a Dev login job.
 */
const REQUEST_ORIGIN_JOBS = new Set([
  "invite.send",
  "approval.notify",
  "membership.invite_accepted",
  "integration.connection_changed",
  "venue.enrich",
  "research.refresh"
]);

export function stampJobDevOrigin<T extends Record<string, unknown>>(data: T): T & { originatedFromDevLogin?: boolean } {
  if (!requestAuthContextActive()) return data;
  const devLogin = currentRequestIsDevBypass();
  if ("originatedFromDevLogin" in data && data.originatedFromDevLogin !== devLogin) {
    throw new Error("Refusing to enqueue a job whose dev-login marker does not match this request.");
  }
  return { ...data, originatedFromDevLogin: devLogin };
}

/** A request must not enqueue a job that forgot its Dev login marker. */
export function assertJobDevMarker(data: object): void {
  if (!requestAuthContextActive()) return;
  if (typeof (data as { originatedFromDevLogin?: unknown }).originatedFromDevLogin !== "boolean") {
    throw new Error("Refusing to enqueue a job from a request without a dev-login marker.");
  }
}

/**
 * True when this job must use mock Google adapters. A Dev login marker forces
 * that. A request-origin job with no marker fails closed the same way, so a
 * forgotten stamp cannot open the band's real Gmail after the request is gone.
 */
export function jobMustUseMockGoogle(job: { name?: string | undefined; data?: unknown }): boolean {
  const data = job.data && typeof job.data === "object" ? job.data as { originatedFromDevLogin?: unknown } : null;
  if (data?.originatedFromDevLogin === true) return true;
  if (data?.originatedFromDevLogin === false) return false;
  return REQUEST_ORIGIN_JOBS.has(job.name ?? "");
}

/** Runs a job body with mock Google adapters when the job must not touch a real grant. */
export function runAsJob<T>(job: { name?: string | undefined; data?: unknown }, fn: () => T): T {
  if (!jobMustUseMockGoogle(job)) return fn();
  return runWithRequestAuthContext(fn, { devBypass: true, googleMode: "mock" });
}

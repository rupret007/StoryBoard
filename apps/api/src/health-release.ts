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

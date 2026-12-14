import { sentryReleaseName } from "@storyboard/shared";

/**
 * Non-secret release name for the post-deploy smoke: SENTRY_RELEASE, else the
 * first build SHA the platform exposes. Only a safe Sentry release name is returned.
 */
export function apiReleaseName(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const key of ["SENTRY_RELEASE", "GIT_SHA", "COMMIT_SHA", "SOURCE_VERSION"]) {
    const release = sentryReleaseName(env[key]);
    if (release) return release;
  }
  return undefined;
}

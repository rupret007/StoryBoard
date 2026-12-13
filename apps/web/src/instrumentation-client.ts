const env = {
  sentryDsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  sentryEnvironment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
  sentryRelease: process.env.NEXT_PUBLIC_SENTRY_RELEASE,
  posthogKey: process.env.NEXT_PUBLIC_POSTHOG_KEY,
  posthogHost: process.env.NEXT_PUBLIC_POSTHOG_HOST
};

// Without a key nothing below loads, so local development and CI make no reporting requests.
if (env.sentryDsn?.trim() || env.posthogKey?.trim()) {
  import("./lib/observability/client")
    .then(({ startClientObservability }) => startClientObservability(env))
    .catch((error: unknown) => console.warn("StoryBoard observability did not load.", error));
}

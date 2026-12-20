import { Logger } from "@nestjs/common";
import {
  captureException,
  createStackParser,
  createTransport,
  dedupeIntegration,
  eventFiltersIntegration,
  flush,
  functionToStringIntegration,
  getClient,
  initAndBind,
  linkedErrorsIntegration,
  withScope,
  type BaseTransportOptions,
  type ExhaustiveDataCollection,
  type Transport
} from "@sentry/core";
import { ServerRuntimeClient, nodeStackLineParser, type ServerRuntimeClientOptions } from "@sentry/core/server";
import { scrubSentryBreadcrumb, scrubSentryEvent, sentryDataCollection } from "@storyboard/shared";
import { apiReleaseName } from "../health-release";
import { BAND_HASH_TAG, bandIdFromUnknown, hashBandId } from "./band-hash";

export type ApiObservabilityEnv = {
  SENTRY_DSN?: string | undefined;
  SENTRY_ENVIRONMENT?: string | undefined;
  /** Non-secret build id (git SHA or package@version). Blank is ignored. */
  SENTRY_RELEASE?: string | undefined;
  NODE_ENV?: string | undefined;
};

export type ApiErrorContext =
  | { kind: "request"; method?: string; route?: string; artistId?: string }
  | { kind: "job"; name?: string; attempt?: number; artistId?: string };

type TransportFactory = (options: BaseTransportOptions) => Transport;

const logger = new Logger("ErrorReporting");
let enabled = false;

export function fetchTransport(options: BaseTransportOptions): Transport {
  return createTransport(options, async (request) => {
    const response = await fetch(options.url, {
      method: "POST",
      body: request.body,
      ...(options.headers ? { headers: options.headers } : {}),
      signal: AbortSignal.timeout(5000)
    });
    return {
      statusCode: response.status,
      headers: { "x-sentry-rate-limits": response.headers.get("X-Sentry-Rate-Limits"), "retry-after": response.headers.get("Retry-After") }
    };
  });
}

/**
 * Starts error reporting only when SENTRY_DSN is set. Reports carry no user, cookies,
 * request bodies, or job data, and every message and URL is scrubbed before it leaves.
 */
export function startApiObservability(env: ApiObservabilityEnv, transport: TransportFactory = fetchTransport) {
  const dsn = env.SENTRY_DSN?.trim();
  if (!dsn) return false;
  const environment = env.SENTRY_ENVIRONMENT?.trim() || env.NODE_ENV;
  const release = apiReleaseName(env);
  const options: ServerRuntimeClientOptions = {
    dsn,
    ...(environment ? { environment } : {}),
    ...(release ? { release } : {}),
    dataCollection: sentryDataCollection() satisfies ExhaustiveDataCollection,
    sendClientReports: false,
    tracesSampleRate: 0,
    integrations: [eventFiltersIntegration(), functionToStringIntegration(), linkedErrorsIntegration(), dedupeIntegration()],
    stackParser: createStackParser(nodeStackLineParser()),
    transport,
    beforeSend: (event) => scrubSentryEvent(event),
    beforeBreadcrumb: (breadcrumb) => scrubSentryBreadcrumb(breadcrumb),
    platform: "node",
    runtime: { name: "node", version: process.version }
  };
  initAndBind(ServerRuntimeClient, options);
  enabled = Boolean(getClient()?.getDsn());
  if (!enabled) logger.warn("SENTRY_DSN is not a valid Sentry DSN, so error reporting is off.");
  return enabled;
}

export function apiObservabilityEnabled() {
  return enabled;
}

function redactArtistId(error: unknown, artistId: string | undefined) {
  if (!artistId) return error;
  const replace = (value: string) => value.split(artistId).join("[band]");
  if (error instanceof Error) {
    const copy = new Error(replace(error.message));
    copy.name = error.name;
    if (error.stack) copy.stack = replace(error.stack);
    return copy;
  }
  return typeof error === "string" ? replace(error) : error;
}

export function captureApiError(error: unknown, context: ApiErrorContext) {
  if (!enabled) return;
  try {
    withScope((scope) => {
      scope.setTag("kind", context.kind);
      const band = hashBandId(context.artistId);
      if (band) scope.setTag(BAND_HASH_TAG, band);
      error = redactArtistId(error, context.artistId);
      if (context.kind === "request") {
        if (context.method) scope.setTag("method", context.method);
        if (context.route) scope.setTag("route", context.route);
      } else {
        if (context.name) scope.setTag("job", context.name);
        if (context.attempt !== undefined) scope.setTag("attempt", String(context.attempt));
      }
      captureException(error, { mechanism: { type: context.kind === "job" ? "bullmq.worker" : "nestjs.filter", handled: false } });
    });
  } catch (reportError) {
    logger.warn(`Error reporting failed: ${String(reportError)}`);
  }
}

/** Job data can hold invitee emails and accept links, so a failed job is reported by name and attempt only. */
export function reportFailedJob(job: { name: string; attemptsMade: number; data?: { artistId?: unknown } } | undefined, error: Error) {
  const artistId = bandIdFromUnknown(job?.data?.artistId);
  captureApiError(error, { kind: "job", ...(job ? { name: job.name, attempt: job.attemptsMade } : {}), ...(artistId ? { artistId } : {}) });
}

export { hashBandId };

export function flushApiObservability(timeoutMs = 2000) {
  return enabled ? flush(timeoutMs) : Promise.resolve(true);
}

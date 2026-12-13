import {
  captureException,
  createStackParser,
  createTransport,
  dedupeIntegration,
  eventFiltersIntegration,
  flush,
  functionToStringIntegration,
  initAndBind,
  linkedErrorsIntegration,
  withScope,
  type BaseTransportOptions,
  type ExhaustiveDataCollection,
  type Transport
} from "@sentry/core";
import { ServerRuntimeClient, nodeStackLineParser, type ServerRuntimeClientOptions } from "@sentry/core/server";
import { scrubSentryBreadcrumb, scrubSentryEvent, sentryDataCollection } from "@storyboard/shared";
import type { Instrumentation } from "next";
import { sentryReleaseName } from "./release";

type RequestErrorArgs = Parameters<Instrumentation.onRequestError>;

export function fetchTransport(options: BaseTransportOptions): Transport {
  return createTransport(options, async (request) => {
    const response = await fetch(options.url, {
      method: "POST",
      body: typeof request.body === "string" ? request.body : new Uint8Array(request.body),
      ...(options.headers ? { headers: options.headers } : {}),
      signal: AbortSignal.timeout(5000)
    });
    return {
      statusCode: response.status,
      headers: { "x-sentry-rate-limits": response.headers.get("X-Sentry-Rate-Limits"), "retry-after": response.headers.get("Retry-After") }
    };
  });
}

let startedFor: string | undefined;

function startServerReporting(dsn: string, transport: (options: BaseTransportOptions) => Transport) {
  if (startedFor === dsn) return;
  const environment = process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV;
  const release = sentryReleaseName(process.env.NEXT_PUBLIC_SENTRY_RELEASE);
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
  startedFor = dsn;
}

/** Reports a server render, route handler, or server action failure with its route pattern, never its cookies or headers. */
export async function reportRequestError(
  dsn: string,
  [error, request, context]: RequestErrorArgs,
  transport: (options: BaseTransportOptions) => Transport = fetchTransport
) {
  try {
    startServerReporting(dsn, transport);
    withScope((scope) => {
      scope.setTags({ routerKind: context.routerKind, routePath: context.routePath, routeType: context.routeType });
      scope.addEventProcessor((event) => ({ ...event, request: { method: request.method, url: request.path } }));
      captureException(error, { mechanism: { type: "next.onRequestError", handled: false } });
    });
    await flush(2000);
  } catch (reportError) {
    console.warn("StoryBoard error reporting failed.", reportError);
  }
}

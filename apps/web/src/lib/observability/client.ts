import type { BrowserOptions, breadcrumbsIntegration as BreadcrumbsIntegration, getDefaultIntegrations as GetDefaultIntegrations } from "@sentry/browser";
import type { ExhaustiveDataCollection } from "@sentry/core";
import type { CaptureResult, PostHogConfig, Properties } from "posthog-js";
import { scrubAnalyticsProperties, scrubSentryBreadcrumb, scrubSentryEvent, sentryDataCollection } from "@storyboard/shared";
import { bindBandEventTransport } from "./band-events";
import { sentryReleaseName } from "./release";

export type ClientObservabilityEnv = {
  sentryDsn?: string | undefined;
  sentryEnvironment?: string | undefined;
  /** Non-secret build id baked at `next build`. Blank is ignored. */
  sentryRelease?: string | undefined;
  posthogKey?: string | undefined;
  posthogHost?: string | undefined;
};

type SentryBrowser = {
  init: (options: BrowserOptions) => unknown;
  getDefaultIntegrations: typeof GetDefaultIntegrations;
  breadcrumbsIntegration: typeof BreadcrumbsIntegration;
};

type PostHogModule = {
  default: {
    init: (token: string, config: Partial<PostHogConfig>) => unknown;
    capture: (event: string, properties?: Record<string, string>) => void;
  };
};

export type ClientObservabilityLoaders = {
  sentry: () => Promise<SentryBrowser>;
  posthog: () => Promise<PostHogModule>;
};

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

/**
 * Session pings go out on every page load and console capture can copy private text, so both stay off.
 * Breadcrumbs come back below without click and input trails.
 */
const OMITTED_SENTRY_INTEGRATIONS = new Set(["BrowserSession", "Console", "Breadcrumbs"]);

export function sentryBrowserOptions(sentry: Pick<SentryBrowser, "getDefaultIntegrations" | "breadcrumbsIntegration">, dsn: string, environment?: string, release?: string): BrowserOptions {
  const releaseName = sentryReleaseName(release);
  return {
    dsn,
    ...(environment ? { environment } : {}),
    ...(releaseName ? { release: releaseName } : {}),
    dataCollection: sentryDataCollection() satisfies ExhaustiveDataCollection,
    sendClientReports: false,
    tracesSampleRate: 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    defaultIntegrations: false,
    integrations: [
      ...sentry.getDefaultIntegrations({}).filter((integration) => !OMITTED_SENTRY_INTEGRATIONS.has(integration.name)),
      sentry.breadcrumbsIntegration({ dom: false })
    ],
    beforeSend: (event) => scrubSentryEvent(event),
    beforeBreadcrumb: (breadcrumb) => scrubSentryBreadcrumb(breadcrumb)
  };
}

function scrubPersonProperties(properties: Properties): Properties {
  const scrubbed = scrubAnalyticsProperties(properties);
  delete scrubbed.$geoip_disable;
  return scrubbed;
}

function scrubCapture(capture: CaptureResult | null): CaptureResult | null {
  if (!capture) return null;
  const scrubbed: CaptureResult = { ...capture, properties: scrubAnalyticsProperties(capture.properties ?? {}) };
  if (capture.$set) scrubbed.$set = scrubPersonProperties(capture.$set);
  if (capture.$set_once) scrubbed.$set_once = scrubPersonProperties(capture.$set_once);
  return scrubbed;
}

/** Page views only: no autocapture, recordings, surveys, flags, storage, or remote scripts. */
export function posthogOptions(host?: string): Partial<PostHogConfig> {
  return {
    api_host: host?.trim() || DEFAULT_POSTHOG_HOST,
    autocapture: false,
    rageclick: false,
    capture_pageview: "history_change",
    capture_pageleave: false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    capture_exceptions: false,
    capture_performance: false,
    disable_scroll_properties: true,
    disable_session_recording: true,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
    person_profiles: "identified_only",
    persistence: "memory",
    save_referrer: false,
    respect_dnt: true,
    mask_all_text: true,
    mask_all_element_attributes: true,
    before_send: scrubCapture
  };
}

const browserLoaders: ClientObservabilityLoaders = {
  // Named re-exports let the bundler drop Sentry's replay and feedback code from this chunk.
  sentry: () => import("./sentry-browser"),
  posthog: () => import("posthog-js")
};

/**
 * Starts error reporting and page-view analytics only for the services whose key is set.
 * With neither key set nothing is loaded and nothing is sent.
 */
export async function startClientObservability(env: ClientObservabilityEnv, loaders: ClientObservabilityLoaders = browserLoaders) {
  const started: Array<"sentry" | "posthog"> = [];
  const dsn = env.sentryDsn?.trim();
  const posthogKey = env.posthogKey?.trim();
  if (dsn) {
    try {
      const sentry = await loaders.sentry();
      sentry.init(sentryBrowserOptions(sentry, dsn, env.sentryEnvironment?.trim(), env.sentryRelease));
      started.push("sentry");
    } catch (error) {
      console.warn("StoryBoard error reporting did not start.", error);
    }
  }
  if (posthogKey) {
    try {
      const { default: posthog } = await loaders.posthog();
      posthog.init(posthogKey, posthogOptions(env.posthogHost));
      bindBandEventTransport((event, properties) => {
        posthog.capture(event, properties);
      });
      started.push("posthog");
    } catch (error) {
      console.warn("StoryBoard analytics did not start.", error);
    }
  }
  return started;
}

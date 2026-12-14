/**
 * Privacy-safe product events for bandmate trial actions.
 * PostHog receives a catalog event name plus structural tokens only.
 * Venue names, dates, dollar amounts, notes, emails, phones, and other
 * free-text fields are dropped. The names and allowed values live in the
 * shared analytics catalog.
 */
import { BAND_EVENT_NAMES, sanitizeAnalyticsProperties } from "@storyboard/shared";

export const BAND_EVENTS = BAND_EVENT_NAMES;

export type BandEventName = (typeof BAND_EVENT_NAMES)[number];

export type BandEventClient = {
  enabled: boolean;
  capture: (event: BandEventName, properties: Record<string, string>) => void;
};

type TelemetryEnv = {
  posthogKey?: string | null;
  nodeEnv?: string | null;
  hasWindow?: boolean;
};

let transport: BandEventClient["capture"] | null = null;

export function bindBandEventTransport(capture: BandEventClient["capture"] | null) {
  transport = capture;
}

export function bandTelemetryEnabled(env: TelemetryEnv = {}): boolean {
  const key = (env.posthogKey !== undefined ? env.posthogKey : process.env.NEXT_PUBLIC_POSTHOG_KEY) ?? "";
  const nodeEnv = env.nodeEnv !== undefined ? env.nodeEnv : process.env.NODE_ENV;
  const hasWindow = env.hasWindow !== undefined ? env.hasWindow : typeof window !== "undefined";
  return hasWindow && nodeEnv !== "test" && key.trim().length > 0;
}

export function bandEventProperties(
  input: Record<string, unknown> | null | undefined,
  event?: string
): Record<string, string> {
  if (!input || typeof input !== "object") return {};
  const tokens: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === "string") tokens[key] = value.trim().toLowerCase();
  }
  // Without a known event, keep only the general workspace keys.
  const name = event && isBandEvent(event) ? event : "band_switched";
  return sanitizeAnalyticsProperties(name, tokens) as Record<string, string>;
}

function isBandEvent(event: string): event is BandEventName {
  return (BAND_EVENTS as readonly string[]).includes(event);
}

/**
 * Records one bandmate action. With PostHog unset, during SSR, or in tests,
 * this returns without calling a transport. Callers may pass a client in tests.
 */
export function captureBandEvent(
  event: string,
  properties?: Record<string, unknown> | null,
  client?: BandEventClient
): { sent: boolean; properties: Record<string, string> } {
  if (!isBandEvent(event)) return { sent: false, properties: {} };
  const safe = bandEventProperties(properties, event);
  const enabled = client ? client.enabled : bandTelemetryEnabled() && transport != null;
  const capture = client?.capture ?? transport;
  if (!enabled || !capture) return { sent: false, properties: safe };
  try {
    capture(event, safe);
  } catch {
    return { sent: false, properties: safe };
  }
  return { sent: true, properties: safe };
}

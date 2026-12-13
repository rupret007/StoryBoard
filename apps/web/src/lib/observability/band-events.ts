/**
 * Privacy-safe product events for bandmate trial actions.
 * PostHog receives an allowlisted event name plus structural tokens only.
 * Email addresses, person names, message bodies, and venue contacts are dropped.
 */

export const BAND_EVENTS = [
  "band_switched",
  "booking_draft_created",
  "setlist_edited",
  "stage_mode_opened",
  "calendar_ics_copied",
  "grokbot_handoff_created",
  "grokbot_handoff_approved",
  "grokbot_handoff_retried",
  "grokbot_handoff_copied"
] as const;

export type BandEventName = (typeof BAND_EVENTS)[number];

const SAFE_KEYS = ["surface", "action", "type", "dispatchStatus"] as const;
/** Lowercase structural tokens. Spaces, addresses, and names cannot match. */
const SAFE_TOKEN = /^[a-z][a-z0-9_-]{0,40}$/;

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

export function bandEventProperties(input: Record<string, unknown> | null | undefined): Record<string, string> {
  if (!input || typeof input !== "object") return {};
  const safe: Record<string, string> = {};
  for (const key of SAFE_KEYS) {
    const value = input[key];
    if (typeof value !== "string") continue;
    const token = value.trim().toLowerCase();
    if (!SAFE_TOKEN.test(token)) continue;
    safe[key] = token;
  }
  return safe;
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
  const safe = bandEventProperties(properties);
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

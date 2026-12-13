/**
 * Privacy-safe product events for bandmate trial actions.
 * PostHog receives an allowlisted event name plus structural tokens only.
 * Venue names, dates, dollar amounts, notes, emails, phones, and other
 * free-text fields are dropped.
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
  "grokbot_handoff_copied",
  "offer_evaluated",
  "hold_created",
  "show_created"
] as const;

export type BandEventName = (typeof BAND_EVENTS)[number];

const SAFE_KEYS = ["surface", "action", "type", "dispatchStatus", "verdict", "status"] as const;
/** Lowercase structural tokens. Spaces, addresses, and names cannot match. */
const SAFE_TOKEN = /^[a-z][a-z0-9_-]{0,40}$/;
/** Closed offer verdicts. `pass` and `unknown` are allowed aliases; prose is not. */
const VERDICT_TOKENS = new Set(["strong", "fair", "pass", "unknown", "below_floor", "unclear"]);
/** Closed hold and show statuses. Dates, fees, and titles are not statuses. */
const STATUS_TOKENS = new Set([
  "active", "expiring", "expired", "no_expiry", "held",
  "draft", "hold", "confirmed", "accepted", "booked", "completed", "cancelled"
]);

function allowToken(key: (typeof SAFE_KEYS)[number], token: string) {
  if (!SAFE_TOKEN.test(token)) return false;
  if (key === "verdict") return VERDICT_TOKENS.has(token);
  if (key === "status") return STATUS_TOKENS.has(token);
  return true;
}

/** Booking funnel events keep a single enum. Other events keep the older structural keys. */
const EVENT_KEYS: Partial<Record<BandEventName, readonly (typeof SAFE_KEYS)[number][]>> = {
  offer_evaluated: ["verdict"],
  hold_created: ["status"],
  show_created: ["status"]
};
const GENERAL_KEYS = SAFE_KEYS.filter((key) => key !== "verdict" && key !== "status");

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
  const keys = (event && EVENT_KEYS[event as BandEventName]) || GENERAL_KEYS;
  const safe: Record<string, string> = {};
  for (const key of keys) {
    const value = input[key];
    if (typeof value !== "string") continue;
    const token = value.trim().toLowerCase();
    if (!allowToken(key, token)) continue;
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

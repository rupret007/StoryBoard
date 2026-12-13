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
  "show_created",
  "hold_released",
  "show_settled"
] as const;

export type BandEventName = (typeof BAND_EVENTS)[number];

const SAFE_KEYS = ["surface", "action", "type", "dispatchStatus", "verdict", "status", "reason", "outcome"] as const;
type SafeKey = (typeof SAFE_KEYS)[number];
/** Lowercase structural tokens. Spaces, addresses, and names cannot match. */
const SAFE_TOKEN = /^[a-z][a-z0-9_-]{0,40}$/;
/** Closed offer verdicts. `pass` and `unknown` are allowed aliases; prose is not. */
const VERDICT_TOKENS = new Set(["strong", "fair", "pass", "unknown", "below_floor", "unclear"]);
/** Closed hold and show statuses. Dates, fees, and titles are not statuses. */
const STATUS_TOKENS = new Set([
  "active", "expiring", "expired", "no_expiry", "held",
  "draft", "hold", "confirmed", "accepted", "booked", "completed", "cancelled", "finalized"
]);
/** Why a hold was let go. The note a person typed is never sent. */
const HOLD_RELEASE_REASONS = new Set(["manual", "expired", "offer_passed", "stage_changed"]);
/** A settled show's net, as a sign only. The amount is never sent. */
const SETTLE_OUTCOMES = new Set(["net_positive", "net_zero", "net_negative"]);
/** Where an event narrows a shared key to a smaller closed set. */
const EVENT_TOKENS: Partial<Record<BandEventName, Partial<Record<SafeKey, ReadonlySet<string>>>>> = {
  hold_released: { status: new Set(["active", "expiring", "expired", "no_expiry"]) },
  show_settled: { status: new Set(["finalized"]) }
};

function allowToken(key: SafeKey, token: string, event?: BandEventName) {
  if (!SAFE_TOKEN.test(token)) return false;
  const narrowed = event ? EVENT_TOKENS[event]?.[key] : undefined;
  if (narrowed) return narrowed.has(token);
  if (key === "verdict") return VERDICT_TOKENS.has(token);
  if (key === "status") return STATUS_TOKENS.has(token);
  if (key === "reason") return HOLD_RELEASE_REASONS.has(token);
  if (key === "outcome") return SETTLE_OUTCOMES.has(token);
  return true;
}

/** Booking funnel events keep only their closed enums. Other events keep the older structural keys. */
const EVENT_KEYS: Partial<Record<BandEventName, readonly SafeKey[]>> = {
  offer_evaluated: ["verdict"],
  hold_created: ["status"],
  show_created: ["status"],
  hold_released: ["reason", "status"],
  show_settled: ["status", "outcome"]
};
/** Funnel keys never ride along on other events. */
const FUNNEL_KEYS: ReadonlySet<SafeKey> = new Set(["verdict", "status", "reason", "outcome"]);
const GENERAL_KEYS = SAFE_KEYS.filter((key) => !FUNNEL_KEYS.has(key));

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
  const named = event && isBandEvent(event) ? event : undefined;
  const keys = (named && EVENT_KEYS[named]) || GENERAL_KEYS;
  const safe: Record<string, string> = {};
  for (const key of keys) {
    const value = input[key];
    if (typeof value !== "string") continue;
    const token = value.trim().toLowerCase();
    if (!allowToken(key, token, named)) continue;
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

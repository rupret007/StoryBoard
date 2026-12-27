/**
 * The only product-analytics events StoryBoard may send, and the only properties
 * each may carry. Web and API both build payloads through this module.
 *
 * Properties are internal ids, closed enums, booleans and small counts. Never a
 * name, contact detail, message, free text or money amount.
 *
 * Ships in the browser bundle: no Node APIs.
 */
import { GROKBOT_HANDOFF_KINDS } from "./grokbot-handoff";
import { LOGGED_REPLY_INTENTS } from "./logged-reply";
import { SHOW_INVOICE_KINDS } from "./show-invoice";

export type AnalyticsPropSpec =
  | { readonly kind: "id" }
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "bool" }
  | { readonly kind: "count" };

const id = { kind: "id" } as const;
const bool = { kind: "bool" } as const;
function oneOf<const V extends readonly string[]>(...values: V) {
  return { kind: "enum", values } as const;
}

export const ANALYTICS_COUNT_MAX = 10_000;

const SURFACE = oneOf("booking", "calendar", "setlist", "stage", "today", "workspace");
const ACTION = oneOf("copy", "create", "open", "save", "switch");
const HANDOFF_KIND = oneOf(...GROKBOT_HANDOFF_KINDS);
/** Mirrors the GrokBotEscalationStatus database enum. */
const DISPATCH_STATUS = oneOf("not_configured", "sent", "failed", "in_progress", "answered", "declined", "awaiting_approval", "cancelled");
/** Closed offer verdicts. `pass` and `unknown` are allowed aliases; prose is not. */
const VERDICT = oneOf("strong", "fair", "pass", "unknown", "below_floor", "unclear");
/** Closed hold and show statuses. */
const STATUS = oneOf("active", "expiring", "expired", "no_expiry", "held", "draft", "hold", "confirmed", "accepted", "booked", "completed", "cancelled", "finalized");
const RELEASE_REASON = oneOf("manual", "expired", "offer_passed", "stage_changed");
/** A settled show's net as a sign only. The amount is never sent. */
const NET_OUTCOME = oneOf("net_positive", "net_zero", "net_negative");

const workspaceAction = { surface: SURFACE, action: ACTION } as const;
const handoff = { type: HANDOFF_KIND, dispatchStatus: DISPATCH_STATUS } as const;

/** Bandmate actions recorded from the web app before the funnel events existed. */
const BAND_EVENT_SPECS = {
  band_switched: workspaceAction,
  booking_draft_created: workspaceAction,
  setlist_edited: workspaceAction,
  stage_mode_opened: workspaceAction,
  calendar_ics_copied: workspaceAction,
  grokbot_handoff_created: handoff,
  grokbot_handoff_approved: handoff,
  grokbot_handoff_retried: handoff,
  grokbot_handoff_copied: handoff,
  offer_evaluated: { verdict: VERDICT },
  hold_created: { status: STATUS },
  show_created: { status: STATUS },
  hold_released: { reason: RELEASE_REASON, status: oneOf("active", "expiring", "expired", "no_expiry") },
  show_settled: { band_id: id, status: oneOf("finalized"), outcome: NET_OUTCOME }
} as const;

export const BAND_EVENT_NAMES = [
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
] as const satisfies readonly (keyof typeof BAND_EVENT_SPECS)[];

/** These milestones are claimed once per band, across all operators. */
export const BAND_PROGRESS_EVENTS = {
  setup_completed: { band_id: id },
  first_social_draft: { band_id: id },
  first_campaign_plan: { band_id: id },
  first_booking_draft: { band_id: id }
} as const;

/** Every event also carries `is_demo`, added below. */
const EVENT_SPECS = {
  ...BAND_EVENT_SPECS,
  ...BAND_PROGRESS_EVENTS,
  sign_in_succeeded: { method: oneOf("google", "dev") },
  band_created: { band_id: id, first: bool },
  band_joined: { band_id: id, role: oneOf("owner", "member", "viewer") },
  role_change_outcome: {
    band_id: id,
    previous_role: oneOf("owner", "member", "viewer"),
    next_role: oneOf("owner", "member", "viewer"),
    outcome: oneOf("applied", "denied", "gated", "conflict")
  },
  today_opened: { band_id: id },
  pitch_drafted: { band_id: id, campaign_id: id },
  approval_card_started: { band_id: id, operation: oneOf("edit", "approve", "approve_and_send", "reject") },
  approval_card_outcome: { band_id: id, operation: oneOf("edit", "approve", "approve_and_send", "reject"), outcome: oneOf("saved", "stale", "failed", "uncertain") },
  pitch_approved: { band_id: id, approval_id: id, send: bool },
  reply_classified: { band_id: id, category: oneOf(...LOGGED_REPLY_INTENTS), source: oneOf("rules", "model", "person") },
  hold_confirmed: { band_id: id, opportunity_id: id, source: oneOf("manual", "reply", "slate") },
  booking_confirmed: { band_id: id, opportunity_id: id, source: oneOf("deal", "booked", "stage") },
  money_page_viewed: { band_id: id },
  invoice_draft_viewed: { band_id: id, show_id: id, kind: oneOf(...SHOW_INVOICE_KINDS) },
  manager_suggestion_feedback: { band_id: id, helpful: bool },
  booking_answer_started: { band_id: id },
  booking_answer_outcome: { band_id: id, outcome: oneOf("recorded", "corrected", "failed") },
  booking_request_started: { band_id: id },
  booking_request_outcome: { band_id: id, outcome: oneOf("prepared", "failed") },
  festival_search_started: { band_id: id },
  festival_search_outcome: { band_id: id, outcome: oneOf("nearby", "unknown", "empty", "failed") },
  routine_compile_started: { band_id: id },
  routine_compile_outcome: { band_id: id, outcome: oneOf("preview", "clarification", "rejected", "failed") },
  routine_trial_started: { band_id: id },
  routine_trial_outcome: { band_id: id, outcome: oneOf("completed", "quota", "stale", "failed"), qualified_count: { kind: "count" } }
} as const;

export type AnalyticsEventName = keyof typeof EVENT_SPECS;

type SpecValue<S> = S extends { kind: "enum"; values: infer V }
  ? V extends readonly string[] ? V[number] : never
  : S extends { kind: "bool" } ? boolean
    : S extends { kind: "count" } ? number
      : string;

export type AnalyticsProps<N extends AnalyticsEventName> = {
  -readonly [K in keyof (typeof EVENT_SPECS)[N]]?: SpecValue<(typeof EVENT_SPECS)[N][K]> | undefined;
} & { is_demo: boolean };

export const ANALYTICS_EVENTS: Readonly<Record<AnalyticsEventName, Readonly<Record<string, AnalyticsPropSpec>>>> = Object.freeze(
  Object.fromEntries(
    Object.entries(EVENT_SPECS).map(([name, props]) => [name, Object.freeze({ ...props, is_demo: bool })])
  ) as unknown as Record<AnalyticsEventName, Record<string, AnalyticsPropSpec>>
);

/** Words that must never appear in a property key, whatever an allow-list says. */
const DENIED_KEY_WORDS = /^(?:e|emails?|mail|names?|phones?|body|subject|messages?|text|notes?|amounts?|price|fees?|cost|total|net|gross|money|minor|address|street|city|zip|contacts?|title|venue|artist|url|ip|token|password|secret)$/;

/** True when any word of the key (snake or camel case) names something private. */
export function isDeniedAnalyticsKey(key: string): boolean {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((word) => DENIED_KEY_WORDS.test(word));
}

/** cuid or uuid shaped: 8 to 40 lowercase characters with at least one letter and one digit. */
const ID_SHAPE = /^(?=[a-z0-9_-]{8,40}$)(?=.*[a-z])(?=.*[0-9])/;

export function isAnalyticsId(value: unknown): value is string {
  return typeof value === "string" && ID_SHAPE.test(value);
}

export function isAnalyticsEventName(name: unknown): name is AnalyticsEventName {
  return typeof name === "string" && Object.prototype.hasOwnProperty.call(ANALYTICS_EVENTS, name);
}

function acceptsValue(spec: AnalyticsPropSpec, key: string, value: unknown): boolean {
  switch (spec.kind) {
    case "bool":
      return typeof value === "boolean";
    case "enum":
      return typeof value === "string" && spec.values.includes(value);
    case "id":
      return key.endsWith("_id") && isAnalyticsId(value);
    case "count":
      return key.endsWith("_count") && typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= ANALYTICS_COUNT_MAX;
  }
}

export type AnalyticsBuildOptions = {
  /** Throw on anything outside the allow-list instead of dropping it. For tests. */
  strict?: boolean;
};

/**
 * The properties of one event, reduced to its allow-list. Anything else is
 * dropped, or throws when `strict`. The error names the key, never the value.
 */
export function sanitizeAnalyticsProperties(
  name: string,
  raw: unknown,
  options: AnalyticsBuildOptions = {}
): Record<string, string | number | boolean> {
  const safe: Record<string, string | number | boolean> = {};
  const reject = (problem: string) => {
    if (options.strict) throw new Error(`Analytics payload rejected: ${problem}`);
  };
  if (!isAnalyticsEventName(name)) {
    reject("unknown event");
    return safe;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return safe;
  const specs = ANALYTICS_EVENTS[name];
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    const spec = Object.prototype.hasOwnProperty.call(specs, key) ? specs[key] : undefined;
    if (!spec || isDeniedAnalyticsKey(key)) reject(`key "${key}" is not allowed on ${name}`);
    else if (!acceptsValue(spec, key, value)) reject(`key "${key}" has a disallowed value on ${name}`);
    else safe[key] = value as string | number | boolean;
  }
  return safe;
}

export type AnalyticsEvent = { event: AnalyticsEventName; properties: Record<string, string | number | boolean> };

/** The one way to make an event. Null for an unknown name or a missing `is_demo`. */
export function buildAnalyticsEvent<N extends AnalyticsEventName>(
  name: N,
  props: AnalyticsProps<N>,
  options: AnalyticsBuildOptions = {}
): AnalyticsEvent | null {
  const properties = sanitizeAnalyticsProperties(name, props, options);
  if (!isAnalyticsEventName(name)) return null;
  if (typeof properties.is_demo !== "boolean") {
    if (options.strict) throw new Error(`Analytics payload rejected: ${name} needs is_demo`);
    return null;
  }
  return { event: name, properties };
}

/** The sign of a finalized net, or undefined when it is not a whole number. The amount stays behind. */
export function analyticsNetOutcome(netMinor: unknown): "net_positive" | "net_zero" | "net_negative" | undefined {
  if (typeof netMinor !== "number" || !Number.isSafeInteger(netMinor)) return undefined;
  return netMinor > 0 ? "net_positive" : netMinor < 0 ? "net_negative" : "net_zero";
}

/** PostHog's routing and random session keys. None of them describe a person. */
const ANALYTICS_ROUTING_KEYS = [
  "token", "distinct_id", "$anon_distinct_id", "$user_id", "$device_id", "$session_id", "$window_id", "$insert_id",
  "$lib", "$lib_version", "$time", "$sent_at", "$process_person_profile", "$is_identified", "$geoip_disable"
] as const;

/**
 * A browser capture reduced to what may leave: a catalog event with its own
 * properties, or `$identify` with routing keys only. Person properties
 * (`$set`, `$set_once`) are always removed. Null drops the event.
 */
export function sanitizeAnalyticsCapture<T extends { event: string; properties?: Record<string, unknown> | undefined }>(capture: T | null): T | null {
  if (!capture) return null;
  const incoming = capture.properties ?? {};
  const properties: Record<string, unknown> = {};
  for (const key of ANALYTICS_ROUTING_KEYS) {
    if (incoming[key] !== undefined) properties[key] = incoming[key];
  }
  if (capture.event !== "$identify") {
    if (!isAnalyticsEventName(capture.event)) return null;
    const own = sanitizeAnalyticsProperties(capture.event, incoming);
    if (typeof own.is_demo !== "boolean") return null;
    Object.assign(properties, own);
  }
  const cleaned: T & { $set?: unknown; $set_once?: unknown } = { ...capture, properties };
  delete cleaned.$set;
  delete cleaned.$set_once;
  return cleaned;
}

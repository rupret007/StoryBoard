/**
 * Privacy scrubbing for optional error reporting (Sentry) and product analytics (PostHog).
 * Everything StoryBoard reports passes through here first, so secrets, contact details
 * and private links never leave the building with a crash report or a page view.
 *
 * Regexes avoid lookbehind: this module ships in the browser bundle.
 */

export const FILTERED = "[Filtered]";
export const EMAIL_PLACEHOLDER = "[email]";
export const PHONE_PLACEHOLDER = "[phone]";

const SENSITIVE_KEY_PARTS = /authori[sz]ation|cookie|token|secret|passw(?:or)?d|api[-_]?key|signature|credential|session|csrf|xsrf|private[-_]?key|bearer|e-?mail|phone/i;
const SENSITIVE_KEYS = new Set([
  "auth", "code", "state", "invite", "key", "sig", "otp", "pin", "dsn", "blob", "encryptedpayload", "encrypted_payload",
  "email", "e-mail", "mail", "phone", "phone_number", "phonenumber", "mobile", "tel", "sms", "ssn",
  "ip", "ip_address", "$ip", "x-forwarded-for", "x-real-ip", "forwarded", "cf-connecting-ip", "true-client-ip", "x-client-ip", "client-ip"
]);
/** Path segments whose next segment is a private link token, like `/calendar-feed/<token>.ics`. */
const SECRET_PATH_PARENTS = new Set([
  "calendar-feed", "public", "invite", "invites", "accept-invite", "token", "tokens", "unsubscribe", "reset-password", "verify", "magic-link"
]);
const URL_KEYS = new Set(["url", "from", "to", "href", "referrer", "referer"]);
const URL_HEADERS = new Set(["referer", "referrer", "origin", "location"]);
/** PostHog's own routing and random session identifiers; none of them describe a person. */
const ANALYTICS_PASSTHROUGH = new Set([
  "token", "distinct_id", "$device_id", "$session_id", "$window_id", "$insert_id", "$anon_distinct_id", "$pageview_id", "$prev_pageview_id",
  "$lib", "$lib_version", "$lib_rate_limit_remaining_tokens", "$configured_session_timeout_ms", "$time", "$sent_at"
]);

/** Placeholders match whole and trailing punctuation stays in the sentence, so scrubbing is idempotent. */
const ABSOLUTE_URL = /\bhttps?:\/\/(?:\[(?:Filtered|email|phone)\]|[^\s"'<>`.,;:!?)\]}]|[.,;:!?)\]}](?=[^\s"'<>`.,;:!?)\]}]))+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/gi;
const INTERNATIONAL_PHONE = /(^|[^\w+])(\+\d[\d\s().-]{6,}\d)(?!\w)/g;
const NATIONAL_PHONE = /(^|[^\w+])(\(?\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4})(?!\w)/g;
const TEL_URI = /\btel:[+\d().\s-]{7,}/gi;
const AUTH_SCHEME = /\b(Bearer|Basic|Digest|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const JWT = /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g;
const TELEGRAM_BOT_TOKEN = /\d{6,12}:[\w-]{30,}/g;
const INTEGRATION_KEY_SETTING = /\bINTEGRATION_SECRETS_(?:KEYS|ENCRYPTION_KEY)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,]+(?:\s*,\s*[^\s,]+)*)/gi;
const PROVIDER_SECRET = /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|\bwhsec_[A-Za-z0-9]{10,}|\bsk-[A-Za-z0-9_-]{20,}|\bya29\.[\w-]{10,}|\b1\/\/[\w-]{20,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bxox[abpr]-[\w-]{10,}|\beyJ2Ijo[A-Za-z0-9_-]{20,}|\bEAA[A-Za-z0-9]{30,}|\b(?:act|rft)\.[A-Za-z0-9!*_.-]{20,}/g;
/** Route parameters such as `:token` or `[token]` are names, not secrets, and placeholders are already scrubbed. */
const FEED_PATH = /\/calendar-feed\/(?![:[])[^\s/?#"'<>`]+/gi;
const PUBLIC_TOKEN_PATH = /\/(public|invite|invites|token|tokens|unsubscribe)\/(?![:[])[^\s/?#"'<>`]+/gi;
const SENSITIVE_QUERY = /([?&;])([\w.$-]+)=((?:\[(?:Filtered|email|phone)\]|[^&#\s"'<>`.,;:!?)\]}]|[.,;:!?)\]}](?=[^\s&#"'<>`.,;:!?)\]}]))*)/g;
const BARE_NANP_PHONE = /(^|[^\w+])(1?[2-9]\d{2}[2-9]\d{6})(?!\w)/g;
const OPAQUE_TOKEN = /^[A-Za-z0-9_~.+=-]{40,}$/;
const DIGITS_ONLY_PHONE = /^\+?\d{10,15}$/;
const FILE_EXTENSION = /\.(?:js|mjs|css|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|json|txt|xml|webmanifest)$/i;
const ANALYTICS_CLICK_IDS = new Set([
  "gclid", "gbraid", "wbraid", "dclid", "fbclid", "msclkid", "twclid", "ttclid", "li_fat_id", "igshid", "mc_cid", "mc_eid",
  "rdt_cid", "epik", "qclid", "sccid", "irclid", "_kx"
]);

/**
 * Generic page names PostHog may keep. Anything else in `$title` — a gig, a venue,
 * a band — is replaced with the section of the path, never the document title.
 */
const ANALYTICS_PAGE_TITLES: Record<string, string> = {
  dashboard: "Today",
  setup: "Get started",
  band: "Band profile",
  manager: "Manager",
  operations: "Band operations",
  calendar: "Calendar",
  rehearsals: "Rehearsals",
  venues: "Venues",
  contacts: "Contacts",
  fans: "Fans",
  assets: "Files",
  booking: "Venue pipeline",
  "booking-loop": "Weekly loop",
  prospects: "Find shows",
  "market-sprints": "Market sprints",
  "booking-campaigns": "Pitch campaigns",
  "booking-agent": "Booking agent",
  "booking-inbox": "Booking replies",
  tasks: "Tasks",
  social: "Social",
  approvals: "Approvals",
  summary: "Weekly summary",
  notifications: "Notifications",
  activity: "Activity",
  team: "Team",
  onboarding: "Onboarding",
  "show-day": "Show day",
  setlists: "Stage",
  help: "Help"
};
const SAFE_ANALYTICS_TITLES = new Set(["BandDuder", ...Object.values(ANALYTICS_PAGE_TITLES)]);

function analyticsPathname(properties: Record<string, unknown>) {
  for (const key of ["$pathname", "$session_entry_pathname"]) {
    const value = properties[key];
    if (typeof value === "string" && value.startsWith("/")) return value.split(/[?#]/, 1)[0] || "/";
  }
  for (const key of ["$current_url", "$session_entry_url"]) {
    const value = properties[key];
    if (typeof value !== "string" || !value) continue;
    try {
      return new URL(value, "http://scrub.invalid").pathname || "/";
    } catch {
      continue;
    }
  }
  return "/";
}

/** A page title with private gig and venue names replaced by a section label. */
export function generalizeAnalyticsTitle(title: string, properties: Record<string, unknown> = {}): string {
  const trimmed = title.trim();
  if (SAFE_ANALYTICS_TITLES.has(trimmed)) return trimmed;
  const segment = analyticsPathname(properties).split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
  return ANALYTICS_PAGE_TITLES[segment] ?? "BandDuder";
}

/**
 * Sentry's `dataCollection` with every category off: no user details or IP, cookies, headers,
 * bodies, query values, local variables, queue arguments, database values, or source lines.
 */
export function sentryDataCollection() {
  return {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    frameContextLines: 0
  };
}

export function isSensitiveKey(key: string) {
  const normalized = key.trim().toLowerCase();
  return SENSITIVE_KEYS.has(normalized) || SENSITIVE_KEY_PARTS.test(normalized);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function digitCount(value: string) {
  return value.replace(/\D/g, "").length;
}

function looksOpaque(value: string) {
  return OPAQUE_TOKEN.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value);
}

/** Contact details and credentials in free text. URLs are left to `scrubUrl`. */
function scrubPlainText(value: string) {
  return value
    .replace(INTEGRATION_KEY_SETTING, FILTERED)
    .replace(AUTH_SCHEME, (_match, scheme: string) => `${scheme} ${FILTERED}`)
    .replace(JWT, FILTERED)
    .replace(TELEGRAM_BOT_TOKEN, FILTERED)
    .replace(PROVIDER_SECRET, FILTERED)
    .replace(FEED_PATH, (match) => `/calendar-feed/${FILTERED}${/\.ics$/i.test(match) ? ".ics" : ""}`)
    .replace(PUBLIC_TOKEN_PATH, (_match, parent: string) => `/${parent}/${FILTERED}`)
    .replace(SENSITIVE_QUERY, (match, separator: string, key: string) => (isSensitiveKey(safeDecode(key)) ? `${separator}${key}=${FILTERED}` : match))
    .replace(TEL_URI, `tel:${PHONE_PLACEHOLDER}`)
    .replace(EMAIL, EMAIL_PLACEHOLDER)
    .replace(INTERNATIONAL_PHONE, (match, prefix: string, phone: string) => {
      const digits = digitCount(phone);
      return digits >= 8 && digits <= 15 ? `${prefix}${PHONE_PLACEHOLDER}` : match;
    })
    .replace(NATIONAL_PHONE, (_match, prefix: string) => `${prefix}${PHONE_PLACEHOLDER}`)
    .replace(BARE_NANP_PHONE, (_match, prefix: string) => `${prefix}${PHONE_PLACEHOLDER}`);
}

/** Free text such as an error message or breadcrumb: URLs, credentials, emails and phone numbers. */
export function scrubText(value: string): string {
  if (!value) return value;
  return scrubPlainText(value.replace(ABSOLUTE_URL, (url) => scrubUrl(url)));
}

function scrubPathSegment(segment: string, parent: string | undefined) {
  if (!segment) return segment;
  const decoded = safeDecode(segment);
  if (/^[:[]/.test(decoded)) return segment;
  if (parent && SECRET_PATH_PARENTS.has(parent.toLowerCase())) return `${FILTERED}${/\.ics$/i.test(decoded) ? ".ics" : ""}`;
  if (/\.ics$/i.test(decoded)) return `${FILTERED}.ics`;
  if (/^bot\d{6,12}:[\w-]{30,}$/.test(decoded)) return `bot${FILTERED}`;
  if (FILE_EXTENSION.test(decoded)) return segment;
  if (DIGITS_ONLY_PHONE.test(decoded.replace(/[\s().-]/g, "")) && digitCount(decoded) >= 10 && /^[+\d\s().-]+$/.test(decoded)) return PHONE_PLACEHOLDER;
  if (looksOpaque(decoded)) return FILTERED;
  const scrubbed = scrubPlainText(decoded);
  return scrubbed === decoded ? segment : scrubbed;
}

function scrubPath(pathname: string) {
  const segments = pathname.split("/");
  return segments.map((segment, index) => scrubPathSegment(segment, index > 0 ? safeDecode(segments[index - 1] ?? "") : undefined)).join("/");
}

function scrubQueryValue(key: string, value: string): string {
  if (isSensitiveKey(key)) return FILTERED;
  if (/^https?:\/\//i.test(value)) return scrubUrl(value);
  if (DIGITS_ONLY_PHONE.test(value)) return PHONE_PLACEHOLDER;
  if (looksOpaque(value)) return FILTERED;
  return scrubPlainText(value);
}

function encodeQueryPart(value: string) {
  return value === FILTERED || value === EMAIL_PLACEHOLDER || value === PHONE_PLACEHOLDER ? value : encodeURIComponent(value);
}

function scrubQuery(search: string) {
  const params = new URLSearchParams(search);
  const parts: string[] = [];
  params.forEach((value, key) => {
    parts.push(`${encodeURIComponent(key)}=${encodeQueryPart(scrubQueryValue(key, value))}`);
  });
  return parts.length ? `?${parts.join("&")}` : "";
}

/**
 * A URL with private link tokens, sensitive query values, emails and phone numbers filtered.
 * Credentials in the authority and the fragment are dropped. Relative URLs stay relative.
 */
export function scrubUrl(value: string, options: { keepQuery?: boolean } = {}): string {
  const raw = value.trim();
  if (!raw) return value;
  const protocolRelative = raw.startsWith("//");
  const absolute = protocolRelative || /^[a-z][a-z\d+.-]*:/i.test(raw);
  let parsed: URL;
  try {
    parsed = new URL(protocolRelative ? `https:${raw}` : raw, "http://scrub.invalid");
  } catch {
    return scrubPlainText(raw);
  }
  if (absolute && parsed.protocol !== "http:" && parsed.protocol !== "https:") return scrubPlainText(raw);
  const origin = !absolute ? "" : protocolRelative ? `//${parsed.host}` : `${parsed.protocol}//${parsed.host}`;
  const search = options.keepQuery === false ? "" : scrubQuery(parsed.search);
  return `${origin}${scrubPath(parsed.pathname)}${search}`;
}

function scrubUrlish(value: string) {
  return /^(?:https?:)?\/\//i.test(value) || value.startsWith("/") ? scrubUrl(value) : scrubText(value);
}

/** Header values with credentials, cookies and client IPs filtered; referrers scrubbed like URLs. */
export function scrubHeaders(headers: Record<string, unknown>): Record<string, unknown> {
  const scrubbed: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (isSensitiveKey(name)) scrubbed[name] = FILTERED;
    else if (URL_HEADERS.has(name.toLowerCase())) {
      scrubbed[name] = Array.isArray(value) ? value.map((item) => (typeof item === "string" ? scrubUrlish(item) : scrubValue(item))) : typeof value === "string" ? scrubUrlish(value) : scrubValue(value);
    } else scrubbed[name] = scrubValue(value);
  }
  return scrubbed;
}

/** Any JSON-like value: sensitive keys are filtered and every string is scrubbed. */
export function scrubValue(value: unknown, ancestors: object[] = []): unknown {
  if (typeof value === "string") return scrubText(value);
  if (!value || typeof value !== "object") return value;
  if (ancestors.length > 10 || ancestors.includes(value)) return FILTERED;
  const path = [...ancestors, value];
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, path));
  const scrubbed: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    scrubbed[key] = isSensitiveKey(key) ? FILTERED : URL_KEYS.has(key.toLowerCase()) && typeof item === "string" ? scrubUrlish(item) : scrubValue(item, path);
  }
  return scrubbed;
}

function scrubQueryString(value: unknown): unknown {
  if (typeof value === "string") return scrubQuery(value.startsWith("?") ? value : `?${value}`).replace(/^\?/, "");
  if (Array.isArray(value)) {
    return value.map((pair) => (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string" ? [pair[0], scrubQueryValue(pair[0], pair[1])] : scrubValue(pair)));
  }
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, typeof item === "string" ? scrubQueryValue(key, item) : scrubValue(item)]));
  }
  return value;
}

function scrubRequest(request: Record<string, unknown>) {
  const scrubbed: Record<string, unknown> = {};
  if (typeof request.method === "string") scrubbed.method = request.method;
  if (typeof request.url === "string") scrubbed.url = scrubUrl(request.url);
  if (request.query_string !== undefined) scrubbed.query_string = scrubQueryString(request.query_string);
  if (isRecord(request.headers)) scrubbed.headers = scrubHeaders(request.headers);
  return scrubbed;
}

function scrubException(exception: unknown) {
  if (!isRecord(exception)) return exception;
  const scrubbed: Record<string, unknown> = { ...exception };
  if (typeof exception.value === "string") scrubbed.value = scrubText(exception.value);
  const stacktrace = exception.stacktrace;
  if (isRecord(stacktrace) && Array.isArray(stacktrace.frames)) {
    scrubbed.stacktrace = {
      ...stacktrace,
      frames: stacktrace.frames.map((frame) => (isRecord(frame) && frame.vars !== undefined ? { ...frame, vars: scrubValue(frame.vars) } : frame))
    };
  }
  return scrubbed;
}

/** A Sentry breadcrumb with URLs, messages and data scrubbed. */
export function scrubSentryBreadcrumb<T>(breadcrumb: T): T {
  if (!isRecord(breadcrumb)) return breadcrumb;
  const scrubbed: Record<string, unknown> = { ...breadcrumb };
  if (typeof breadcrumb.message === "string") scrubbed.message = scrubText(breadcrumb.message);
  if (isRecord(breadcrumb.data)) scrubbed.data = scrubValue(breadcrumb.data);
  return scrubbed as T;
}

/**
 * A Sentry error event with no user, cookies, request body or credentials, and with
 * URLs, headers, messages, breadcrumbs and extra data scrubbed.
 */
export function scrubSentryEvent<T>(event: T): T {
  if (!isRecord(event)) return event;
  const scrubbed: Record<string, unknown> = { ...event };
  delete scrubbed.user;
  if (isRecord(event.request)) scrubbed.request = scrubRequest(event.request);
  if (typeof event.message === "string") scrubbed.message = scrubText(event.message);
  if (typeof event.transaction === "string") scrubbed.transaction = scrubText(event.transaction);
  for (const key of ["logentry", "extra", "contexts", "tags"]) {
    if (event[key] !== undefined) scrubbed[key] = scrubValue(event[key]);
  }
  const exception = event.exception;
  if (isRecord(exception) && Array.isArray(exception.values)) scrubbed.exception = { ...exception, values: exception.values.map(scrubException) };
  if (Array.isArray(event.breadcrumbs)) scrubbed.breadcrumbs = event.breadcrumbs.map((breadcrumb) => scrubSentryBreadcrumb(breadcrumb));
  return scrubbed as T;
}

/**
 * PostHog event properties with no IP, no GeoIP lookup, no ad click IDs, page URLs without
 * query strings, referrers reduced to their site, and every other value scrubbed.
 */
export function scrubAnalyticsProperties(properties: Record<string, unknown>): Record<string, unknown> {
  const scrubbed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    const bare = key.replace(/^\$(?:initial_|session_entry_)?/, "").toLowerCase();
    if (key === "$ip" || ANALYTICS_CLICK_IDS.has(bare)) continue;
    if (bare === "title" && typeof value === "string") {
      scrubbed[key] = generalizeAnalyticsTitle(value, properties);
      continue;
    }
    if (ANALYTICS_PASSTHROUGH.has(key)) {
      scrubbed[key] = value;
    } else if (typeof value === "string" && /referr?er$/.test(bare) && /^https?:\/\//i.test(value)) {
      try {
        scrubbed[key] = new URL(value).origin;
      } catch {
        scrubbed[key] = FILTERED;
      }
    } else if (typeof value === "string" && /(?:url|pathname)$/.test(bare)) {
      scrubbed[key] = scrubUrl(value, { keepQuery: false });
    } else {
      scrubbed[key] = isSensitiveKey(bare) ? FILTERED : scrubValue(value);
    }
  }
  scrubbed.$geoip_disable = true;
  return scrubbed;
}

const SENTRY_RELEASE_MAX = 200;

/**
 * Bidi overrides, zero-width marks, and other invisible characters that must
 * not hide a credential or a path inside a release name.
 */
function hasHiddenReleaseChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true;
    if (code === 0x00ad || code === 0x034f || code === 0x061c || code === 0x180e || code === 0xfeff) return true;
    if (code === 0x2028 || code === 0x2029) return true;
    if (code >= 0x200b && code <= 0x200f) return true;
    if (code >= 0x202a && code <= 0x202e) return true;
    if (code === 0x2060 || (code >= 0x2066 && code <= 0x206f)) return true;
    if (code >= 0xfff9 && code <= 0xfffb) return true;
  }
  return false;
}

/**
 * `user:pass@` or `user:pass@host`. `package@version` has no password colon
 * and stays a valid release name.
 */
function hasEmbeddedReleaseCredentials(value: string): boolean {
  return /:[^@\s]*@/.test(value);
}

/** True for a trimmed release name that is safe to publish on an error event. */
export function isSafeSentryRelease(value: string): boolean {
  if (!value || value.length > SENTRY_RELEASE_MAX) return false;
  if (/\s/.test(value) || value.includes("://")) return false;
  if (value.includes("/") || value.includes("..")) return false;
  if (hasEmbeddedReleaseCredentials(value) || hasHiddenReleaseChar(value)) return false;
  return true;
}

/**
 * A non-secret Sentry release name. Blank, spaced, URL-shaped, credentialed,
 * path-like, and hidden-character values are omitted so a missing or mistaken
 * env var never blocks startup and never tags an event with a secret.
 * `package@version` and a git SHA stay valid.
 */
export function sentryReleaseName(value: string | undefined | null): string | undefined {
  if (typeof value !== "string") return undefined;
  // Trim would strip a leading BOM and publish a different name. Reject first.
  if (hasHiddenReleaseChar(value)) return undefined;
  const trimmed = value.trim();
  if (!isSafeSentryRelease(trimmed)) return undefined;
  return trimmed;
}

/**
 * Turn a Nest (or other JSON) error body into an operator-facing sentence.
 * Raw JSON, HTML, and empty bodies fail closed to a short fallback so a
 * fail-close 400 is readable instead of dumped as transport text.
 */
export function operatorApiErrorMessage(body: string, fallback: string): string {
  const trimmed = body.trim();
  if (!trimmed) return fallback;

  try {
    const parsed: unknown = JSON.parse(trimmed);
    const fromJson = messageFromUnknown(parsed);
    if (fromJson) return fromJson;
  } catch {
    /* not JSON */
  }

  if (trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith("<")) {
    return fallback;
  }
  return trimmed.length > 500 ? `${trimmed.slice(0, 497)}...` : trimmed;
}

function messageFromUnknown(value: unknown): string | null {
  if (typeof value === "string") {
    const text = value.trim();
    return text ? text : null;
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean);
    return parts.length ? parts.join(" ") : null;
  }
  if (!value || typeof value !== "object") return null;
  const record = value as { message?: unknown; error?: unknown };
  const fromMessage = messageFromUnknown(record.message);
  if (fromMessage) return fromMessage;
  if (typeof record.error === "string" && record.error.trim()) return record.error.trim();
  return null;
}

/** Show a recovery step for an action without printing transport or database errors. */
export function operatorActionErrorMessage(
  cause: unknown,
  fallback: string,
  recognized: readonly (readonly [string | RegExp, string])[] = []
): string {
  if (!cause || typeof cause !== "object") return fallback;
  const message = "message" in cause ? cause.message : null;
  if (typeof message === "string") {
    const match = recognized.find(([pattern]) =>
      typeof pattern === "string" ? pattern === message : pattern.test(message)
    );
    if (match) return match[1];
  }

  const status = "status" in cause ? cause.status : null;
  if (status === 409 && typeof message === "string" && /^(This draft changed|The message or its recipients changed|Reopen this draft|This request was already used|This approval changed|We couldn’t confirm delivery)/.test(message)) return message;
  if (status === 401) return "Your session expired. Sign in again, then return to this page.";
  if (status === 403) return "Your account lacks access to this action. Ask a band owner to check your access.";
  if (status === 429) return "Too many requests at once. Wait a moment, then try again.";
  return fallback;
}

/** The API refuses a calendar carry-out before claiming it when this band has no Google Calendar of its own. */
export const CALENDAR_NOT_CONNECTED_MESSAGE =
  "No Google Calendar is connected for this band, so nothing was added. Use the private calendar link on Shows to add this show to your calendar.";

export function calendarNotConnected(cause: unknown): boolean {
  if (!cause || typeof cause !== "object") return false;
  const { status, message } = cause as { status?: unknown; message?: unknown };
  return status === 400 && message === CALENDAR_NOT_CONNECTED_MESSAGE;
}

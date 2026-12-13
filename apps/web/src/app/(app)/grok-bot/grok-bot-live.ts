import { scrubClipboardText } from "@storyboard/shared";

/** How often an open handoff list asks the API for Grok Bot callback updates. */
export const GROKBOT_LIVE_POLL_MS = 6_000;
/** A `dispatch pending` row older than this can be retried. Keep in step with the API TTL. */
export const DISPATCH_PENDING_STALE_MS = 120_000;
/** Stop after this many poll failures that are not an auth rejection. */
export const GROKBOT_LIVE_POLL_MAX_FAILURES = 3;

const LIVE_STATUSES = new Set(["sent", "in_progress"]);

/**
 * Next wait after a poll. Null means stop: 401/403 immediately, and other
 * failures after a short backoff. A clean poll waits the normal interval.
 */
export function grokBotPollDelay(consecutiveFailures: number, status?: number | null): number | null {
  if (status === 401 || status === 403) return null;
  if (consecutiveFailures >= GROKBOT_LIVE_POLL_MAX_FAILURES) return null;
  const exponent = Math.max(0, consecutiveFailures);
  return GROKBOT_LIVE_POLL_MS * 2 ** exponent;
}

/** Poll only while Grok Bot may still post a callback for one of these handoffs. */
export function grokBotNeedsLivePoll(rows: ReadonlyArray<{ status: string }>): boolean {
  return rows.some((row) => LIVE_STATUSES.has(row.status));
}

/** The same briefing text the card shows, before clipboard redaction. */
export function briefingCopyText(briefing: { text?: string | null; packet?: unknown } | null | undefined): string {
  if (!briefing) return "";
  if (briefing.packet && typeof briefing.packet === "object") return JSON.stringify(briefing.packet, null, 2);
  return typeof briefing.text === "string" ? briefing.text : "";
}

/** Clipboard text: hidden characters removed, then emails, phones, and tokens redacted. */
export function scrubbedBriefingCopy(briefing: { text?: string | null; packet?: unknown } | null | undefined): string {
  return scrubClipboardText(briefingCopyText(briefing));
}

/**
 * Wall-clock instant when the oldest fresh `dispatch pending` row becomes
 * retryable. Null when none of the failed pending rows are still inside the
 * stale TTL. A row with no timestamp stays locked and does not schedule a wait.
 * The instant is one millisecond past the TTL so a `<=` in-flight check unlocks.
 */
export function freshDispatchPendingUnlockAt(
  rows: ReadonlyArray<{ status: string; lastError?: string | null; updatedAt?: string | null }>,
  now = Date.now()
): number | null {
  let soonest: number | null = null;
  for (const row of rows) {
    if (row.status !== "failed" || row.lastError !== "dispatch pending") continue;
    const updated = Date.parse(row.updatedAt ?? "");
    if (!Number.isFinite(updated)) continue;
    if (now - updated > DISPATCH_PENDING_STALE_MS) continue;
    const unlockAt = updated + DISPATCH_PENDING_STALE_MS + 1;
    if (soonest === null || unlockAt < soonest) soonest = unlockAt;
  }
  return soonest;
}

/**
 * True while a send is still in flight. A missing timestamp stays in flight so
 * a fresh pending row is not retried before the API can prove it is stale.
 */
export function handoffDispatchInFlight(
  row: { lastError?: string | null; updatedAt?: string | null },
  now = Date.now()
): boolean {
  if (row.lastError !== "dispatch pending") return false;
  const updated = Date.parse(row.updatedAt ?? "");
  if (!Number.isFinite(updated)) return true;
  return now - updated <= DISPATCH_PENDING_STALE_MS;
}

/**
 * A short, safe explanation of a failed dispatch. Unknown text is withheld so a
 * phone, email, venue name, or secret stored by mistake cannot render.
 */
export function handoffDispatchAlert(lastError: string | null | undefined): string | null {
  const text = lastError?.trim() ?? "";
  if (!text || text === "dispatch pending") return null;
  if (text === "webhook timed out") return "Grok Bot did not answer in time.";
  if (text === "webhook unreachable") return "Grok Bot could not be reached.";
  const status = /^webhook responded (\d{3})$/.exec(text);
  if (status) return `Grok Bot did not accept the handoff (${status[1]}).`;
  return null;
}

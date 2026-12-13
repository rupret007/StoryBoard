/** How often an open handoff list asks the API for Grok Bot callback updates. */
export const GROKBOT_LIVE_POLL_MS = 6_000;

const LIVE_STATUSES = new Set(["sent", "in_progress"]);

/** Poll only while Grok Bot may still post a callback for one of these handoffs. */
export function grokBotNeedsLivePoll(rows: ReadonlyArray<{ status: string }>): boolean {
  return rows.some((row) => LIVE_STATUSES.has(row.status));
}

/** The same briefing text the card shows, ready for the clipboard. */
export function briefingCopyText(briefing: { text?: string | null; packet?: unknown } | null | undefined): string {
  if (!briefing) return "";
  if (briefing.packet && typeof briefing.packet === "object") return JSON.stringify(briefing.packet, null, 2);
  return typeof briefing.text === "string" ? briefing.text : "";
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

export const PITCH_DRAFT_SAFETY_COPY = "This creates a draft. Nothing is sent.";

export const COMMAND_HELPER_COPY =
  "Ask in plain words; risky work creates an approval row — nothing sends silently.";

export const NO_AUTO_PITCH_COPY =
  "StoryBoard will not send a pitch; a person still books";

export const BOOKING_TERMS_APPLIED_COPY =
  `Reviewed terms were saved on the linked opportunity. Null analysis fields did not erase recorded fees. Next: confirm this booking when you are ready. ${NO_AUTO_PITCH_COPY}.`;

/**
 * Plain-words summary of a reply sync: how many new replies arrived, and how many tracked
 * threads could not be read. A failed count is not a silent zero — the operator must see it
 * and be told to retry with the existing Check for replies button.
 */
export function bookingReplySyncNotice(result: { created: number; failed: number }): string {
  const created = Math.max(0, Math.trunc(Number(result.created) || 0));
  const failed = Math.max(0, Math.trunc(Number(result.failed) || 0));
  const createdPart = `${created} new ${created === 1 ? "reply" : "replies"} found.`;
  if (failed === 0) return createdPart;
  const failedPart = `${failed} tracked ${failed === 1 ? "thread" : "threads"} could not be checked. Check for replies to try again.`;
  return created === 0 ? failedPart : `${createdPart} ${failedPart}`;
}

export const TEAM_INVITE_HEADING = "Invite a bandmate";

export const TEAM_ROLE_HINTS = {
  owner: { label: "Owner", hint: "Full control of this band workspace." },
  member: { label: "Member", hint: "Changes shows, tasks, and booking records." },
  viewer: { label: "Viewer", hint: "Sees the records; cannot change them." }
} as const;

export type TeamInviteRole = keyof typeof TEAM_ROLE_HINTS;

/**
 * Accept a raw invite token or a pasted onboarding URL that carries `invite`.
 * Unknown shapes stay as trimmed text so the API can still reject them.
 */
export function parseInviteInput(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    const fromQuery = url.searchParams.get("invite")?.trim();
    if (fromQuery) return fromQuery;
  } catch {
    // Relative paths and bare tokens are handled below.
  }
  const queryMatch = trimmed.match(/[?&]invite=([^&#]+)/i);
  if (queryMatch?.[1]) {
    try {
      return decodeURIComponent(queryMatch[1]).trim();
    } catch {
      return queryMatch[1].trim();
    }
  }
  return trimmed;
}

export function countHintWords(value: string): number {
  return value
    .replace(/[.,;:!?]/g, " ")
    .split(/\s+/)
    .filter(Boolean).length;
}

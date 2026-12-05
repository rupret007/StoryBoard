/**
 * Plain-reading preview of what an email approval will send, and how long it
 * has been waiting. Pure; reads only what the approval already carries.
 */

export type ApprovalEmailPreview = {
  to: string | null;
  subject: string | null;
  body: string | null;
};

/** After this many whole days a waiting approval gets a "check it again" note. */
export const APPROVAL_STALE_DAYS = 3;

export type ApprovalAge = {
  /** Whole days since it was prepared. */
  days: number;
  label: string;
  /** True once the approval has waited long enough that its facts may have moved. */
  stale: boolean;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Every email an approval would create or send, in order. Never throws. */
export function approvalEmailPreviews(payload: unknown): ApprovalEmailPreview[] {
  const drafts = record(payload)?.drafts;
  if (!Array.isArray(drafts)) return [];
  return drafts.flatMap((draft) => {
    const entry = record(draft);
    const message = record(entry?.message) ?? entry;
    if (!message) return [];
    const preview = { to: text(message.to), subject: text(message.subject), body: text(message.body) };
    return preview.to || preview.subject || preview.body ? [preview] : [];
  });
}

function plural(count: number, unit: string) {
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

/** How long an approval has waited, measured against a server timestamp. */
export function approvalAge(createdAt: string, now: string): ApprovalAge | null {
  const created = Date.parse(createdAt);
  const current = Date.parse(now);
  if (Number.isNaN(created) || Number.isNaN(current)) return null;
  const minutes = Math.max(0, Math.floor((current - created) / 60_000));
  const days = Math.floor(minutes / 1_440);
  const label =
    minutes < 2 ? "Prepared just now"
    : minutes < 60 ? `Prepared ${plural(minutes, "minute")}`
    : minutes < 1_440 ? `Prepared ${plural(Math.floor(minutes / 60), "hour")}`
    : `Prepared ${plural(days, "day")}`;
  return { days, label, stale: days >= APPROVAL_STALE_DAYS };
}

export type ApprovalOneStep = {
  /** Button text for approving and running in one tap. */
  label: string;
  /** What the tap does, in plain words, shown next to the button. */
  effect: string;
};

/**
 * Email approvals can be approved and run in one tap. Both steps still happen
 * and are recorded separately, and only a person's tap starts them. Everything
 * else (calendar holds, Drive folders, social posts) keeps approve and run apart.
 */
export function approvalOneStep(actionType: string, emails: ApprovalEmailPreview[]): ApprovalOneStep | null {
  const count = emails.length;
  if (count === 0) return null;
  const noun = count === 1 ? "email" : "emails";
  if (actionType === "outbound_email_send_batch") {
    const to = count === 1 ? emails[0]?.to : null;
    return { label: "Approve and send", effect: `Sends ${count} ${noun}${to ? ` to ${to}` : ""} as soon as you tap.` };
  }
  if (actionType === "outbound_email_batch") {
    return { label: "Approve and make drafts", effect: `Makes ${count} Gmail ${count === 1 ? "draft" : "drafts"}. Nothing is sent.` };
  }
  return null;
}

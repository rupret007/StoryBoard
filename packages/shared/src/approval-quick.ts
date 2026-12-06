/**
 * Quick approval queue: a phone-sized summary of one pending approval. Pure;
 * reads only what the approval already carries. Deciding here records approve
 * or reject only. Running approved work stays a separate step in Approvals.
 */

export type QuickApprovalInput = {
  id: string;
  title: string;
  actionType: string;
  payload: unknown;
  opportunityId?: string | null;
  eventId?: string | null;
  campaignId?: string | null;
  createdAt?: string | null;
};

export type QuickApprovalView = {
  id: string;
  title: string;
  kind: string;
  /** How many messages or items the approval covers. */
  count: number;
  subject: string | null;
  /** The start of the first draft, trimmed to a phone screen. */
  excerpt: string | null;
  /** Reply-voice lint flags recorded when the draft was prepared. */
  voiceFlags: string[];
  /** Where to change the draft before deciding. */
  editHref: string;
  editLabel: string;
};

const KIND_LABELS: Record<string, string> = {
  outbound_email_batch: "Email drafts",
  outbound_email_send_batch: "Email to send",
  gmail_draft: "Email draft",
  calendar_hold_batch: "Calendar holds",
  booking_reply_confirm: "Reply to confirm",
  venue_contact_add: "New venue contact",
  booking_agent_reply_review: "Reply to review",
  release_checklist_draft: "Release checklist"
};

export const QUICK_EXCERPT_LIMIT = 280;
export const UNCONFIRMED_APPROVAL_DECISION = "StoryBoard couldn’t confirm your decision. Refresh Approvals to check whether your decision was saved.";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function excerpt(body: string | null) {
  if (!body) return null;
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > QUICK_EXCERPT_LIMIT ? `${flat.slice(0, QUICK_EXCERPT_LIMIT - 1).trimEnd()}…` : flat;
}

export function quickApprovalView(item: QuickApprovalInput): QuickApprovalView {
  const payload = record(item.payload);
  const drafts = Array.isArray(payload?.drafts) ? payload.drafts : [];
  const first = record(record(drafts[0])?.message) ?? record(drafts[0]);
  const items = Array.isArray(payload?.items) ? payload.items : Array.isArray(payload?.holds) ? payload.holds : [];
  const count = drafts.length || items.length || 1;
  // Stored flags are lintReplyVoice objects ({ code, message }); older payloads may hold bare codes.
  const voiceFlags = (Array.isArray(payload?.voiceFlags) ? payload.voiceFlags : []).flatMap((flag) => {
    const entry = record(flag);
    const message = text(entry?.message);
    if (message) return [message];
    const code = text(flag) ?? text(entry?.code);
    if (code === "as_an_ai" || code === "assistant_voice") return ["This draft has wording that sounds automated."];
    return code ? ["Review the tone of this draft."] : [];
  });

  let editHref = "/approvals";
  let editLabel = "Open in Approvals";
  if (typeof payload?.bookingReplyId === "string") { editHref = "/booking-inbox"; editLabel = "Edit in Booking inbox"; }
  else if (item.campaignId) { editHref = "/booking-campaigns"; editLabel = "Edit the campaign"; }
  else if (item.eventId) { editHref = `/operations/events/${encodeURIComponent(item.eventId)}`; editLabel = "Open the show"; }
  else if (item.opportunityId) { editHref = "/booking"; editLabel = "Open the booking"; }

  return {
    id: item.id,
    title: item.title,
    kind: KIND_LABELS[item.actionType] ?? "Approval",
    count,
    subject: text(first?.subject),
    excerpt: excerpt(text(first?.body)),
    voiceFlags,
    editHref,
    editLabel
  };
}

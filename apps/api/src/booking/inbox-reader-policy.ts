import { ApprovalStatus } from "../generated/prisma/client";
import {
  cleanInboxText,
  type InboxCategory,
  type InboxRead
} from "@storyboard/shared";
import type { ApprovalCreateSpec } from "../approvals/approvals.service";
import { GMAIL_READONLY_SCOPE } from "../integrations/google-oauth.constants";

export type InboxReaderSource = "fixtures" | "gmail" | "none";
export type InboxReaderStatus =
  | "demo"
  | "ready"
  | "not_connected"
  | "reconnect_required"
  | "read_not_granted"
  | "owner_only";
export type InboxPreviewReason = "dev_login" | "demo_band";

export type InboxConnectionFacts = { status: string; scopes: readonly string[]; hasSecrets: boolean } | null;

/**
 * Where the inbox reader may read from. Dev login and the demo band only ever
 * see fixture mail; a real inbox needs the band's own active Google connection
 * with gmail.readonly in its stored scopes, opened by an owner.
 */
export function inboxReaderAccess(input: {
  devLogin: boolean;
  demoWorkspace: boolean;
  isOwner: boolean;
  connection: InboxConnectionFacts;
}): { source: InboxReaderSource; status: InboxReaderStatus; previewReason: InboxPreviewReason | null } {
  if (input.devLogin) return { source: "fixtures", status: "demo", previewReason: "dev_login" };
  if (input.demoWorkspace) return { source: "fixtures", status: "demo", previewReason: "demo_band" };
  const connection = input.connection;
  if (!connection || !connection.hasSecrets || (connection.status !== "active" && connection.status !== "reconnect_required")) {
    return { source: "none", status: "not_connected", previewReason: null };
  }
  if (connection.status === "reconnect_required") return { source: "none", status: "reconnect_required", previewReason: null };
  if (!connection.scopes.includes(GMAIL_READONLY_SCOPE)) return { source: "none", status: "read_not_granted", previewReason: null };
  if (!input.isOwner) return { source: "none", status: "owner_only", previewReason: null };
  return { source: "gmail", status: "ready", previewReason: null };
}

export type InboxLinkRecords = {
  venues: readonly { id: string; artistId: string; name: string; doNotContact: boolean }[];
  contacts: readonly { artistId: string; venueId: string | null; email: string | null }[];
  opportunities: readonly { id: string; artistId: string; venueId: string | null; targetDate: Date | null }[];
};

export type InboxLink = { venueId: string | null; venueName: string | null; opportunityId: string | null; doNotContact: boolean };

const OPEN_STAGES = ["target", "outreach", "conversation", "offer", "hold"] as const;
export const INBOX_OPEN_OPPORTUNITY_STAGES: readonly (typeof OPEN_STAGES)[number][] = OPEN_STAGES;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isoDay = (value: Date) => value.toISOString().slice(0, 10);

/**
 * Links one message to this band's own venue and open deal. Rows for any other
 * band are ignored even when passed in, so a sender known to another band
 * never links here.
 */
export function linkInboxMessage(
  artistId: string,
  message: { fromEmail: string; subject: string; bodyText: string },
  read: Pick<InboxRead, "dates">,
  records: InboxLinkRecords
): InboxLink {
  const venues = records.venues.filter((venue) => venue.artistId === artistId);
  const sender = message.fromEmail.trim().toLowerCase();
  const byContact = records.contacts.find(
    (contact) => contact.artistId === artistId && contact.venueId && contact.email?.trim().toLowerCase() === sender
  );
  let venue = byContact ? venues.find((row) => row.id === byContact.venueId) ?? null : null;
  if (!venue) {
    const text = `${message.subject}\n${message.bodyText}`;
    venue = venues
      .filter((row) => row.name.trim().length >= 4)
      .filter((row) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(row.name.trim())}($|[^\\p{L}\\p{N}])`, "iu").test(text))
      .sort((a, b) => b.name.length - a.name.length)[0] ?? null;
  }
  if (!venue) return { venueId: null, venueName: null, opportunityId: null, doNotContact: false };
  const open = records.opportunities.filter((row) => row.artistId === artistId && row.venueId === venue!.id);
  const dated = open.find((row) => row.targetDate && read.dates.includes(isoDay(row.targetDate)));
  return {
    venueId: venue.id,
    venueName: cleanInboxText(venue.name, 80),
    opportunityId: (dated ?? open[0])?.id ?? null,
    doNotContact: venue.doNotContact
  };
}

export const inboxReplySourceKey = (messageId: string) => `inbox_reply:${messageId}`;
export const INBOX_MESSAGE_ID = /^[A-Za-z0-9_-]{6,64}$/;

/**
 * The approval a "Draft reply" creates: a pending outbound_email_batch with one
 * draft to the sender. Executing it after approval makes a Gmail draft only;
 * there is no campaign on it, so nothing can send from it.
 */
export function inboxDraftApprovalSpec(input: {
  messageId: string;
  threadId: string | null;
  to: string;
  subject: string;
  body: string;
  category: InboxCategory;
  title: string;
  opportunityId: string | null;
  proposedBy: string;
  actorOperatorId: string | null;
}): ApprovalCreateSpec {
  return {
    title: input.title,
    actionType: "outbound_email_batch",
    payload: {
      drafts: [{ message: { to: input.to, subject: input.subject, body: input.body, ...(input.threadId ? { threadId: input.threadId } : {}) } }],
      source: "inbox_reader",
      inboxMessageId: input.messageId,
      inboxCategory: input.category
    },
    opportunityId: input.opportunityId,
    sourceKey: inboxReplySourceKey(input.messageId),
    proposedBy: input.proposedBy,
    status: ApprovalStatus.pending,
    actorOperatorId: input.actorOperatorId
  };
}

export function inboxDraftTitle(venueName: string | null, senderName: string | null | undefined) {
  const who = cleanInboxText(venueName, 60) || cleanInboxText(senderName, 60);
  return who ? `Draft reply to ${who}` : "Draft reply to a booking email";
}

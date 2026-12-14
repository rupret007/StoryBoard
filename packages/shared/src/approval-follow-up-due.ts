import { outboundEmailBatchPayloadSchema } from "./schemas/approvals";
/**
 * Campaign pitch approvals (`outbound_email_batch` / `outbound_email_send_batch`)
 * carry `campaign.recipients[].followUpDueAt`. Execution turns it into the
 * follow-up task, so a pitch saved without it cannot be approved or sent.
 *
 * One rule everywhere: the recipient's own `BookingCampaignRecipient.followUpDueAt`
 * when set, else now + the campaign's `defaultFollowUpDays`. That is what campaign
 * preparation already writes. Follow-up approvals (`followUp`, not `campaign`)
 * legitimately carry only `recipientId` and are never touched here.
 */

export const CAMPAIGN_OUTBOUND_ACTION_TYPES = ["outbound_email_batch", "outbound_email_send_batch"] as const;

/** Prisma default for `BookingCampaign.defaultFollowUpDays`. */
export const DEFAULT_CAMPAIGN_FOLLOW_UP_DAYS = 7;

const DAY_MS = 86_400_000;

/** Start of every refusal for a pitch whose saved payload cannot be read. */
export const OUTBOUND_PAYLOAD_INVALID_PREFIX = "This pitch's saved details are incomplete or invalid";

export const APPROVAL_FOLLOW_UP_BACKFILL_ACTION = "approval.followup_due_backfilled";
export const APPROVAL_FOLLOW_UP_BACKFILL_POLICY = "approval_followup_due_backfill_v1";

export function isCampaignOutboundActionType(actionType: unknown): boolean {
  return typeof actionType === "string" &&
    (CAMPAIGN_OUTBOUND_ACTION_TYPES as readonly string[]).includes(actionType);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * A present follow-up date is valid only if the outbound payload schema accepts it
 * (an ISO datetime string with an offset). Anything else present is malformed.
 */
export function followUpDueAtIsMalformed(value: unknown): boolean {
  if (followUpDueAtIsMissing(value)) return false;
  return !outboundEmailBatchPayloadSchema.shape.campaign.unwrap().shape.recipients.element.shape.followUpDueAt.safeParse(value).success;
}

/** A follow-up date counts as missing when absent, null, or blank. A present but malformed value is not "missing". */
export function followUpDueAtIsMissing(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

/** The recipient's own follow-up date when valid, else now + the campaign's default follow-up days. */
export function defaultCampaignFollowUpDueAt(input: {
  recipientFollowUpDueAt?: Date | string | null;
  defaultFollowUpDays?: number | null;
  now: Date;
}): { followUpDueAt: Date; source: "recipient" | "campaign_default" } {
  const own = validDate(input.recipientFollowUpDueAt);
  if (own) return { followUpDueAt: own, source: "recipient" };
  const days = typeof input.defaultFollowUpDays === "number" && Number.isInteger(input.defaultFollowUpDays) &&
    input.defaultFollowUpDays >= 0
    ? input.defaultFollowUpDays
    : DEFAULT_CAMPAIGN_FOLLOW_UP_DAYS;
  return { followUpDueAt: new Date(input.now.getTime() + days * DAY_MS), source: "campaign_default" };
}

/**
 * Which campaign recipients need a follow-up date. Null when the payload has
 * no campaign block, or every campaign recipient already has one.
 */
export function campaignFollowUpRepairNeeded(payload: unknown): { campaignId: string | null; recipientIds: string[] } | null {
  if (!isRecord(payload) || !isRecord(payload.campaign)) return null;
  const { campaign } = payload;
  if (!Array.isArray(campaign.recipients)) return null;
  const missing = campaign.recipients.filter(
    (row): row is Record<string, unknown> => isRecord(row) && followUpDueAtIsMissing(row.followUpDueAt)
  );
  if (!missing.length) return null;
  return {
    campaignId: typeof campaign.campaignId === "string" && campaign.campaignId ? campaign.campaignId : null,
    recipientIds: missing.flatMap((row) => typeof row.recipientId === "string" && row.recipientId ? [row.recipientId] : [])
  };
}

/** What the repair needs from the database: the campaign and its recipients' own follow-up dates. */
export type CampaignFollowUpLookup = {
  campaignId: string;
  defaultFollowUpDays: number | null;
  /** Recipient id → its stored `followUpDueAt` (null when unset). Only recipients of this campaign. */
  recipients: ReadonlyMap<string, Date | string | null>;
};

export type CampaignFollowUpChange = {
  index: number;
  recipientId: string;
  followUpDueAt: string;
  source: "recipient" | "campaign_default";
};

export type CampaignFollowUpProblem = {
  code: "campaign_id_missing" | "campaign_not_found" | "recipient_id_missing" | "recipient_not_in_campaign";
  index?: number;
  recipientId?: string;
};

export type CampaignFollowUpRepair = {
  /** The repaired copy, or the original payload (same reference) when nothing changed. */
  payload: unknown;
  changes: CampaignFollowUpChange[];
  /** Non-empty means nothing was repaired: all-or-nothing. */
  problems: CampaignFollowUpProblem[];
};

/**
 * Fill missing `campaign.recipients[].followUpDueAt` from the lookup.
 * Pure and idempotent: never overwrites a present value, never touches
 * drafts, messages or a `followUp` block, and returns the same payload when
 * nothing is missing. If any missing date cannot be resolved, nothing is
 * changed and `problems` says why.
 */
export function repairCampaignFollowUpDueAt(
  payload: unknown,
  lookup: CampaignFollowUpLookup | null,
  now: Date
): CampaignFollowUpRepair {
  const needed = campaignFollowUpRepairNeeded(payload);
  if (!needed || !isRecord(payload) || !isRecord(payload.campaign)) {
    return { payload, changes: [], problems: [] };
  }
  const campaign = payload.campaign;
  const recipients = campaign.recipients as unknown[];
  if (!needed.campaignId) return { payload, changes: [], problems: [{ code: "campaign_id_missing" }] };
  if (!lookup || lookup.campaignId !== needed.campaignId) {
    return { payload, changes: [], problems: [{ code: "campaign_not_found" }] };
  }

  const changes: CampaignFollowUpChange[] = [];
  const problems: CampaignFollowUpProblem[] = [];
  const repaired = recipients.map((row, index) => {
    if (!isRecord(row) || !followUpDueAtIsMissing(row.followUpDueAt)) return row;
    const recipientId = typeof row.recipientId === "string" && row.recipientId ? row.recipientId : null;
    if (!recipientId) {
      problems.push({ code: "recipient_id_missing", index });
      return row;
    }
    if (!lookup.recipients.has(recipientId)) {
      problems.push({ code: "recipient_not_in_campaign", index, recipientId });
      return row;
    }
    const due = defaultCampaignFollowUpDueAt({
      recipientFollowUpDueAt: lookup.recipients.get(recipientId) ?? null,
      defaultFollowUpDays: lookup.defaultFollowUpDays,
      now
    });
    const followUpDueAt = due.followUpDueAt.toISOString();
    changes.push({ index, recipientId, followUpDueAt, source: due.source });
    return { ...row, followUpDueAt };
  });
  if (problems.length) return { payload, changes: [], problems };
  return {
    payload: { ...payload, campaign: { ...campaign, recipients: repaired } },
    changes,
    problems: []
  };
}

type IssueLike = { readonly path: readonly PropertyKey[]; readonly code: string; readonly message?: string };

const REFINE_PROBLEMS: Record<string, string> = {
  "An approval is either a campaign pitch or a follow-up, not both": "it is saved as both a pitch and a follow-up",
  "Each follow-up draft needs exactly one recipient": "each follow-up email needs exactly one recipient",
  "A scheduled follow-up must be a single draft": "a scheduled follow-up must be a single email"
};

/** One plain sentence fragment naming the first problem in the saved pitch. */
export function outboundPayloadProblem(issues: readonly IssueLike[]): string {
  const issue = issues[0];
  if (!issue) return "some saved details are not in the expected format";
  const path = issue.path.map((part) => typeof part === "number" ? "*" : String(part)).join(".");
  if (path === "campaign.recipients.*.followUpDueAt") {
    return issue.code === "invalid_type"
      ? "the follow-up date for a recipient is missing"
      : "the follow-up date for a recipient is not a valid date";
  }
  if (path === "campaign.recipients.*.recipientId" || path === "campaign.recipients.*") return "a campaign recipient is missing";
  if (path === "campaign.recipients") return "it has no campaign recipients";
  if (path === "campaign.campaignId") return "the link to its campaign is missing";
  if (path === "campaign.deliveryMode") return "its delivery choice is not recognized";
  if (path.startsWith("campaign")) {
    return issue.code === "unrecognized_keys"
      ? "its campaign details include fields StoryBoard does not recognize"
      : "its campaign details cannot be read";
  }
  if (path.startsWith("followUp")) return "its follow-up details are incomplete";
  if (path === "drafts") return "it has no email";
  if (path === "drafts.*.message.to") return "an email address is missing";
  if (path === "drafts.*.message.subject") return "an email subject is missing";
  if (path === "drafts.*.message.body") return "an email body is missing";
  if (path.startsWith("drafts")) return "one of its emails is incomplete";
  const refined = path === "" && issue.message ? REFINE_PROBLEMS[issue.message] : undefined;
  if (refined) return refined;
  if (path === "" && issue.code === "invalid_type") return "nothing readable was saved";
  return "some saved details are not in the expected format";
}

/** The readable 400 message for a pitch whose saved payload fails the schema. */
export function outboundPayloadInvalidMessage(issues: readonly IssueLike[]): string {
  return `${OUTBOUND_PAYLOAD_INVALID_PREFIX}: ${outboundPayloadProblem(issues)}. Nothing was sent.`;
}

/** The readable 400 message when a missing follow-up date cannot be filled at creation. */
/** The readable 400 when a present follow-up date is not a valid date. */
export function campaignFollowUpMalformedMessage(): string {
  return OUTBOUND_PAYLOAD_INVALID_PREFIX + ": the follow-up date for a recipient is not a valid date. Nothing was sent.";
}

/**
 * True when a campaign pitch payload has a present but malformed follow-up date.
 * Used by the creation guard, which refuses these instead of storing them.
 */
export function campaignFollowUpHasMalformedDate(payload: unknown): boolean {
  if (!isRecord(payload) || !isRecord(payload.campaign) || !Array.isArray(payload.campaign.recipients)) return false;
  return payload.campaign.recipients.some((row) => isRecord(row) && followUpDueAtIsMalformed(row.followUpDueAt));
}

export function campaignFollowUpUnresolvedMessage(problems: readonly CampaignFollowUpProblem[]): string {
  const code = problems[0]?.code;
  const detail = code === "recipient_not_in_campaign" || code === "recipient_id_missing"
    ? "StoryBoard could not find that recipient in its campaign to set one"
    : "StoryBoard could not find its campaign to set one";
  return `${OUTBOUND_PAYLOAD_INVALID_PREFIX}: the follow-up date for a recipient is missing, and ${detail}. Nothing was sent.`;
}

/** The next step shown beside a refused saved pitch. */
export const SAVED_PITCH_REPAIR_STEP = "Ask for the saved pitch to be repaired, then try again.";

/**
 * The specific reason, without the trailing "Nothing was sent.", when an API
 * error is a 400 refusing a saved pitch's details. Null for anything else.
 */
export function savedPitchRefusalReason(cause: unknown): string | null {
  if (!isRecord(cause) && !(cause instanceof Error)) return null;
  const { status, message } = cause as { status?: unknown; message?: unknown };
  if (status !== 400 || typeof message !== "string" || !message.startsWith(OUTBOUND_PAYLOAD_INVALID_PREFIX)) return null;
  return message.replace(/\s*Nothing was sent\.\s*$/, "").trim();
}

/** The full operator line for a refused saved pitch, or null. */
export function savedPitchRefusalText(cause: unknown): string | null {
  const reason = savedPitchRefusalReason(cause);
  return reason ? `${reason} Nothing was sent. ${SAVED_PITCH_REPAIR_STEP}` : null;
}

/** Issue paths and codes only, safe to log: no addresses, bodies or messages. */
export function outboundPayloadIssueSummary(issues: readonly IssueLike[]): { path: string; code: string }[] {
  return issues.slice(0, 10).map((issue) => ({
    path: issue.path.map((part) => String(part)).join("."),
    code: issue.code
  }));
}

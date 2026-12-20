import { z } from "zod";
import { requiresHumanEscalation } from "./booking-agent-policy";
import { instantToDateTimeLocal, isValidIanaTimeZone } from "./zoned-date-time";

/**
 * Controlled Automation: one band-scoped dial per channel.
 *
 * - DRAFT_ONLY: Duder drafts. Nothing is queued or sent.
 * - APPROVE_FIRST (default): Duder drafts and queues each item in Approvals.
 * - AUTO_WITHIN_RULES: routine items inside the band's rules and daily cap run
 *   on their own. Holds always win: opt-outs, money, contracts, disputes,
 *   unclear intent, the daily cap, quiet hours, and Pause all.
 */
export const automationLevels = ["DRAFT_ONLY", "APPROVE_FIRST", "AUTO_WITHIN_RULES"] as const;
export type AutomationLevel = (typeof automationLevels)[number];
export const DEFAULT_AUTOMATION_LEVEL: AutomationLevel = "APPROVE_FIRST";

export const automationChannels = ["booking_email_replies", "social_posts", "social_replies"] as const;
export type AutomationChannel = (typeof automationChannels)[number];

export const AUTOMATION_DAILY_CAP_MIN = 1;
export const AUTOMATION_DAILY_CAP_MAX = 100;

export const automationLevelCopy: Record<AutomationLevel, { label: string; summary: string }> = {
  DRAFT_ONLY: {
    label: "Draft only",
    summary: "Duder drafts everything. Nothing is queued or sent."
  },
  APPROVE_FIRST: {
    label: "Approve first",
    summary: "Duder drafts and queues each item in Approvals. One tap from you sends it."
  },
  AUTO_WITHIN_RULES: {
    label: "Auto within rules",
    summary: "Routine items go out on their own inside your rules and daily cap. Anything unusual still waits for you."
  }
};

export const automationChannelCopy: Record<AutomationChannel, { label: string; routine: string }> = {
  booking_email_replies: {
    label: "Booking email replies",
    routine: "Open date answers and simple confirmations."
  },
  social_posts: {
    label: "Social posts",
    routine: "Ready posts you already drafted for the week."
  },
  social_replies: {
    label: "Social replies & comments",
    routine: "Thank yous and simple questions with answers on file."
  }
};

export const AUTOMATION_GUARDRAIL_COPY =
  "Financial offers, contracts, disputes, and opt-outs always hold for a human.";

/** Audit actions written when automation runs or changes. */
export const AUTOMATION_AUDIT_ACTIONS = {
  settingsChanged: "automation.settings.changed",
  paused: "automation.paused",
  resumed: "automation.resumed",
  bookingReplyAutoSent: "automation.booking_reply.auto_sent",
  socialPostAutoPublished: "automation.social_post.auto_published",
  socialReplyAutoSent: "automation.social_reply.auto_sent",
  held: "automation.held"
} as const;

export const AUTOMATION_AUTO_ACTIONS: Record<AutomationChannel, string> = {
  booking_email_replies: AUTOMATION_AUDIT_ACTIONS.bookingReplyAutoSent,
  social_posts: AUTOMATION_AUDIT_ACTIONS.socialPostAutoPublished,
  social_replies: AUTOMATION_AUDIT_ACTIONS.socialReplyAutoSent
};

export const AUTOMATION_AUDIT_AGGREGATE = "band_automation";
/** Approver label recorded on approvals a standing band rule approved. */
export const AUTOMATION_APPROVER_LABEL = "Auto within rules";

const level = z.enum(automationLevels);
const cap = z.int().min(AUTOMATION_DAILY_CAP_MIN).max(AUTOMATION_DAILY_CAP_MAX);
const hour = z.int().min(0).max(23);
const timeZone = z.string().trim().min(1).max(100).refine(isValidIanaTimeZone, "Use a valid IANA time zone.");

export const bandAutomationSettingsSchema = z.object({
  pausedAll: z.boolean(),
  minConfidenceScore: z.int().min(60).max(95),
  bookingEmailRepliesLevel: level,
  bookingEmailDailyCap: cap,
  socialPostsLevel: level,
  socialPostsDailyCap: cap,
  socialRepliesLevel: level,
  socialRepliesDailyCap: cap,
  quietHoursStart: hour,
  quietHoursEnd: hour,
  timeZone
}).strip();
export type BandAutomationSettings = z.infer<typeof bandAutomationSettingsSchema>;

export const bandAutomationSettingsPatchSchema = z.strictObject({
  pausedAll: z.boolean(),
  minConfidenceScore: z.int().min(60).max(95),
  bookingEmailRepliesLevel: level,
  bookingEmailDailyCap: cap,
  socialPostsLevel: level,
  socialPostsDailyCap: cap,
  socialRepliesLevel: level,
  socialRepliesDailyCap: cap,
  quietHoursStart: hour,
  quietHoursEnd: hour,
  timeZone
}).partial();
export type BandAutomationSettingsPatch = z.infer<typeof bandAutomationSettingsPatchSchema>;

export const defaultBandAutomationSettings: BandAutomationSettings = {
  pausedAll: false,
  minConfidenceScore: 85,
  bookingEmailRepliesLevel: DEFAULT_AUTOMATION_LEVEL,
  bookingEmailDailyCap: 10,
  socialPostsLevel: DEFAULT_AUTOMATION_LEVEL,
  socialPostsDailyCap: 5,
  socialRepliesLevel: DEFAULT_AUTOMATION_LEVEL,
  socialRepliesDailyCap: 15,
  quietHoursStart: 22,
  quietHoursEnd: 8,
  timeZone: "America/Chicago"
};

export function automationChannelLevel(settings: BandAutomationSettings, channel: AutomationChannel): AutomationLevel {
  if (channel === "booking_email_replies") return settings.bookingEmailRepliesLevel;
  if (channel === "social_posts") return settings.socialPostsLevel;
  return settings.socialRepliesLevel;
}

export function automationChannelCap(settings: BandAutomationSettings, channel: AutomationChannel): number {
  if (channel === "booking_email_replies") return settings.bookingEmailDailyCap;
  if (channel === "social_posts") return settings.socialPostsDailyCap;
  return settings.socialRepliesDailyCap;
}

/** Local hour of `now` in the band's zone, or null when it cannot be read. */
export function automationLocalHour(now: Date, zone: string): number | null {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return null;
  const local = instantToDateTimeLocal(now, zone);
  if (!local.ok) return null;
  const value = Number(local.value.slice(11, 13));
  return Number.isInteger(value) ? value : null;
}

/** Local calendar day (YYYY-MM-DD) of `now` in the band's zone. */
export function automationLocalDay(now: Date, zone: string): string | null {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return null;
  const local = instantToDateTimeLocal(now, zone);
  return local.ok ? local.value.slice(0, 10) : null;
}

/**
 * True inside the quiet window. The window may wrap midnight (22 to 8).
 * Equal start and end means no quiet window. An unreadable clock counts as quiet.
 */
export function isInAutomationQuietHours(settings: Pick<BandAutomationSettings, "quietHoursStart" | "quietHoursEnd" | "timeZone">, now: Date): boolean {
  const { quietHoursStart: start, quietHoursEnd: end } = settings;
  if (start === end) return false;
  const h = automationLocalHour(now, settings.timeZone);
  if (h === null) return true;
  return start < end ? h >= start && h < end : h >= start || h < end;
}

export type AutomationDecisionFlags = {
  isOptedOut?: boolean;
  isEscalated?: boolean;
  isFinancialOrContractual?: boolean;
  isDisputeOrNegativeSentiment?: boolean;
  isUnclearIntent?: boolean;
  isSpam?: boolean;
  /** Quiet hours are enforced unless a caller explicitly turns them off. */
  enforceQuietHours?: boolean;
};

export type AutomationDecisionKind = "draft_only" | "require_approval" | "auto_execute";
export type AutomationDecisionReason =
  | "draft_only"
  | "approve_first"
  | "automation_paused"
  | "opted_out"
  | "escalation_hold"
  | "daily_cap_reached"
  | "quiet_hours"
  | "low_confidence"
  | "invalid_settings"
  | "within_rules";

export type AutomationDecision = { decision: AutomationDecisionKind; reason: AutomationDecisionReason };

export type AutomationDecisionInput = {
  settings: BandAutomationSettings;
  channel: AutomationChannel;
  todayAutoCount: number;
  now: Date;
  confidenceScore: number;
  riskLevel: "low" | "medium" | "high";
  flags?: AutomationDecisionFlags;
};

/**
 * Pure Controlled Automation evaluator. Anything it cannot read safely holds for
 * a person. `auto_execute` is returned only for AUTO_WITHIN_RULES with no hold.
 */
export function evaluateAutomationDecision(input: AutomationDecisionInput): AutomationDecision {
  const parsed = bandAutomationSettingsSchema.safeParse(input?.settings);
  if (!parsed.success || !automationChannels.includes(input.channel)) {
    return { decision: "require_approval", reason: "invalid_settings" };
  }
  const settings = parsed.data;
  const level = automationChannelLevel(settings, input.channel);
  if (level === "DRAFT_ONLY") return { decision: "draft_only", reason: "draft_only" };
  if (settings.pausedAll) return { decision: "require_approval", reason: "automation_paused" };
  if (level === "APPROVE_FIRST") return { decision: "require_approval", reason: "approve_first" };

  if (!Number.isFinite(input.confidenceScore) || input.confidenceScore < settings.minConfidenceScore ||
    input.confidenceScore > 100 || !["low", "medium"].includes(input.riskLevel)) {
    return { decision: "require_approval", reason: "low_confidence" };
  }
  const flags = input.flags ?? {};
  if (flags.isOptedOut) return { decision: "require_approval", reason: "opted_out" };
  if (flags.isEscalated || flags.isFinancialOrContractual || flags.isDisputeOrNegativeSentiment ||
    flags.isUnclearIntent || flags.isSpam) {
    return { decision: "require_approval", reason: "escalation_hold" };
  }
  const count = input.todayAutoCount;
  if (!Number.isSafeInteger(count) || count < 0 || count >= automationChannelCap(settings, input.channel)) {
    return { decision: "require_approval", reason: "daily_cap_reached" };
  }
  if (flags.enforceQuietHours !== false && isInAutomationQuietHours(settings, input.now)) {
    return { decision: "require_approval", reason: "quiet_hours" };
  }
  return { decision: "auto_execute", reason: "within_rules" };
}

export const automationReasonCopy: Record<AutomationDecisionReason, string> = {
  draft_only: "Draft only. Nothing was queued.",
  approve_first: "Waiting in Approvals.",
  automation_paused: "Automation is paused. Waiting for a person.",
  opted_out: "This contact opted out. Held for a person.",
  escalation_hold: "Money, contract, dispute, or unclear ask. Held for a person.",
  daily_cap_reached: "Today's auto cap is used up. Held for a person.",
  quiet_hours: "Quiet hours. Held for a person.",
  low_confidence: "Confidence or risk needs your review.",
  invalid_settings: "Settings could not be read. Held for a person.",
  within_rules: "Ran automatically inside your rules."
};

export type AutomationTodayCounts = Record<AutomationChannel, number>;

export type AutomationRecentAction = {
  id: string;
  action: string;
  channel: AutomationChannel | null;
  createdAt: string;
  actorLabel: string | null;
  confidenceScore?: number;
  riskReasons?: string[];
  summary: string;
};

export type BandAutomationView = {
  artistId: string;
  settings: BandAutomationSettings;
  isDefault: boolean;
  canEdit: boolean;
  today: AutomationTodayCounts;
  inQuietHours: boolean;
  recent: AutomationRecentAction[];
  guardrail: string;
};

/** Changed keys only, for an audit diff. */
export function diffAutomationSettings(before: BandAutomationSettings, after: BandAutomationSettings) {
  const changes: Record<string, { before: unknown; after: unknown }> = {};
  for (const key of Object.keys(after) as (keyof BandAutomationSettings)[]) {
    if (before[key] !== after[key]) changes[key] = { before: before[key], after: after[key] };
  }
  return changes;
}

/** Social reply messages that only a person should answer. */
export function socialReplyAutomationFlags(input: {
  triage: string;
  body: string;
  willReply: boolean;
  needsJeff: boolean;
}): AutomationDecisionFlags {
  const text = input.body.normalize("NFKC").toLowerCase();
  const optOut = /\b(?:stop|unsubscribe|opt[- ]?out|leave me alone|don'?t (?:message|contact|dm) me|remove me)\b/.test(text);
  const negative = /\b(?:refund|scam|lawyer|sue|complain\w*|terrible|awful|worst|disappoint\w*|angry|rude|hate|ripped off|never again)\b/.test(text);
  return {
    isOptedOut: optOut,
    isSpam: input.triage === "spam",
    isDisputeOrNegativeSentiment: input.triage === "troll" || negative,
    isFinancialOrContractual: input.triage === "booking" || requiresHumanEscalation(input.body),
    isUnclearIntent: input.triage === "unknown" || !input.willReply,
    isEscalated: input.needsJeff
  };
}

export type AutomationCandidate = {
  text: string;
  metadata?: { inboundText?: string; hasVenue?: boolean; hasDate?: boolean };
};

export function scoreAutomationCandidate({ channel, text, metadata }: AutomationCandidate & { channel: AutomationChannel }) {
  const draft = text.normalize("NFKC").trim();
  const context = [draft, metadata?.inboundText].join("\n").normalize("NFKC").replaceAll("’", "'");
  const riskReasons: string[] = [];
  if (requiresHumanEscalation(context) || /[$€£¥]|\b(?:money|financial|payments?|pay|paid|fees?|rates?|contracts?|riders?|guarantees?|deposits?|legal|liability|agreements?|invoices?|usd|dollars?|compensation|budget|settlement|payout|cash)\b/i.test(context))
    riskReasons.push("financial_or_contractual");
  if (/\b(?:disputes?|angry|furious|upset|refunds?|scam|lawyer|sue|complain\w*|terrible|awful|worst|disappoint\w*|rude|hate|sucks?|unhappy|unacceptable|horrible|ripped off|never again)\b/i.test(context))
    riskReasons.push("dispute_or_negative_sentiment");
  if (/\b(?:spam|phishing|buy followers|verify your account|click (?:here|this link)|password|wire transfer|claim your prize)\b/i.test(context))
    riskReasons.push("spam_or_phishing");
  if (/\b(?:stop|unsubscribe|opt[- ]?out|leave me alone|(?:don't|do not) (?:message|contact|email|dm) me|remove me)\b/i.test(context))
    riskReasons.push("opt_out");
  if (draft.length < 10 || !/\p{L}/u.test(draft) || /\b(?:maybe|not sure|tbd|unsure|possibly)\b|\{\{|\?{2}/i.test(draft))
    riskReasons.push("short_or_ambiguous");
  const high = riskReasons.length > 0;
  if (!high && draft.length < 20) riskReasons.push("limited_context");
  if (channel === "booking_email_replies") {
    if (!metadata?.hasVenue) riskReasons.push("missing_venue");
    if (!metadata?.hasDate) riskReasons.push("missing_date");
  }
  const confidenceScore = Math.max(0, 100 - (high ? 50 : 0) - 15 * riskReasons.length);
  const riskLevel = high ? "high" : riskReasons.length ? "medium" : "low";
  return { confidenceScore, riskLevel, riskReasons, suggestedEscalation: high || confidenceScore < 80 } as const;
}

/** One-based ordinal of the next follow-up. */
export function evaluateFollowUpCadence(input: {
  daysSinceLastTouch: number; followUpNumber: number; maxFollowUps: number; followUpDays: number | readonly number[];
  hasReply: boolean; isOptedOut: boolean; hasBounce: boolean; inQuietHours: boolean;
}) {
  const { daysSinceLastTouch, followUpNumber, maxFollowUps, followUpDays } = input;
  if (input.isOptedOut) return "opted_out";
  if (input.hasBounce) return "bounced";
  if (input.hasReply) return "replied";
  if (![followUpNumber, maxFollowUps].every(Number.isSafeInteger) || followUpNumber < 1 ||
    maxFollowUps < 0 || !Number.isFinite(daysSinceLastTouch) || daysSinceLastTouch < 0) return "invalid";
  if (followUpNumber > maxFollowUps) return "limit_reached";
  const spacing = typeof followUpDays === "number" ? followUpDays : followUpDays[followUpNumber - 1];
  if (typeof spacing !== "number" || !Number.isSafeInteger(spacing) || spacing < 1) return "invalid";
  if (daysSinceLastTouch < spacing) return "too_soon";
  return input.inQuietHours ? "quiet_hours" : "due";
}

/** Only the current window is eligible. Never replay missed reminders. */
export function evaluateShowDayReadinessReminders(input: {
  hoursUntilShow: number; advancePacketReady: boolean; setlistConfirmed: boolean;
  loadInConfirmed: boolean; sentMilestones: readonly number[];
}) {
  const hours = input.hoursUntilShow;
  if (!Number.isFinite(hours) || hours <= 0 || hours > 168) return [];
  const milestone = hours <= 4 ? 4 : hours <= 24 ? 24 : 168;
  if (input.sentMilestones.includes(milestone)) return [];
  const checklist: string[] = [];
  if (!input.advancePacketReady) checklist.push("advance_packet");
  if (!input.setlistConfirmed) checklist.push("setlist");
  if (!input.loadInConfirmed) checklist.push("load_in");
  return checklist.length ? [{ milestone, checklist }] : [];
}

/**
 * Local social inbox triage and reply drafts.
 * This module does not call a platform, schedule a reply, or send one.
 * Standing auto-rules stay off.
 */
import { z } from "zod";
import { replyRiskText } from "./automation-policy";
import { SOCIAL_PLATFORMS, containsBannedPhrase, stripBannedPhrases, voiceProfileFor, type SocialPlatform, type SocialVoiceKey } from "./social";

export const SOCIAL_INBOX_VERSION = "social_inbox_v1" as const;
export const SOCIAL_INBOX_APPROVAL_VERSION = "social_inbox_approval_v1" as const;
/** Local authorization for one reply draft. Not an executable send. */
export const SOCIAL_INBOX_APPROVAL_ACTION = "social_reply_draft" as const;
export const SOCIAL_INBOX_AUTO_RULES_ENABLED = false as const;
export const SOCIAL_INBOX_LIST_CAP = 40;
export const SOCIAL_INBOX_FETCH_CAP = 200;
export const SOCIAL_INBOX_APPROVAL_CAP = 20;

export const SOCIAL_INBOX_TRIAGE = ["thanks", "question", "booking", "troll", "spam", "unknown"] as const;
export type SocialInboxTriage = (typeof SOCIAL_INBOX_TRIAGE)[number];
export const SOCIAL_INBOX_CATEGORIES = ["thanks", "question", "booking", "troll", "spam", "unknown"] as const;
export type SocialInboxCategory = (typeof SOCIAL_INBOX_CATEGORIES)[number];
export const SOCIAL_INBOX_KINDS = ["comment", "dm"] as const;
export type SocialInboxKind = (typeof SOCIAL_INBOX_KINDS)[number];
export const SOCIAL_INBOX_REPLY_STATUSES = ["drafted", "pending_approval", "approved", "sent", "failed", "skipped"] as const;
export type SocialInboxReplyStatus = (typeof SOCIAL_INBOX_REPLY_STATUSES)[number];

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const SECRET_KEY = /token|secret|password|authorization|bearer|credential|cookie|storage|refresh|api[-_]?key|private|session/i;
const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const NAME_STOP = new Set([
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "jeff", "storyboard", "bandduder", "duder", "facebook", "instagram", "youtube", "tiktok", "tonight", "today", "tomorrow"
]);

const SPAM = /\b(followers|crypto|bitcoin|\bnft\b|onlyfans|forex|click here|act now|make money|check my bio|promo package|buy likes|free likes)\b/i;
const TROLL = /\b(you suck|worst band|this is trash|garbage band|you're trash|you are trash|cringe|sellout|sell out|overrated|nobody cares|go away|shut up|so mid|that's mid)\b/i;
const BOOKING = /\b(book(?:ing|ed)?|promoter|talent buyer|private event|weddings?|festivals?|guarantee|door deal|your fee|your rate|available to play|open to play|play our|our venue|want you to play|have you play|hold (?:a |the )?date|wants a hold)\b/i;
const PLAY_ASK = /\b(?:can|could|will) you play\b/i;
const PLAY_BOOKING_CUE = /\b(?:our|venue|bar|club|festival|wedding|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|\d{4}-\d{2}-\d{2})\b/i;
const QUESTION_WORD = /\b(?:what(?! a\b)|when|where|who|how|which|do you|does the|could you|can i)\b/i;
const GREETING = /^(?:(?:hey|hi|hello|yo)[,!.]?\s+)?(?:how are you(?: doing)?|how'?s it going|what'?s up)(?:\s+(?:today|tonight))?[?!.,\s]*$/i;
const HOW_COMPLIMENT = /\bhow (?:cool|great|amazing|awesome|good)\b/i;
const THANKS = /\b(thank you|thanks|thank|loved|love this|love the|great show|great set|amazing set|killed it|watched|watching|unreal)\b/i;
const OPT_OUT = /\b(?:unsubscribe|opt[- ]?out|leave (?:me|us) alone|never contact (?:me|us)(?:\s+(?:me|us|please|again|anymore|any more|to my comments?|to my messages?|to me|on my posts?|on my page|on my comments?))*(?=\s*(?:[.!?,;:]|$))|no more (?:replies|comments|messages|texts|dms?)(?:\s+(?:me|us|please|again|anymore|any more|to my comments?|to my messages?|to me|on my posts?|on my page|on my comments?))*(?=\s*(?:[.!?,;:]|$))|please stop(?:\s+(?:replying|messaging|contacting|emailing|commenting|dming|responding)(?:\s+(?:me|us|please|again|anymore|any more|to my comments?|to my messages?|to me|on my posts?|on my page|on my comments?))*(?=\s*(?:[.!?,;:]|$))|\s+texting\s+(?:me|us)(?:\s+(?:please|again|anymore|any more))*(?=\s*(?:[.!?,;:]|$))|\s+writing\s+(?:me|us)(?:\s+(?:please|again|anymore|any more))*(?=\s*(?:[.!?,;:]|$))|\s+sending\s+(?:me|us)(?:\s+(?:any more|anymore))?\s+(?:messages?|replies|comments?|texts?|dms?)(?:\s+(?:please|again|anymore|any more))*(?=\s*(?:[.!?,;:]|$))|[.!]?\s*$)|(?<!don['’]?t )(?<!do not )stop (?:replying|messaging|contacting|emailing|commenting|dming|responding)(?:\s+(?:me|us|please|again|anymore|any more|to my comments?|to my messages?|to me|on my posts?|on my page|on my comments?))*(?=\s*(?:[.!?,;:]|$))|(?<!don['’]?t )(?<!do not )stop texting\s+(?:me|us)(?:\s+(?:please|again|anymore|any more))*(?=\s*(?:[.!?,;:]|$))|(?<!don['’]?t )(?<!do not )stop writing\s+(?:me|us)(?:\s+(?:please|again|anymore|any more))*(?=\s*(?:[.!?,;:]|$))|(?<!don['’]?t )(?<!do not )stop sending\s+(?:me|us)(?:\s+(?:any more|anymore))?\s+(?:messages?|replies|comments?|texts?|dms?)(?:\s+(?:please|again|anymore|any more))*(?=\s*(?:[.!?,;:]|$))|remove me(?:\s+from (?:your |the )?(?:e-?mails?|mailing list|list|comments?|replies|contact(?:s| list)?))?(?!\s+from\b)|(?:don['’]?t|do not) (?:message|contact|email|dm|reply|comment|respond)(?:\s+(?:me|us|please|again|anymore|any more|to my comments?|to my messages?|to me|on my posts?|on my page|on my comments?))*(?=\s*(?:[.!?,;:]|$))|(?:don['’]?t|do not) text\s+(?:me|us)(?:\s+(?:please|again|anymore|any more))*(?=\s*(?:[.!?,;:]|$))|(?:don['’]?t|do not) write\s+(?:me|us)(?:\s+(?:please|again|anymore|any more))*(?=\s*(?:[.!?,;:]|$))|(?:don['’]?t|do not) send\s+(?:me|us)(?:\s+(?:any more|anymore))?\s+(?:messages?|replies|comments?|texts?|dms?)(?:\s+(?:please|again|anymore|any more))*(?=\s*(?:[.!?,;:]|$)))(?!\w)/i;
const COMPLAINT = /\b(?:refund|money back|complain\w*|rude|couldn't hear|could not hear|can't hear|cannot hear)\b/i;
const NEGATIVE = /\b(?:refund|scam|lawyer|sue|complain\w*|terrible|awful|worst|disappoint\w*|angry|rude|hate|ripped off|never again)\b/i;

/** A fan asked this band to stop replying. Skipping one comment is a separate decision. */
export function socialInboxOptedOut(body: string): boolean {
  return OPT_OUT.test(replyRiskText(body ?? ""));
}

/** A complaint or refund ask needs the owner, not bulk approval. */
export function socialInboxComplaint(body: string): boolean {
  return COMPLAINT.test(body ?? "");
}

/** Negative or disputed comments need a holding draft and owner review. */
export function socialInboxNegative(body: string): boolean {
  return NEGATIVE.test(body ?? "");
}

const ATTENDANCE_CLAIM = /\b(?:glad you came|glad you were in the room|thanks for coming(?: out)?|thank you for coming(?: out)?|came out|coming out|in the room|everyone who came|see you (?:at the show|there|tonight)|(?:you|they) attended)\b/i;
const WATCHING_CLAIM = /\b(?:thanks for watching|thank you for watching|glad you watched)\b/i;

/** An owner reply must not claim attendance or watching unless the recorded comment says so. */
export function socialInboxReplyClaimsUnstatedAttendance(reply: string, comment: string): boolean {
  const text = reply ?? "";
  const source = comment ?? "";
  if (!ATTENDED.test(source) && ATTENDANCE_CLAIM.test(text)) return true;
  if (!WATCHED.test(source) && WATCHING_CLAIM.test(text)) return true;
  return false;
}

type TopicRule = {
  label: string;
  ask: RegExp;
  specific: "time" | "money" | "date" | "place" | "none";
};

const TOPICS: TopicRule[] = [
  { label: "doors", ask: /\b(doors?|start time|set time|showtime|downbeat|what time (?:are|is) (?:the )?(?:next )?(?:doors?|show|set)|what time are you on|what time do you (?:go on|play|start))\b/i, specific: "time" },
  { label: "price", ask: /\b(price|tickets?|cover charge|how much (?:are|is|for) (?:the )?(?:tickets?|entry|cover)|(?:ticket|door) fee)\b|\$\d/i, specific: "money" },
  { label: "place", ask: /\b(?:address|location|(?:what|which) room(?=\?|$|\s+(?:is|are)\b)|coming to (?:the |your )?(?:show|gig|concert|town)|play in|where(?:'s| is| are) (?:the |your )?(?:next )?(?:show|gig|concert|venue|room|it)|where are you playing|where do you play)\b/i, specific: "place" },
  { label: "lineup", ask: /\b(?:line-?up|opener|support act|who else (?:is|are) (?:playing|opening|on))\b/i, specific: "place" },
  { label: "date", ask: /\b(?:what date|which date|when is (?:the |your )?(?:next )?(?:show|gig|concert|it)|when are you (?:playing|on)|when do (?:you guys|y['’]all|you) play(?: next)?(?: (?:on )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tonight|tomorrow))?(?=\?|$|[!.]| in\b| at\b)|availability|open dates?|what day|are you free to play|you free to play|are you free (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?!\s+to (?:talk|chat|meet)\b))\b/i, specific: "date" },
  { label: "show status", ask: /\b(?:(?:show|gig|concert)s?\b.{0,40}\b(?:cancelled|canceled|postponed|rescheduled|still on|still happening|going ahead)|(?:cancelled|canceled|postponed|rescheduled|still on|still happening|going ahead)\b.{0,40}\b(?:show|gig|concert)s?|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tonight|tomorrow).{0,24}\bstill on|still on\b.{0,24}(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tonight|tomorrow))\b/i, specific: "date" },
  { label: "release", ask: /(?:\bvinyl\?|\b(?:any vinyl|sell vinyl|have vinyl|got vinyl|on vinyl|is there vinyl|any chance of vinyl|vinyl (?:release|available|for sale|coming)|cassette|cd release|new release|any chance of a .{0,40}release|when is the album)\b)/i, specific: "none" },
  { label: "merch", ask: /(?:\b(?:merch|hoodies?|t-?shirts?)\?|\b(?:sell|buy|have|got|any|do you (?:have|sell)) (?:any )?(?:merch|shirts?|hoodies?|t-?shirts?)\b)/i, specific: "none" },
  { label: "parking", ask: /(?:\bparking\?|\b(?:is parking|any parking|is there (?:any )?parking|parking (?:available|options?|info|pass|free)|where(?:'s| is| are)? parking|where (?:do|can|should) (?:we|i) park)\b)/i, specific: "none" },
  { label: "access", ask: /(?:\b(?:accessible|accessibility)\?|\b(?:wheelchair|ada (?:accessible|access|compliant|seating)|is (?:it|this|that|the (?:venue|show|room|entrance)) accessible|(?:venue|show|room|entrance|doors?) .{0,24}(?:accessible|accessibility)|(?:accessible|accessibility) .{0,24}(?:venue|show|room|entrance))\b)/i, specific: "none" },
  { label: "age", ask: /(?:\b(?:all ages|age limit|under 18|how old (?:do|must|should)|(?:bring|bringing) (?:the |your )?(?:kids|children|minors?)|(?:kids|children|minors?) (?:allowed|welcome)|are (?:kids|children|minors?) allowed)\b|(?:is (?:it|this|the show)|are you) (?:18|21)\+|(?:18|21)\+\?|\b(?:18|21)\+ (?:only|show|night|event|or))/i, specific: "none" },
  { label: "setlist", ask: /\b(?:setlist|set list|(?:what|which) songs (?:are|will|do|did) you)\b/i, specific: "none" },
  { label: "set length", ask: /\b(?:set length|how many songs(?=\?|$|\s+(?:are|will|do|is|in)\b|\s+did you play\b)|how long (?:is|was|'s) (?:the |your )?(?:set|show|gig|concert))\b/i, specific: "none" },
  { label: "guest list", ask: /\b(?:guest list|(?:bring|bringing|get|got) (?:a |my )?(?:plus[- ]?ones?|\+1s?)|plus[- ]?ones? (?:on|for) (?:the )?(?:guest )?list)\b/i, specific: "none" },
  { label: "requests", ask: /\b(take requests|song requests?|request a song)\b/i, specific: "none" },
  { label: "photos", ask: /\b(take photos?|take pictures?|can i film|can we film|photography|photo policy|bring a camera|use (?:a |my |our )?camera)\b/i, specific: "none" },
  { label: "meet and greet", ask: /\b(meet and greet|meet[- ]and[- ]greet|will you sign|autographs?)\b/i, specific: "none" },
  { label: "weather", ask: /\b(?:rain or shine|outdoor show|outside show|what(?:'s| is) the weather|weather (?:look|like|forecast))\b/i, specific: "none" },
  { label: "payment", ask: /\b(cash only|credit cards?|debit cards?|cards? accepted)\b/i, specific: "none" }
];

export class SocialInboxInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SocialInboxInputError";
  }
}

export type SocialInboxDraftText = {
  body: string;
  needsJeff: boolean;
  unknownFacts: string[];
  status: "drafted" | "skipped";
  willReply: boolean;
};

export type SocialInboxDraftView = {
  ownerReviewOnly?: boolean;
  id: string;
  body: string;
  // A conflicting saved approval is a read-only warning, never a persisted draft state.
  status: SocialInboxReplyStatus | "needs_check";
  statusLabel: string;
  needsJeff: boolean;
  unknownFacts: string[];
  willReply: boolean;
  approvalRequestId: string | null;
  publishes: false;
  externalWrites: false;
  sends: false;
};

export type SocialInboxItemView = {
  id: string;
  artistId: string;
  platform: SocialPlatform;
  platformLabel: string;
  kind: SocialInboxKind;
  kindLabel: string;
  authorLabel: string;
  body: string;
  triage: SocialInboxTriage;
  triageLabel: string;
  priority: number;
  needsReply: boolean;
  manualReminder: boolean;
  receivedAt: string;
  redacted: boolean;
  draft: SocialInboxDraftView | null;
  publishes: false;
  externalWrites: false;
  sends: false;
};

export type SocialInboxList = {
  version: typeof SOCIAL_INBOX_VERSION;
  artistId: string;
  voiceKey: SocialVoiceKey;
  voiceLabel: string;
  voiceNote: string;
  category: SocialInboxCategory | null;
  autoRulesEnabled: false;
  publishes: false;
  externalWrites: false;
  sends: false;
  truncated: boolean;
  notice: string;
  emptyDetail: string | null;
  items: SocialInboxItemView[];
};

export type SocialInboxRecordResult = SocialInboxList & { recordedId: string; possibleEdit?: boolean };
export type SocialInboxDraftResult = SocialInboxList & { itemId: string; draftId: string };

export type SocialInboxApprovalResult = {
  version: typeof SOCIAL_INBOX_VERSION;
  artistId: string;
  createdCount: number;
  approvalCount: number;
  approvals: { id: string; draftId: string }[];
  autoRulesEnabled: false;
  publishes: false;
  externalWrites: false;
  sends: false;
  notice: string;
  list: SocialInboxList;
};

export type ParsedSocialInboxIngest = {
  platform: SocialPlatform;
  kind: SocialInboxKind;
  externalId?: string;
  authorLabel: string;
  body: string;
  receivedAt: Date;
};

const NOTICE = "Comments and DMs recorded for this band. Booking and venue messages come first. Comment replies need the owner. Approving a reply stays in BandDuder. Nothing is sent to Facebook, Instagram, YouTube, or TikTok. Standing auto-rules are off.";
const APPROVAL_NOTICE = "Selected replies are approved in BandDuder. Nothing was sent.";

const PLATFORM_LABEL: Record<SocialPlatform, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok"
};

const TRIAGE_LABEL: Record<SocialInboxTriage, string> = {
  thanks: "Thanks",
  question: "Question",
  booking: "Booking",
  troll: "Troll",
  spam: "Spam",
  unknown: "Unclear"
};

const STATUS_LABEL: Record<SocialInboxReplyStatus, string> = {
  drafted: "Draft",
  pending_approval: "Waiting",
  approved: "Approved",
  sent: "Sent",
  failed: "Failed",
  skipped: "No reply"
};

export function socialInboxTriageLabel(triage: SocialInboxTriage): string {
  return TRIAGE_LABEL[triage];
}

function socialVoiceLabel(voice: SocialVoiceKey): string {
  if (voice === "stalemate") return "Stalemate";
  if (voice === "rad_dad") return "Rad Dad";
  return "Neutral";
}

export function socialInboxVoiceNote(voice: SocialVoiceKey): string {
  if (voice === "stalemate") return "Dry and direct. No hype.";
  if (voice === "rad_dad") return "Crowd-first and energetic.";
  return "No saved voice. Replies stay plain.";
}

export function resolveSocialInboxVoice(profileVoice: string | null | undefined, bandName: string): SocialVoiceKey {
  if (profileVoice === "stalemate" || profileVoice === "rad_dad" || profileVoice === "unknown") return profileVoice;
  const name = (bandName ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (name.includes("rad dad")) return "rad_dad";
  if (name.includes("stalemate")) return "stalemate";
  return "unknown";
}

export function inboxTextRejected(value: string): boolean {
  return /bearer\s|access_token|refresh_token|client_secret|private_key|api_key|data\/social-media|(?:^|[\s"'`(])\/(?:Users|home|var|tmp)\/|[A-Za-z]:\\|file:\/\/|[a-f0-9]{32,}/i.test(value)
    || /https?:\/\/\S*(?:access_token|refresh_token|client_secret|api_key|token)=/i.test(value);
}

export function redactInboxText(value: string): { text: string; redacted: boolean } {
  const pattern = /bearer\s+[a-z0-9._~+/-]+|access_token\s*[:=]\s*\S+|refresh_token\s*[:=]\s*\S+|client_secret\s*[:=]\s*\S+|private_key\s*[:=]\s*\S+|api_key\s*[:=]\s*\S+|https?:\/\/\S*(?:access_token|refresh_token|client_secret|api_key|token)=\S+|data\/social-media\/\S+|\/(?:Users|home|var|tmp)\/\S+|[A-Za-z]:\\[^\s]+|file:\/\/\S+|[a-f0-9]{32,}/gi;
  let redacted = false;
  const text = value.replace(pattern, () => {
    redacted = true;
    return "[hidden]";
  }).replace(/[ \t]{2,}/g, " ").trim();
  return { text, redacted };
}

export function cleanConfirmedFacts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const facts: string[] = [];
  for (const row of raw) {
    if (typeof row !== "string") continue;
    const text = row.trim().slice(0, 240);
    if (!text || inboxTextRejected(text)) continue;
    facts.push(text);
    if (facts.length >= 40) break;
  }
  return facts;
}

function greetingOnly(text: string): boolean {
  return GREETING.test(text.trim());
}

function howComplimentOnly(text: string): boolean {
  if (!HOW_COMPLIMENT.test(text)) return false;
  return !QUESTION_WORD.test(text.replace(HOW_COMPLIMENT, " "));
}

const THANKS_GLUE = /^(?:(?:i|we|you(?: guys| all)?|y'all|guys|all|everyone|just|so much|again|were|was|is|are|for|to|the|this|that|your|my|our|a|an|show|set|song|night|music|note|gig|concert|album|ep|record|video|comment|message|live)\s*)+$/i;
const PRAISE_CLAUSE = /^(?:what a (?:(?:great|amazing|awesome|good) )?(?:show|set|night|song)|(?:(?:that|this|it|you(?: guys| all)?|y'all)(?:'s| is| was| were)?\s+)?(?:so |really |absolutely |just )?(?:unreal|amazing|incredible|great|awesome|perfect|good|killer|fantastic|wonderful|fire|sick|the best)(?:\s+(?:show|set|night|song|one))?|killed it|love (?:it|this|that)|loved (?:it|this|that)|so good|the best)$/i;
const ASK_MARK = /\b(?:is|are|was|were|can|could|will|would|do|does|did|any|got|have|has|please)\b/i;

function thanksOrPraiseClause(clause: string): boolean {
  const text = clause.replace(/^[,\s]+|[?!.\s]+$/g, "").trim();
  if (!text) return true;
  if (PRAISE_CLAUSE.test(text)) return true;
  // A watch line can name a video without becoming a fact ask.
  if (/\b(?:watched|watching)\b/i.test(text) && !ASK_MARK.test(text) && !QUESTION_WORD.test(text)) return true;
  if (!THANKS.test(text)) return false;
  const rest = text.replace(new RegExp(THANKS.source, "gi"), " ").replace(/\s+/g, " ").trim();
  return !rest || THANKS_GLUE.test(rest);
}

function thanksOnlyQuestionMark(text: string): boolean {
  const trimmed = text.trim();
  if (!THANKS.test(trimmed) || QUESTION_WORD.test(trimmed) || !/\?/.test(trimmed)) return false;
  // Keep a thanks-only question mark as thanks. A leftover ask is a question.
  return trimmed.replace(/[?!.\s]+$/, "").split(/[.!?;,]+/).every(thanksOrPraiseClause);
}

export function classifySocialInbox(body: string): SocialInboxTriage {
  const text = body ?? "";
  if (SPAM.test(text)) return "spam";
  if (TROLL.test(text)) return "troll";
  if (BOOKING.test(text) || (PLAY_ASK.test(text) && PLAY_BOOKING_CUE.test(text))) return "booking";
  // A question or thanks line must not hide a complaint or a negative review.
  if (COMPLAINT.test(text) || NEGATIVE.test(text)) return "unknown";
  // A greeting or how-compliment is not a missing-fact question.
  if (greetingOnly(text) || howComplimentOnly(text)) return THANKS.test(text) ? "thanks" : "unknown";
  // A question mark on a thanks-only line is not a fact ask. A leftover ask still is.
  if (QUESTION_WORD.test(text) || (/\?/.test(text) && !thanksOnlyQuestionMark(text))) return "question";
  if (THANKS.test(text)) return "thanks";
  return "unknown";
}

export function socialInboxPriority(triage: SocialInboxTriage, kind: SocialInboxKind, body: string): number {
  const base = triage === "booking" ? 80
    : triage === "question" ? 50
      : triage === "thanks" ? 30
        : triage === "unknown" ? 20
          : triage === "troll" ? 5
            : 0;
  const direct = kind === "dm" ? 15 : 0;
  const venue = triage === "booking" && (kind === "dm" || /\bvenue\b/i.test(body)) ? 10 : 0;
  return base + direct + venue;
}

function fnv(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function socialInboxLocalExternalId(input: {
  platform: string;
  kind: string;
  authorLabel: string;
  body: string;
}): string {
  const text = [input.platform, input.kind, input.authorLabel.trim().toLowerCase(), input.body.trim().toLowerCase()].join("\n");
  return `local-${fnv(text)}${fnv(`${text}\n${text.length}`)}`;
}

/** Local paste identity ignores case. A provider externalId still binds the exact recorded wording. */
export function socialInboxSameLocalWording(
  left: { authorLabel: string; body: string },
  right: { authorLabel: string; body: string }
): boolean {
  return left.authorLabel.trim().toLowerCase() === right.authorLabel.trim().toLowerCase()
    && left.body.trim().toLowerCase() === right.body.trim().toLowerCase();
}

export function socialInboxSameAuthor(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function collect(pattern: RegExp, text: string): string[] {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  return [...text.matchAll(new RegExp(pattern.source, flags))].map((match) => (match[1] ?? match[0]).trim()).filter(Boolean);
}

function specificKind(value: string): "time" | "money" | "date" | "place" {
  if (value.startsWith("$")) return "money";
  if (/\b(?:am|pm)\b/i.test(value)) return "time";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) || new RegExp(`^(?:${MONTH})\\s+\\d`, "i").test(value)) return "date";
  return "place";
}

const NAMED_PLACE = "([A-Z][a-zA-Z'&]+(?:\\s+[A-Z][a-zA-Z'&]+)*)";
const AT_PLACE = new RegExp(`\\b[Aa]t\\s+(?:[Tt]he\\s+|[Oo]ur\\s+)?${NAMED_PLACE}`, "g");
const ASK_PLACE = new RegExp(`\\b(?:[Pp]laying in|[Pp]laying|[Pp]lay in|[Pp]lay|[Cc]oming to)\\s+(?:[Tt]he\\s+|[Oo]ur\\s+)?${NAMED_PLACE}`, "g");

function namedPlaces(message: string, pattern: RegExp): string[] {
  return collect(pattern, message).map((name) => name.replace(/^The\s+/i, ""));
}

const MONTH_DAY = new RegExp(`\\b(?:${MONTH})\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:,?\\s+\\d{4}\\b)?`, "gi");

function factIncludesSpecific(fact: string, value: string): boolean {
  if (specificKind(value) !== "date") return fact.toLowerCase().includes(value.toLowerCase());
  if (/^\d{4}-/.test(value)) return collect(/\b\d{4}-\d{2}-\d{2}\b/g, fact).includes(value);
  // Compare whole days, including the year when the question provides it.
  const parts = (date: string) => [date.slice(0, 3).toLowerCase(), ...date.match(/\d+/g)!];
  const [month, day, year] = parts(value);
  return collect(MONTH_DAY, fact).some((date) => {
    const [factMonth, factDay, factYear] = parts(date);
    return month === factMonth && Number(day) === Number(factDay) && (!year || year === factYear);
  });
}

function extractSpecifics(message: string): string[] {
  // "Can you play Harbor Light?" asks about a song, unlike "Play in Tulsa".
  const placeText = socialInboxPlayRequest(message) && !/\bplay in\b/i.test(message)
    ? message.replace(PLAY_ASK, "") : message;
  const found = [
    ...collect(/\$\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\$\d+(?:\.\d{2})?/g, message),
    ...collect(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/gi, message),
    ...collect(MONTH_DAY, message),
    ...collect(/\b\d{4}-\d{2}-\d{2}\b/g, message),
    ...namedPlaces(message, AT_PLACE),
    ...namedPlaces(placeText, ASK_PLACE)
  ];
  const unique: string[] = [];
  for (const value of found) {
    const key = value.toLowerCase();
    if (NAME_STOP.has(key)) continue;
    if (unique.some((row) => row.toLowerCase() === key)) continue;
    unique.push(value);
  }
  return unique;
}

function placeFact(fact: string): boolean {
  return namedPlaces(fact, AT_PLACE).length > 0 || namedPlaces(fact, ASK_PLACE).length > 0;
}

function namedPlaceSpecifics(message: string, excludeNames: readonly string[] = []): string[] {
  const excluded = new Set(excludeNames.map((name) => name.trim().toLowerCase()).filter(Boolean));
  return extractSpecifics(message).filter((value) => specificKind(value) === "place" && !excluded.has(value.toLowerCase()));
}

function factCovers(topic: TopicRule, fact: string): boolean {
  if (topic.ask.test(fact)) return true;
  if (topic.label === "parking" && /\b(?:parking|park)\b/i.test(fact)) return true;
  if (topic.label === "merch" && /\b(?:merch|shirts?|hoodies?|t-shirts?)\b/i.test(fact)) return true;
  if (topic.label === "requests" && /\b(?:requests?|song requests?)\b/i.test(fact)) return true;
  if (topic.label === "photos" && /\b(?:photos?|pictures?|cameras?|photography|film(?:ing)?)\b/i.test(fact)) return true;
  if (topic.label === "set length" && (/\bset length\b/i.test(fact) || /\b\d+\s*(?:min|mins|minutes|hours?)\b/i.test(fact))) return true;
  if (topic.label === "meet and greet" && /\b(?:meet and greet|meet[- ]and[- ]greet|autographs?|(?:we |will )?sign)\b/i.test(fact)) return true;
  if (topic.label === "lineup" && /\b(?:line-?up|opener|support|open(?:s|ing)?)\b/i.test(fact)) return true;
  if (topic.label === "guest list" && /\b(?:guest list|plus[- ]?ones?|\+1s?)\b/i.test(fact)) return true;
  if (topic.label === "release" && /\b(?:vinyl|cassette|release|album)\b/i.test(fact)) return true;
  if (topic.label === "access" && /\b(?:wheelchair|accessible|accessibility|ramp)\b/i.test(fact)) return true;
  if (topic.label === "age" && (/\b(?:all ages|under 18|kids|children|minors?)\b/i.test(fact) || /\b(?:18|21)\+/i.test(fact))) return true;
  if (topic.label === "place" && placeFact(fact)) return true;
  if (topic.specific === "time" && /\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i.test(fact)) return true;
  if (topic.specific === "money" && /\$\d/.test(fact)) return true;
  if (topic.specific === "date" && (new RegExp(`\\b(?:${MONTH})\\s+\\d{1,2}\\b`, "i").test(fact) || /\b\d{4}-\d{2}-\d{2}\b/.test(fact))) return true;
  // A weekday answers a date ask only when the fact also names the show.
  if (topic.label === "date" && WEEKDAY.test(fact) && /\b(?:show|gig|concert|play(?:ing)?|date|night)\b/i.test(fact)) return true;
  return false;
}

const WEEKDAY = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?\b/i;

function namedWhen(text: string, excludeNames: readonly string[] = []): string[] {
  const excluded = new Set(excludeNames.map((name) => name.trim().toLowerCase()).filter(Boolean));
  const found: string[] = [];
  for (const match of text.matchAll(new RegExp(WEEKDAY.source, "gi"))) {
    const day = match[1]!.toLowerCase();
    if (!found.includes(day)) found.push(day);
  }
  for (const value of extractSpecifics(text)) {
    const kind = specificKind(value);
    if (kind !== "date" && kind !== "place") continue;
    if (excluded.has(value.toLowerCase())) continue;
    if (!found.some((item) => item.toLowerCase() === value.toLowerCase())) found.push(value);
  }
  return found;
}

/** A generic door time does not answer a question that names a different night or room. */
function factCoversWhen(fact: string, message: string, excludeNames: readonly string[] = []): boolean {
  const named = namedWhen(message, excludeNames);
  if (named.length === 0) return true;
  return named.every((value) => factIncludesSpecific(fact, value));
}

function factAnswers(topic: TopicRule, fact: string, message: string, excludeNames: readonly string[] = []): boolean {
  if (topic.label === "place") {
    const named = namedPlaceSpecifics(message, excludeNames);
    if (named.length > 0 && named.every((name) => fact.toLowerCase().includes(name.toLowerCase()))) {
      return factCoversWhen(fact, message, excludeNames);
    }
  }
  if (!factCovers(topic, fact)) return false;
  return factCoversWhen(fact, message, excludeNames);
}

function usableFacts(facts: readonly string[], voice: SocialVoiceKey): string[] {
  const usable: string[] = [];
  for (const fact of facts) {
    const cleaned = stripBannedPhrases(fact, voice).replace(/\s{2,}/g, " ").trim().slice(0, 180);
    if (!cleaned || containsBannedPhrase(cleaned, voice) || inboxTextRejected(cleaned)) continue;
    usable.push(cleaned);
  }
  return usable;
}

export function unknownSocialInboxFacts(message: string, facts: readonly string[], excludeNames: readonly string[] = [], triage?: SocialInboxTriage): string[] {
  const excluded = new Set(excludeNames.map((name) => name.trim().toLowerCase()).filter(Boolean));
  let specifics = extractSpecifics(message).filter((value) => {
    if (excluded.has(value.toLowerCase())) return false;
    return !facts.some((fact) => factIncludesSpecific(fact, value));
  });
  // A thanks or unclear line that only names a room is not a place ask.
  if (triage === "thanks" || triage === "unknown") {
    const namedAsk = TOPICS.some((topic) =>
      (topic.label === "place" || topic.label === "lineup" || topic.label === "doors" || topic.label === "date" || topic.label === "show status")
      && topic.ask.test(message)
    );
    if (!namedAsk) {
      const asked = new Set(namedPlaces(message, ASK_PLACE).map((value) => value.toLowerCase()));
      const mentioned = new Set(namedPlaces(message, AT_PLACE).map((value) => value.toLowerCase()).filter((value) => !asked.has(value)));
      specifics = specifics.filter((value) => !mentioned.has(value.toLowerCase()));
    }
  }
  const unknown: string[] = [];
  for (const topic of TOPICS) {
    if (!topic.ask.test(message)) continue;
    if (facts.some((fact) => factAnswers(topic, fact, message, excludeNames))) continue;
    const related = topic.specific === "none" ? [] : specifics.filter((value) => specificKind(value) === topic.specific);
    if (related.length > 0) continue;
    unknown.push(topic.label);
  }
  for (const value of specifics) {
    if (!unknown.some((item) => item.toLowerCase() === value.toLowerCase())) unknown.push(value);
  }
  return unknown.slice(0, 8);
}

function relevantFacts(message: string, facts: readonly string[], excludeNames: readonly string[] = []): string[] {
  const specifics = extractSpecifics(message);
  return facts.filter((fact) => {
    if (specifics.some((value) => factIncludesSpecific(fact, value)) && factCoversWhen(fact, message, excludeNames)) return true;
    return TOPICS.some((topic) => topic.ask.test(message) && factAnswers(topic, fact, message, excludeNames));
  }).slice(0, 3);
}

const ATTENDED = /\b(?:i|we) (?:was|were) at\b|\b(?:i|we) attended\b|\bcame to (?:the |your )?(?:show|gig|concert)\b|\bsaw you (?:live|play)\b/i;
const WATCHED = /\b(?:watched|watching)\b|\b(?:the|your) (?:video|clip|stream)\b|\blive ?stream\b/i;
const NAMED_SONG = /\b(?:your song|song (?:called|named|titled))\s+[A-Za-z0-9]/i;
const PAYMENT_ASK = /\b(?:payments?|pay (?:me|us)|send (?:me |us )?(?:the )?(?:payment|money)|please pay)\b/i;
const PAYMENT_METHOD = /\b(cash only|credit cards?|debit cards?|cards? accepted)\b/i;

/** A comment that names a song needs a catalog check. Do not claim or deny the song. */
export function socialInboxNamedSong(body: string): boolean {
  return NAMED_SONG.test(body ?? "");
}

/** A payment ask needs a person. A thanks line must not hide that request. */
export function socialInboxPaymentAsk(body: string): boolean {
  const text = body ?? "";
  return PAYMENT_ASK.test(text) || PAYMENT_METHOD.test(text);
}

/** A play request with no venue or date is a song ask, not a booking. */
export function socialInboxPlayRequest(body: string): boolean {
  const text = body ?? "";
  return PLAY_ASK.test(text) && !PLAY_BOOKING_CUE.test(text) && !BOOKING.test(text);
}

function thanksOpener(voice: SocialVoiceKey, message: string): string {
  const attended = ATTENDED.test(message);
  const watched = WATCHED.test(message);
  if (attended && !watched) {
    if (voice === "stalemate") return "Thanks for coming.";
    return "Thanks for coming out.";
  }
  if (watched && !attended) return "Thanks for watching.";
  return "Thanks for the note.";
}

function opener(voice: SocialVoiceKey, triage: SocialInboxTriage, hasFacts: boolean, message: string): string {
  if (triage === "thanks") return thanksOpener(voice, message);
  if (triage === "booking") {
    if (voice === "rad_dad") return "Send the date and the room.";
    if (voice === "stalemate") return "Date, room, and the offer.";
    return "Send the date, the room, and the offer.";
  }
  if (triage === "question") {
    if (hasFacts) {
      if (voice === "rad_dad") return "Here's what we've got.";
      if (voice === "stalemate") return "Here's what is on file.";
      return "Here is what is on file.";
    }
    if (voice === "rad_dad") return "We don't have that on file.";
    return "That is not on file.";
  }
  if (COMPLAINT.test(message) || NEGATIVE.test(message)) return "Thanks for telling us. We do not have a confirmed answer on file.";
  if (voice === "rad_dad") return "Got it.";
  return "Noted.";
}

export function draftSocialInboxReply(input: {
  voice: SocialVoiceKey;
  triage: SocialInboxTriage;
  platform: SocialPlatform;
  message: string;
  confirmedFacts: readonly string[];
  excludeNames?: readonly string[];
  authorOptedOut?: boolean;
}): SocialInboxDraftText {
  const voice = input.voice === "stalemate" || input.voice === "rad_dad" || input.voice === "unknown" ? input.voice : "unknown";
  const manual = input.platform === "tiktok";
  const reminder = "Manual reminder. BandDuder does not reply on TikTok.";
  if (input.triage === "spam" || input.triage === "troll" || socialInboxOptedOut(input.message) || input.authorOptedOut) {
    return {
      body: [input.triage === "spam" ? "No reply. Marked as spam." : input.triage === "troll" ? "No reply. Marked as troll." : "No reply. This person asked for no more replies.", manual ? reminder : null].filter((line) => line != null).join("\n"),
      needsJeff: false,
      unknownFacts: [],
      status: "skipped",
      willReply: false
    };
  }
  const facts = usableFacts(input.confirmedFacts, voice);
  const asks = input.triage === "booking" || input.triage === "question" || input.triage === "unknown";
  // Thanks triage used to skip topic holds. A thanks line must not hide a fact ask.
  const holdFacts = asks || input.triage === "thanks";
  const unknown = holdFacts ? unknownSocialInboxFacts(input.message, facts, input.excludeNames ?? [], input.triage) : [];
  if ((socialInboxNamedSong(input.message) || socialInboxPlayRequest(input.message)) && !unknown.some((item) => item.toLowerCase() === "song")) {
    unknown.push("song");
  }
  // Keep a payment ask on hold even when the topic list does not name it.
  if (socialInboxPaymentAsk(input.message) && !unknown.some((item) => item.toLowerCase() === "payment")) {
    const paymentTopic = TOPICS.find((topic) => topic.label === "payment");
    const methodOnly = Boolean(paymentTopic?.ask.test(input.message) && !PAYMENT_ASK.test(input.message));
    const covered = methodOnly && facts.some((fact) => paymentTopic && factAnswers(paymentTopic, fact, input.message, input.excludeNames ?? []));
    if (!covered) unknown.push("payment");
  }
  const included = holdFacts ? relevantFacts(input.message, facts, input.excludeNames ?? []) : [];
  const lines = [opener(voice, input.triage, included.length > 0, input.message)];
  if (included.length > 0) lines.push(`On file: ${included.join(" ")}`);
  if (unknown.length > 0) {
    lines.push(`Needs Jeff: ${unknown.join(" · ")}`);
    lines.push("This reply does not name them.");
  }
  if (manual) lines.push(reminder);
  const profile = voiceProfileFor(voice);
  if (profile && lines.some((line) => containsBannedPhrase(line, voice))) {
    return {
      body: [voice === "unknown" ? "Noted." : "Noted.", unknown.length > 0 ? `Needs Jeff: ${unknown.join(" · ")}` : null, unknown.length > 0 ? "This reply does not name them." : null, manual ? reminder : null].filter((line) => line != null).join("\n"),
      needsJeff: unknown.length > 0,
      unknownFacts: unknown,
      status: "drafted",
      willReply: true
    };
  }
  return {
    body: lines.join("\n"),
    needsJeff: unknown.length > 0,
    unknownFacts: unknown,
    status: "drafted",
    willReply: true
  };
}

export function socialInboxDraftFlags(body: string): { needsJeff: boolean; unknownFacts: string[] } {
  // A merged owner edit can keep the internal note after other words on the same line.
  const note = /Needs\s+Jeff\s*:(.*)$/im.exec(body);
  if (!note) return { needsJeff: false, unknownFacts: [] };
  const unknownFacts = note[1]!.split(" · ").map((row) => row.trim()).filter(Boolean);
  return { needsJeff: true, unknownFacts };
}

export function parseSocialInboxCategory(value: unknown): SocialInboxCategory | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !SOCIAL_INBOX_CATEGORIES.includes(value.trim() as SocialInboxCategory)) {
    throw new SocialInboxInputError("That inbox filter is not valid. Nothing was sent.");
  }
  return value.trim() as SocialInboxCategory;
}

function rejectIngestSecrets(value: unknown, key = ""): void {
  if (key && SECRET_KEY.test(key)) {
    throw new SocialInboxInputError("That inbox item includes a field BandDuder will not store. Nothing was saved.");
  }
  if (typeof value === "string" && inboxTextRejected(value)) {
    throw new SocialInboxInputError("That inbox item includes a secret, a token link, or a local path. Nothing was saved.");
  }
  if (Array.isArray(value)) {
    throw new SocialInboxInputError("That inbox item was not valid. Nothing was saved.");
  }
  if (value && typeof value === "object") {
    for (const [child, inner] of Object.entries(value)) rejectIngestSecrets(inner, child);
  }
}

const ingestSchema = z.object({
  platform: z.enum(SOCIAL_PLATFORMS),
  kind: z.enum(SOCIAL_INBOX_KINDS),
  externalId: z.string().regex(SAFE_ID).optional(),
  authorLabel: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(2000),
  receivedAt: z.string().datetime({ offset: true }).optional()
}).strict();

export function parseSocialInboxIngest(raw: unknown, now = new Date()): ParsedSocialInboxIngest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SocialInboxInputError("That inbox item was not valid. Nothing was saved.");
  }
  rejectIngestSecrets(raw);
  const parsed = ingestSchema.safeParse(raw);
  if (!parsed.success) throw new SocialInboxInputError("That inbox item was not valid. Nothing was saved.");
  let receivedAt = now;
  if (parsed.data.receivedAt) {
    receivedAt = new Date(parsed.data.receivedAt);
    const earliest = new Date("2015-01-01T00:00:00.000Z").getTime();
    if (Number.isNaN(receivedAt.getTime()) || receivedAt.getTime() < earliest || receivedAt.getTime() > now.getTime() + 24 * 60 * 60 * 1000) {
      throw new SocialInboxInputError("That inbox time is not valid. Nothing was saved.");
    }
  }
  return {
    platform: parsed.data.platform,
    kind: parsed.data.kind,
    ...(parsed.data.externalId ? { externalId: parsed.data.externalId } : {}),
    authorLabel: parsed.data.authorLabel,
    body: parsed.data.body,
    receivedAt
  };
}

const approveSchema = z.object({
  draftIds: z.array(z.string().regex(SAFE_ID)).min(1).max(SOCIAL_INBOX_APPROVAL_CAP)
}).strict();

export function parseSocialInboxApproval(raw: unknown): { draftIds: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SocialInboxInputError("Select at least one reply. Nothing was sent.");
  }
  const parsed = approveSchema.safeParse(raw);
  if (!parsed.success) throw new SocialInboxInputError("Select at least one reply. Nothing was sent.");
  const draftIds: string[] = [];
  for (const id of parsed.data.draftIds) {
    if (!draftIds.includes(id)) draftIds.push(id);
  }
  if (draftIds.length === 0) throw new SocialInboxInputError("Select at least one reply. Nothing was sent.");
  return { draftIds };
}

export function socialInboxReplySourceKey(draftId: string): string {
  return `social_reply:${draftId}`;
}

export function socialInboxApprovalPayload(item: {
  id: string;
  platform: SocialPlatform;
  kind: SocialInboxKind;
  triage: SocialInboxTriage;
}, draft: { id: string; willReply: boolean }) {
  const platform = PLATFORM_LABEL[item.platform];
  const kind = item.kind === "dm" ? "DM" : "comment";
  const triage = TRIAGE_LABEL[item.triage];
  return {
    sourceKey: socialInboxReplySourceKey(draft.id),
    title: draft.willReply ? `Social reply · ${triage} · ${platform} ${kind}` : `No social reply · ${triage} · ${platform} ${kind}`,
    actionType: SOCIAL_INBOX_APPROVAL_ACTION,
    payload: {
      version: SOCIAL_INBOX_APPROVAL_VERSION,
      inboxItemId: item.id,
      draftId: draft.id,
      platform: item.platform,
      kind: item.kind,
      triage: item.triage,
      manualReminder: item.platform === "tiktok",
      willReply: draft.willReply,
      publishes: false as const,
      externalWrites: false as const,
      sends: false as const
    }
  };
}

function replyWillReply(body: string): boolean {
  return !body.startsWith("No reply.");
}

/** Only unlinked local drafts are editable. A failed delivery needs reconciliation. */
export function isEditableSocialReply(reply: { ownerReviewOnly?: boolean; status: string; approvalRequestId: string | null }): boolean {
  return !reply.ownerReviewOnly && reply.approvalRequestId === null && (reply.status === "drafted" || reply.status === "skipped");
}

export function presentSocialInboxItem(row: {
  ownerReviewOnly?: boolean;
  id: string;
  artistId: string;
  platform: string;
  kind: string;
  authorLabel: string;
  body: string;
  triage: string;
  needsReply: boolean;
  receivedAt: Date;
  replies?: {
    id: string;
    body: string;
    status: string;
    approvalRequestId: string | null;
    createdAt: Date;
  }[];
}): SocialInboxItemView | null {
  if (!SOCIAL_PLATFORMS.includes(row.platform as SocialPlatform)) return null;
  if (!SOCIAL_INBOX_KINDS.includes(row.kind as SocialInboxKind)) return null;
  if (Number.isNaN(row.receivedAt?.getTime?.() ?? Number.NaN)) return null;
  const platform = row.platform as SocialPlatform;
  const kind = row.kind as SocialInboxKind;
  // Show the current comment wording. A stored label can lag a later classify rule.
  const triage = classifySocialInbox(row.body);
  const author = redactInboxText(row.authorLabel);
  const body = redactInboxText(row.body);
  const replies = [...(row.replies ?? [])].sort((a, b) =>
    b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id));
  // An abandoned draft must not hide a prior decision or evidence of delivery.
  const latest = replies.find((reply) => reply.status === "failed")
    ?? replies.find((reply) => reply.status === "sent")
    ?? replies.find((reply) => !isEditableSocialReply(reply))
    ?? replies[0] ?? null;
  let draft: SocialInboxDraftView | null = null;
  if (latest && SOCIAL_INBOX_REPLY_STATUSES.includes(latest.status as SocialInboxReplyStatus)) {
    const status = latest.status as SocialInboxReplyStatus;
    const shown = redactInboxText(latest.body);
    const flags = socialInboxDraftFlags(shown.text);
    draft = {
      ...(row.ownerReviewOnly ? { ownerReviewOnly: true } : {}),
      id: latest.id,
      body: shown.text,
      status,
      statusLabel: STATUS_LABEL[status],
      needsJeff: flags.needsJeff,
      unknownFacts: flags.unknownFacts,
      willReply: replyWillReply(shown.text),
      approvalRequestId: latest.approvalRequestId,
      publishes: false,
      externalWrites: false,
      sends: false
    };
  }
  return {
    id: row.id,
    artistId: row.artistId,
    platform,
    platformLabel: PLATFORM_LABEL[platform],
    kind,
    kindLabel: kind === "dm" ? "DM" : "Comment",
    authorLabel: author.text,
    body: body.text,
    triage,
    triageLabel: TRIAGE_LABEL[triage],
    priority: socialInboxPriority(triage, kind, row.body),
    needsReply: row.needsReply,
    manualReminder: platform === "tiktok",
    receivedAt: row.receivedAt.toISOString(),
    redacted: author.redacted || body.redacted,
    draft,
    publishes: false,
    externalWrites: false,
    sends: false
  };
}

export function presentSocialInboxList(input: {
  artistId: string;
  voiceKey: SocialVoiceKey;
  category: SocialInboxCategory | null;
  items: SocialInboxItemView[];
  truncated: boolean;
}): SocialInboxList {
  const voiceKey = input.voiceKey === "stalemate" || input.voiceKey === "rad_dad" || input.voiceKey === "unknown" ? input.voiceKey : "unknown";
  const sorted = input.items
    .filter((item) => item.artistId === input.artistId)
    .filter((item) => input.category == null || item.triage === input.category)
    .sort((a, b) => b.priority - a.priority || b.receivedAt.localeCompare(a.receivedAt) || a.id.localeCompare(b.id));
  const items = sorted.slice(0, SOCIAL_INBOX_LIST_CAP);
  const categoryLabel = input.category ? TRIAGE_LABEL[input.category].toLowerCase() : null;
  return {
    version: SOCIAL_INBOX_VERSION,
    artistId: input.artistId,
    voiceKey,
    voiceLabel: socialVoiceLabel(voiceKey),
    voiceNote: socialInboxVoiceNote(voiceKey),
    category: input.category,
    autoRulesEnabled: false,
    publishes: false,
    externalWrites: false,
    sends: false,
    truncated: input.truncated || sorted.length > SOCIAL_INBOX_LIST_CAP,
    notice: NOTICE,
    emptyDetail: items.length === 0
      ? categoryLabel
        ? `No ${categoryLabel} items are recorded for this band.`
        : "No inbox items are recorded for this band."
      : null,
    items
  };
}

export function socialInboxApprovalNotice(): string {
  return APPROVAL_NOTICE;
}

/** A decision on recorded text only. No provider identity or execution authority. */
export type CommentReview = {
  skipOnly?: true;
  artistId: string;
  operatorId: string;
  itemId: string;
  draftId: string;
  platform: string;
  author: string;
  comment: string;
  reply: string;
};

export type CommentAlerts = {
  artistId: string;
  reviews: { draftId: string; platform: string }[];
  truncated: boolean;
};

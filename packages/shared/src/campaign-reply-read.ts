/**
 * A rules read of one venue reply to a pitch campaign. Today only the model
 * reads campaign replies, and most installs keep the model off, so every reply
 * landed as "unclear". This reads the reply with plain word rules: what kind
 * of reply it is, the dates and money it names, who signed it, and whether it
 * points to a different contact. It may suggest an answer, but only from facts
 * the band has already saved; a suggestion only ever becomes an approval.
 *
 * Pure and deterministic. Nothing here sends, books or changes a contact.
 */
import { authoredBody, classifyBookingAgentReply, dropTakenBackClaims, isQuotedReplyLine, readTakeOff, stackedNeverExcept } from "./booking-agent-replies";
import { asksForLinks, hearsFromYouLater } from "./reply-read-core";
import { detectAutomated } from "./reply-signals";
import { readRepitchLater, repitchLaterCopy, type RepitchLater } from "./repitch-later";

export const CAMPAIGN_REPLY_READ_VERSION = "booking-reply-rules-v2";

export const CAMPAIGN_REPLY_KINDS = [
  "said_yes", "offered_date", "offer", "interested", "asks_dates", "asks_links", "asks_terms", "question",
  "not_booking", "wrong_contact", "opt_out", "out_of_office", "auto_reply", "bounce", "unclear"
] as const;
export type CampaignReplyKind = (typeof CAMPAIGN_REPLY_KINDS)[number];
/** Same values as the stored BookingReplyIntent. */
export type CampaignReplyReadIntent = "interested" | "offer" | "needs_info" | "decline" | "out_of_office" | "unknown";

export type CampaignReplyFacts = {
  bandName?: string | null;
  pressKitUrl?: string | null;
  liveVideoUrl?: string | null;
  /** Who signs the answer; the band name when no member is set. */
  signerName?: string | null;
  /**
   * Nights the band can really play, already checked against both bands'
   * calendars, holds, time off and the preferred nights. Only these are offered.
   */
  openDates?: readonly string[] | null;
};

/** At most this many nights are offered in one answer. */
export const CAMPAIGN_REPLY_MAX_OFFERED_NIGHTS = 3;

export type CampaignReplyMessage = {
  fromEmail: string;
  subject: string;
  body: string;
  headers?: Readonly<Record<string, string>>;
  /** When it arrived; dates without a year are read as the next one after this. */
  receivedAt: Date | string;
};

export type CampaignReplyHold = {
  date: string;
  position: 1 | 2 | null;
  challenged: boolean;
};

export type CampaignReplyRead = {
  kind: CampaignReplyKind;
  /** For a bounce: "hard" when the address does not exist, "soft" when delivery may only be delayed. */
  bounce: "hard" | "soft" | null;
  intent: CampaignReplyReadIntent;
  confidence: number;
  summary: string;
  /** Every date the reply names, as YYYY-MM-DD, in the order written. */
  dates: string[];
  /**
   * The subset of `dates` the reader treats as holdable: taken, maybe, and
   * held-elsewhere nights are filtered out. The booking inbox's one-tap hold
   * picker uses this list, so a named night the venue already ruled out is
   * never offered as a direct hold.
   */
  offeredDates: string[];
  /** Exact dates the venue says are unavailable or held for someone else. */
  unavailableDates: string[];
  /** Holds the venue says it has already placed for this band. */
  holds: CampaignReplyHold[];
  /** Possible disruption or change to an existing booking. Never an instruction to cancel it. */
  needsScheduleReview: boolean;
  /** This pitch was declined, but an existing booking may be unrelated. */
  reviewBeforeClosing: boolean;
  /** The first eligible offered date, at noon UTC. Mentions alone stay in dates. */
  proposedDate: string | null;
  /** Raw money extraction includes a refusal or redirect for historical comparisons.
   * Only an offer can supply financial terms for a booking. */
  proposedFeeMinor: number | null;
  proposedCurrency: string | null;
  /** A signed or out-of-range amount that needs a person to confirm it. */
  feeForReview: string | null;
  /** Door deals, splits, and other amounts needing review. */
  materialConditions: string | null;
  questions: string[];
  contactName: string | null;
  /** A phone number the venue wrote in its own reply (never one quoted from the pitch). */
  contactPhone: string | null;
  /** A different address the reply says to write to. */
  redirectEmail: string | null;
  recommendedNextAction: string;
  /** "Try us again in the spring": when to pitch again (from the reply's UTC day). The booking moves to nurture instead of closing. */
  repitch: RepitchLater | null;
  /** Pay or contract language must be reviewed by a person. */
  needsTermsReview: boolean;
  /** Only when every question can be answered from saved facts. Never sent from here. */
  suggestedReply: { subject: string; body: string } | null;
  /** Short plain lines on why it was read this way. At most five. */
  evidence: string[];
};

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NAMED_DATE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?/gi;
/** Day then month: "8 avril", "22. Juni", "8 April". English "may" is omitted so "15 may work" is not a date. */
const DAY_MONTH_TOKENS: ReadonlyArray<readonly [string, number]> = [
  ["janvier", 1], ["januar", 1], ["january", 1],
  ["février", 2], ["fevrier", 2], ["februar", 2], ["february", 2],
  ["mars", 3], ["märz", 3], ["maerz", 3], ["marz", 3], ["march", 3],
  ["avril", 4], ["april", 4],
  ["mai", 5],
  ["juin", 6], ["juni", 6], ["june", 6],
  ["juillet", 7], ["juli", 7], ["july", 7],
  ["août", 8], ["aout", 8], ["august", 8],
  ["septembre", 9], ["september", 9],
  ["octobre", 10], ["oktober", 10], ["october", 10],
  ["novembre", 11], ["november", 11],
  ["décembre", 12], ["decembre", 12], ["dezember", 12], ["december", 12]
];
const foldMonth = (name: string) => name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const MONTH_FROM_DAY_NAME = new Map(DAY_MONTH_TOKENS.map(([name, month]) => [foldMonth(name), month]));
const DAY_MONTH = new RegExp(
  String.raw`\b(\d{1,2})(?:er|ème)?(?:\.\s*|\s+)(${[...new Set(DAY_MONTH_TOKENS.map(([name]) => name))].sort((a, b) => b.length - a.length).join("|")})(?:\s+(\d{4}))?\b`,
  "giu"
);
const NUMERIC_DATE = /(?<![\d/$.])(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?(?![\d/%])/g;
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const MONEY = /\$\s*(?:[+−-]\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?(?!\d|[.,]\d|\s?%)|(?<![\d.,])\b(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?\s?(?:dollars|bucks)\b/gi;
const MAX_FEE_MINOR = 2_147_483_647;
const FEE_CONTEXT = /\b(?:guarantee[ds]?|pay(?:s|ing)?|offer(?:ing)?|flat|fee|budget|we (?:can|could) do|for the night|plus)\b/i;
/** A room size they point at while mocking the fee: "this 60-cap room". */
const ROOM_CAP = /\b\d{1,4}\s*-?\s*cap(?:acity)?\b/i;
/** Standalone dismissive sentence. "Come on down Friday" is not this. */
const MOCK_FEE = /(?:^|[.!?]\s+)(?:come on|yeah right|as if)[.!]+(?:\s|$)/i;
const DOOR = /\b(?:door (?:deal|split|money)|(?:\d{2,3}\s?\/\s?\d{2,3}|\d{2,3}\s?%)\s*(?:split|of (?:the )?door|of (?:the )?(?:ticket|bar)|door|after (?:costs|expenses))|split (?:the )?door|percent(?:age)? of (?:the )?door|ticket split)\b[^.\n]*/i;
const PHONE = /(?<![\w])(?:\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?![\w])/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SIGN_OFF = /^(?:thanks|thank you|thx|best|best regards|regards|cheers|talk soon|take care|sincerely|-+)\s*[,!.]?$/i;
const NAME_LINE = /^[A-Z][a-zA-Z'’-]+(?: [A-Z][a-zA-Z'’.-]*){0,2}$/;

const WRONG_CONTACT = /\b(?:(?:i|we) (?:don'?t|do not|no longer) (?:handle|do|book|run) (?:the )?(?:booking|bookings|shows|music|talent)|(?:i'?m|i am) not the (?:right|best) (?:person|contact)|wrong (?:person|contact|email|address)|(?:no longer|not) (?:with|at|working (?:at|for|with)) (?:the|this)|(?:booking|bookings|talent|music|shows) (?:is|are) (?:handled|done|run) by|(?:please )?(?:reach out to|email|contact|write to|send (?:it|that|this|your (?:info|stuff)) to) [\w.+-]+@|forward(?:ed|ing)? (?:this|your (?:email|note|message)) to)\b/i;
const NOT_BOOKING = /\b(?:not (?:booking|doing|hosting) (?:any )?(?:live )?(?:music|shows|bands|anything(?: new)?|right now|at (?:the|this) (?:moment|time)|currently|this (?:year|season))|(?:we'?re|we are) (?:all |fully |completely )?booked(?: up)?|no (?:openings|availability|open dates)|(?:we|i) (?:don'?t|do not) book\b|(?:don'?t|do not) (?:have|do) (?:live )?(?:music|bands)|not a (?:good )?fit|(?:going to|have to|will|we'?ll|gonna) pass|not (?:looking|taking) (?:for )?(?:new )?(?:bands|acts|submissions))\b/i;
/** Packed/closed calendar or "zero, in fact". A real fee or a named offered date beats this. */
const CLOSED_CALENDAR = /(?:(?:the |our |my )?calendar is (?:a brick wall|packed|closed|full|blocked)|(?:zero|none), in fact)/i;
const OFFERED_NIGHT = /\b(?:open|available|free|works?|hold|pencil|frei|libre)\b/i;
// A disruption is evidence to review, including negated or historical cancellations.
// Only a clear invitation to fill another act's vacancy can supply a new candidate.
const DISRUPTION = /\b(?:cancel(?:s|l?ed|l?ing|lations?)?|postpon(?:e[ds]?|ing|ement)|reschedul(?:e[ds]?|ing)|fell through|falling through|pull(?:ed|ing)? the plug|call(?:ed|ing)? off|scratch(?:ed)?|lost (?:an? |our )(?:band|act|opener|headliner))\b/i;
// A change to a show, doors or set time goes to review. An initial
// negotiation ("change the date to Friday, does that work?") may still
// propose a night. Require the thing that changed next to the verb.
const TIME_CHANGE = /\b(?:set|gig|show|slot|doors?|load[ -]?in|time|date|booking|performance)(?: time| date)? (?:(?:has|have|is|are|was|were|will be|has been|have been) )?(?:moves?|moved|moving|shift(?:s|ed|ing)?|chang(?:e[ds]?|ing)|off|pushed back)\b|\b(?:mov(?:e[ds]?|ing)|push(?:ed|ing)? back|shift(?:ed|ing)?|chang(?:e[ds]?|ing)) (?:(?:the|our|your|that|this) )?(?:set|gig|show|slot|doors?|load[ -]?in|start time|booking|performance)\b/i;
const DATE_CHANGE = /\b(?:move|change|shift)(?:d)? (?:the|your|our) (?:date|time) (?:to|from)\b/i;
const NEW_PROPOSAL = /\b(?:change|move|shift) the date to ([^.!?\n]{1,38})\b(?:does (?:that|this) work\b|let us know if (?:that|this) works(?: for you)?[.!?]?(?:\s|$)|(?:can|could|would) you (?:play|do|make)(?: (?:then|it|that (?:date|night)))?\s*(?:\?|$))/i;
const VACANCY = /\b(?:(?:our|another|the|a|an) (?:band|act|opener|headliner|support act) (?:just )?(?:cancel(?:l?ed)|dropped out|pulled out)|lost (?:an? |our )(?:band|act|opener|headliner)|(?:had|have) a cancellation)\b/i;
const FILL_IN = /\b(?:(?:can|could|would) you|are you (?:available|free) to) (?:take|cover|fill|play|open|step in)\b/i;
const SLOT = /^(?:(?:the|that|this|our|an?) )?(?:(?:opening|support|headline|headlining) )?(?:slot|spot|set|show|gig|bill|night|date)\b/i;
// A venue declining new acts can still have a hold on the books.
const NEW_ACT_PASS = /\b(?:not|aren't|isn't|no longer)\s+(?:currently\s+)?(?:booking|taking|accepting)\s+(?:any\s+)?new\s+(?:acts|bands|artists)\b/i;
// The date may separate the hold from the withdrawal. Stay in one sentence
// and don't confuse a record release with releasing a hold.
const HOLD_WITHDRAWAL = /\b(?:no longer|cannot|can't|can not|won't)\s+(?:be\s+)?(?:able to\s+)?(?:hold\b|(?:offer|give|keep|extend|place|honou?r)[^.!?\n]{0,64}\bhold\b)|\b(?:withdrawn?|withdrew|released?|revoked?)\s+(?:your|the|our|that|this|a|first|second)\b[^.!?\n]{0,48}\bhold\b|\bhold\b[^.!?\n]{0,48}\b(?:withdrawn|released|revoked|no longer available)\b/i;
const OFFER_HOLD = /\b(?:can|could|might|may|would)\s+(?:(?:we|i)\s+)?(?:still\s+)?(?:(?:offer|give)\s+you|put\s+you\s+on)\s+(?:a\s+)?(?:(first|1st|second|2nd)[ -]+)?hold\b/i;
const PASS_THIS_TIME = /(?:^|[.!]\s+)(?:thanks(?:,? but)?[ ,]+)?(?:(?:we're|we are|i'm|i am) passing (?:on (?:this|it)|this time|for now)|(?:we|i)(?:'ve| have)? (?:decided to go|went) with (?:a |an )?(?:local|different|another) (?:band|act|opener)(?: this time)?|(?:that|this) (?:weekend|night|date) no longer works for (?:us|me))\s*(?:[.!]|$)/i;

function scheduleSignal(text: string, days: string[], receivedAt: Date | string) {
  if (TIME_CHANGE.test(text)) return "review";
  if (DATE_CHANGE.test(text)) {
    const proposed = NEW_PROPOSAL.exec(text)?.[1];
    if (!proposed || days.length !== 1 || campaignReplyDates(proposed, receivedAt)[0] !== days[0] ||
        DISRUPTION.test(text) || /\b(?:hold|confirmed|booked|reschedule|not|never|might|maybe|your (?:show|slot|set|gig))\b/i.test(text)) return "review";
    return "proposal";
  }
  if (!DISRUPTION.test(text)) return null;
  const vacancy = VACANCY.exec(text);
  const ask = FILL_IN.exec(text);
  const afterAsk = ask ? text.slice(ask.index + ask[0].length).trim().split(/[.!?\n]/, 1)[0] ?? "" : "";
  const directDate = /^(?:(?:on|for) )?(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,? )?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|\d)/i;
  const invited = ask && (SLOT.test(afterAsk) || (directDate.test(afterAsk) && campaignReplyDates(afterAsk, receivedAt).length === 1));
  if (vacancy && days.length === 1 && invited && !DISRUPTION.test(text.replace(VACANCY, "")) &&
    !/\b(?:not|don't|didn't|can't|won't|never|maybe|might|if|your (?:show|gig|set|slot)|off (?:the|our) bill)\b/i.test(text)) {
    return "vacancy";
  }
  return "review";
}

const DATE_INVITATION = /\b(?:can offer you|would you take)\b/i;
const NOT_BOOKING_I18N = /\b(?:n[aã]o estamos(?: a)? contrat(?:ar|ando)|no estamos contratando)\b/i;
const LATER = /\b(?:(?:try|check|reach out|circle back|ask) (?:us )?(?:again )?(?:in|next|later|after)|(?:in|for) (?:the )?(?:spring|summer|fall|autumn|new year|next year)|later (?:this|in the) year|(?:after|in) (?:feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?))\b/i;
const FORWARD_POINTER = /^(?:(?:please\s+)?see(?:\s+(?:the\s+)?(?:below|above|attached|forward(?:ed)?(?:\s+message)?))?|fyi|for your information|fw[dy]?|passing this along)[.!]*$/i;
const ASKS_LINKS = /\b(?:epk|press kit|links?|music|songs|tracks|videos?|live (?:footage|clips?)|spotify|bandcamp|youtube|instagram|socials|website|recordings?|demo|samples?|hear (?:you|some|what))\b/i;
const ASKS_DATES = /\b(?:what|which) (?:dates?|nights?|days?|weekends?)\b|\b(?:dates?|nights?) (?:are|were|do) you (?:looking|thinking|have|want)|\bwhen (?:are|were|would) you (?:looking|thinking|available|free|wanting)|\bavailability\b|\bopen dates\b/i;
const ASKS_TERMS = /\b(?:what (?:do|would) you (?:charge|need|ask|want)|(?:your|the) (?:fee|rate|rates|guarantee|price|asking)|how much|(?:what are|what's) your (?:terms|rates?|fee|deal)|(?:what kind of|how big a|how many (?:people|fans|folks|tickets)|expected|typical|your) (?:draw|crowd)|do you draw|tech rider|rider|sound (?:person|engineer|guy)|do you (?:bring|have) (?:your own )?(?:pa|sound|backline))\b/i;
const INTERESTED = /\b(?:sounds? (?:great|good|cool|awesome|fun)|(?:we'?d|we would|would) (?:love|like) to (?:have|host|book|get)|(?:we'?re|we are|i'?m|i am) interested|could be a (?:good )?fit|seem(?:s)? like a (?:good )?fit|let'?s (?:talk|chat|find a date)|happy to have you|open to (?:it|having you))\b/i;
/** A named night they already have a show, wedding, private event, or another act on is not offered. */
const NIGHT_ALREADY_HAS = /\b(?:already have (?:a |an )?(?:show|gig|wedding|private (?:event|party)|conflict)|have (?:a |an )?(?:show|gig|wedding|private (?:event|party)|conflict)|have another (?:band|act|show|gig)|another (?:band|act) (?:is |that night|on |playing))\b/i;
/** A named night that is out / a no is not an offered date. */
const NIGHT_REJECTED = /\b(?:is out|is a no)\b/i;
/** A named night they can't do / cannot do / can't make / can't play is not an offered date. */
const NIGHT_CANT_DO = /\b(?:can'?t|cannot|can not) (?:do|make|play)\b/i;
/** A named night that does not work, is taken, is booked, is full, is blocked, is unavailable, is sold out, is closed, is spoken for, is reserved (including already reserved), is tied up, is committed, is double-booked, is claimed, is occupied, is busy, is packed, is filled, is dark, is gone, is locked, is private, is blacked out, is a buyout, is rented out, is promised, is a wedding, is a corporate, is a festival, is a rental, is a party, is a benefit, or is a fundraiser is not an offered date. */
const NIGHT_UNAVAILABLE = /\b(?:doesn'?t work|does not work|won'?t work|will not work|isn'?t available|is not available|are not available|aren'?t available|not available|unavailable|is taken|already taken|already booked|is booked|are booked|is fully booked|are fully booked|is full|are full|is blocked|are blocked|(?<!(?:isn'?t|aren'?t|not)\s)sold[-\s]?out|is closed|are closed|(?<!(?:isn'?t|aren'?t|not)\s)spoken[-\s]?for|is (?:already )?reserved|are (?:already )?reserved|is (?:already )?tied[-\s]?up|are (?:already )?tied[-\s]?up|is (?:already )?committed|are (?:already )?committed(?!\s+to)|is (?:already )?double[-\s]?booked|are (?:already )?double[-\s]?booked|is (?:already )?claimed|are (?:already )?claimed|is (?:already )?occupied|are (?:already )?occupied|is (?:already )?busy|are (?:already )?busy|is (?:already )?packed|are (?:already )?packed|is (?:already )?filled|are (?:already )?filled|is (?:already )?dark|are (?:already )?dark|is (?:already )?gone|are (?:already )?gone|is (?:already )?locked(?!\s+in)|are (?:already )?locked(?!\s+in)|is (?:already )?(?:a private (?:event|party|show|gig)|private)(?!\s+for\s+(?:you|us))|are (?:already )?(?:a private (?:event|party|show|gig)|private)(?!\s+for\s+(?:you|us))|is (?:already )?(?:blacked[-\s]?out|a blackout)|are (?:already )?(?:blacked[-\s]?out|a blackout)|is (?:already )?(?:a buy[-\s]?out(?:\s+(?:night|event|show|gig))?|bought[-\s]?out)(?!\s+for\s+(?:you|us))|are (?:already )?(?:buy[-\s]?outs?|a buy[-\s]?out(?:\s+(?:night|event|show|gig))?|bought[-\s]?out)(?!\s+for\s+(?:you|us))|is (?:already )?(?:a )?rented[-\s]?out(?:\s+(?:night|event|show|gig))?(?!\s+for\s+(?:you|us))|are (?:already )?(?:a )?rented[-\s]?out(?:\s+(?:night|event|show|gig))?(?!\s+for\s+(?:you|us))|is (?:already )?(?:a )?promised(?:\s+(?:night|event|show|gig))?(?!\s+for\s+(?:you|us))|are (?:already )?(?:a )?promised(?:\s+(?:night|event|show|gig))?(?!\s+for\s+(?:you|us))|is (?:already )?(?:a )?wedding(?:\s+(?:night|event|party|show|gig))?(?!\s+for\s+(?:you|us))|are (?:already )?(?:a )?weddings?(?:\s+(?:night|event|party|show|gig))?(?!\s+for\s+(?:you|us))|is (?:already )?(?:a )?corporate(?:\s+(?:night|event|party|show|gig))?(?!\s+for\s+(?:you|us))|are (?:already )?(?:a )?corporate(?:s)?(?:\s+(?:nights?|events?|parties|shows?|gigs?))?(?!\s+for\s+(?:you|us))|is (?:already )?(?:a )?festival(?:\s+(?:night|event|party|show|gig))?(?!\s+for\s+(?:you|us))|are (?:already )?(?:a )?festivals?(?:\s+(?:night|event|party|show|gig))?(?!\s+for\s+(?:you|us))|is (?:already )?(?:a )?rental(?:\s+(?:night|event|party|show|gig))?(?!\s+for\s+(?:you|us))|are (?:already )?(?:a )?rentals?(?:\s+(?:night|event|party|show|gig))?(?!\s+for\s+(?:you|us))|is (?:already )?(?:a )?part(?:y|ies)(?:\s+(?:night|event|show|gig))?(?!\s+for\s+(?:you|us))|are (?:already )?(?:a )?part(?:y|ies)(?:\s+(?:nights?|events?|shows?|gigs?))?(?!\s+for\s+(?:you|us))|is (?:already )?(?:a )?benefit(?:\s+(?:night|event|party|show|gig))?(?!\s+for\s+(?:you|us))|are (?:already )?(?:a )?benefits?(?:\s+(?:night|event|party|show|gig))?(?!\s+for\s+(?:you|us))|is (?:already )?(?:a )?fundraiser(?:\s+(?:night|event|party|show|gig))?(?!\s+for\s+(?:you|us))|are (?:already )?(?:a )?fundraisers?(?:\s+(?:night|event|party|show|gig))?(?!\s+for\s+(?:you|us)))\b/i;
/** A named night that only might work, is a maybe, or still needs a check is not an offered date. */
const NIGHT_TENTATIVE = /\b(?:maybe|possibly|tentativ(?:e|ely)|(?:might|may|could) work|might be (?:open|available|free)|may be (?:open|available|free)|could be (?:open|available|free)|let me (?:check|see|look)|i(?:'ll| will) (?:check|see|look)|i need to (?:check|see|look)|have to (?:check|see|look)|(?:we |i )?(?:might|may) have)\b/i;
const HOLD_POSITION = /\b(first|1st|second|2nd)[ -]+hold\b/i;
const VENUE_HOLD = /\b(?:held(?=\s+for\b|\s*(?:[.!?,;]|$))|holding\b.{0,60}\bfor|on[- ]hold|(?:a|the|your) hold (?:for|with|on)|pencill?ed(?:\s+\S+)?\s+in|tentatively booked)\b/i;
const HOLD_CHALLENGE = /\bchalleng(?:e|ed|es|ing)\b/i;
const HELD_ELSEWHERE = /\b(?:another|someone else|a different|other)\b/i;
const ALREADY_BOOKED = /(?<!\bnot\s)\balready booked\b/i;
const PROPOSED_HOLD = /\b(?:(?:can|could|might|may|would|will) (?:still )?(?:be|give|get|have|hold|put|move|offer|pencil|challenge)|we'll|i'll|want to|if we|if you)\b/i;
const DENIED_HOLD = /\b(?:not|never|no longer|didn't|haven't|don't|isn't|aren't)\b/i;
const SCHEDULED_HOLD_RECIPIENT = /\b(?:(?:for|with) (?:you|your (?:band|act))|(?:you|your (?:band|act)) (?:have|has|got|hold|are on)|you(?:'re| are) (?:pencill?ed in|tentatively booked|on)|(?:pencill?ed|put) you in|(?:have|got|put) you (?:on|down for)|hold is yours|your (?:first |1st |second |2nd )?hold)\b/i;

const LABEL: Record<CampaignReplyKind, string> = {
  said_yes: "Said yes", offered_date: "Offered a date", offer: "Made an offer", interested: "Interested",
  asks_dates: "Asked which dates", asks_links: "Asked for music or a press kit", asks_terms: "Asked about pay, draw or tech",
  question: "Asked a question", not_booking: "Not booking", wrong_contact: "Points to someone else",
  opt_out: "Asked not to be contacted", out_of_office: "Out of office", auto_reply: "Automatic reply",
  bounce: "Bounced", unclear: "Unclear"
};

export function campaignReplyKindLabel(kind: CampaignReplyKind) {
  return LABEL[kind];
}

const pad = (value: number) => String(value).padStart(2, "0");
const iso = (year: number, month: number, day: number) => `${year}-${pad(month)}-${pad(day)}`;

function realDay(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** The next real date on or after the reference day, for a month and day with no year. */
function nextOccurrence(reference: Date, month: number, day: number) {
  const start = reference.getUTCFullYear();
  for (const year of [start, start + 1, start + 2, start + 3, start + 4]) {
    if (!realDay(year, month, day)) continue;
    if (Date.UTC(year, month - 1, day) >= Date.UTC(start, reference.getUTCMonth(), reference.getUTCDate())) return iso(year, month, day);
  }
  return null;
}

/** Dates named in the reply. Dates without a year are the next one after the reply arrived. */
export function campaignReplyDates(text: string, receivedAt: Date | string): string[] {
  const reference = new Date(receivedAt);
  if (Number.isNaN(reference.getTime())) return [];
  const found: Array<[number, string]> = [];
  const add = (index: number, year: number | null, month: number, day: number) => {
    if (month < 1 || month > 12 || day < 1 || day > 31) return;
    const value = year === null ? nextOccurrence(reference, month, day) : realDay(year, month, day) ? iso(year, month, day) : null;
    if (value) found.push([index, value]);
  };
  for (const match of text.matchAll(ISO_DATE)) add(match.index, Number(match[1]), Number(match[2]), Number(match[3]));
  for (const match of text.matchAll(NAMED_DATE)) {
    const month = MONTHS.indexOf(match[1]!.toLowerCase().slice(0, 3)) + 1;
    add(match.index, match[3] ? Number(match[3]) : null, month, Number(match[2]));
  }
  for (const match of text.matchAll(DAY_MONTH)) {
    const month = MONTH_FROM_DAY_NAME.get(foldMonth(match[2] ?? "")) ?? 0;
    if (!month) continue;
    add(match.index ?? 0, match[3] ? Number(match[3]) : null, month, Number(match[1]));
  }
  for (const match of text.matchAll(NUMERIC_DATE)) {
    const yearText = match[3];
    const year = yearText ? Number(yearText.length === 2 ? `20${yearText}` : yearText) : null;
    add(match.index, year, Number(match[1]), Number(match[2]));
  }
  return [...new Set(found.sort((a, b) => a[0] - b[0]).map(([, value]) => value))];
}

/** A named date that is only around / near / circa that day is not an offered night. */
const AROUND_WINDOW = /\b(?:around|near|circa)\s+/gi;

function aroundWindowNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  for (const match of text.matchAll(AROUND_WINDOW)) {
    const at = match.index ?? 0;
    const rest = text.slice(at + match[0].length, at + match[0].length + 40);
    const first = campaignReplyDates(rest, receivedAt)[0];
    if (!first) continue;
    // The window date must start right after the phrase, not a later named night or a clock time.
    if (/^(?:the\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\s+\d{1,2}|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})/iu.test(rest.trimStart())) {
      windowed.add(first);
    }
  }
  return windowed;
}

/** A named date that is only after / before / from / starting that day is a window, not that night. */
const DATE_BOUND_WINDOW = /\b(?:after|before|from|starting)\s+/gi;

function dateBoundWindowNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  for (const match of text.matchAll(DATE_BOUND_WINDOW)) {
    const at = match.index ?? 0;
    const rest = text.slice(at + match[0].length, at + match[0].length + 40);
    const first = campaignReplyDates(rest, receivedAt)[0];
    if (!first) continue;
    // The window date must start right after the phrase, not a later named night or a clock time.
    if (/^(?:the\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\s+\d{1,2}|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})/iu.test(rest.trimStart())) {
      windowed.add(first);
    }
  }
  return windowed;
}

/** A named date that is only until / till / through that day is a window, not that night. */
const UNTIL_THROUGH_WINDOW = /\b(?:until|till|through|thru)\s+/gi;

function untilThroughWindowNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  for (const match of text.matchAll(UNTIL_THROUGH_WINDOW)) {
    const at = match.index ?? 0;
    const rest = text.slice(at + match[0].length, at + match[0].length + 40);
    const first = campaignReplyDates(rest, receivedAt)[0];
    if (!first) continue;
    // The window date must start right after the phrase, not a later named night or a clock time.
    if (/^(?:the\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\s+\d{1,2}|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})/iu.test(rest.trimStart())) {
      windowed.add(first);
    }
  }
  return windowed;
}

/** A named date that is only between two named days is a window, not those nights. */
const BETWEEN_WINDOW = /\bbetween\s+/gi;
const BETWEEN_DATE_START = /^(?:the\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\s+\d{1,2}|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})/iu;

function betweenWindowNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  for (const match of text.matchAll(BETWEEN_WINDOW)) {
    const at = match.index ?? 0;
    const rest = text.slice(at + match[0].length).trimStart();
    const firstToken = BETWEEN_DATE_START.exec(rest)?.[0];
    if (!firstToken) continue;
    const first = campaignReplyDates(firstToken, receivedAt)[0];
    if (!first) continue;
    const afterFirst = rest.slice(firstToken.length);
    const andMatch = /^\s*(?:and|&)\s+/i.exec(afterFirst);
    if (!andMatch) continue;
    const afterAnd = afterFirst.slice(andMatch[0].length);
    const secondToken = BETWEEN_DATE_START.exec(afterAnd)?.[0];
    if (!secondToken) continue;
    const second = campaignReplyDates(secondToken, receivedAt)[0];
    if (!second) continue;
    windowed.add(first);
    windowed.add(second);
  }
  return windowed;
}

/** A named date that is only from one named day to another is a window, not those nights. */
const FROM_TO_WINDOW = /\bfrom\s+/gi;
const FROM_TO_DATE_START = /^(?:the\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\s+\d{1,2}|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})/iu;

function fromToWindowNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  for (const match of text.matchAll(FROM_TO_WINDOW)) {
    const at = match.index ?? 0;
    const rest = text.slice(at + match[0].length).trimStart();
    const firstToken = FROM_TO_DATE_START.exec(rest)?.[0];
    if (!firstToken) continue;
    const first = campaignReplyDates(firstToken, receivedAt)[0];
    if (!first) continue;
    const afterFirst = rest.slice(firstToken.length);
    const toMatch = /^\s+to\s+/i.exec(afterFirst);
    if (!toMatch) continue;
    const afterTo = afterFirst.slice(toMatch[0].length);
    const secondToken = FROM_TO_DATE_START.exec(afterTo)?.[0];
    if (!secondToken) continue;
    const second = campaignReplyDates(secondToken, receivedAt)[0];
    if (!second) continue;
    windowed.add(first);
    windowed.add(second);
  }
  return windowed;
}

/** A named date range written as one named day until / till another is a window, not those nights. */
const UNTIL_RANGE_START = /^(?:the\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\s+\d{1,2}|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})/iu;

function untilRangeNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  const tokens: Array<{ index: number; token: string }> = [];
  for (const pattern of [ISO_DATE, NAMED_DATE, DAY_MONTH, NUMERIC_DATE]) {
    for (const match of text.matchAll(pattern)) tokens.push({ index: match.index ?? 0, token: match[0] });
  }
  for (const { index, token } of tokens) {
    const after = text.slice(index + token.length);
    const until = /^\s+(?:until|till)\s+/i.exec(after);
    if (!until) continue;
    const rest = after.slice(until[0].length);
    const secondToken = UNTIL_RANGE_START.exec(rest)?.[0];
    if (!secondToken) continue;
    const first = campaignReplyDates(token, receivedAt)[0];
    const second = campaignReplyDates(secondToken, receivedAt)[0];
    if (!first || !second) continue;
    windowed.add(first);
    windowed.add(second);
  }
  return windowed;
}

/** A named date that is only the week of / weekend of / week starting that day is not an offered night. */
const WEEK_WINDOW = /\b(?:the\s+)?(?:week(?:end)?\s+(?:of|starting))\s+/gi;

function weekWindowNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  for (const match of text.matchAll(WEEK_WINDOW)) {
    const at = match.index ?? 0;
    const rest = text.slice(at + match[0].length, at + match[0].length + 40);
    const first = campaignReplyDates(rest, receivedAt)[0];
    if (!first) continue;
    // The window date must start right after the phrase, not a later named night.
    if (/^(?:the\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\s+\d{1,2}|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})/iu.test(rest.trimStart())) {
      windowed.add(first);
    }
  }
  return windowed;
}

/** A named date range written as one named day to another is a window, not those nights. */
const DAY_TO_DAY_START = /^(?:the\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\s+\d{1,2}|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})/iu;

function dayToDayWindowNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  const tokens: Array<{ index: number; token: string }> = [];
  for (const pattern of [ISO_DATE, NAMED_DATE, DAY_MONTH, NUMERIC_DATE]) {
    for (const match of text.matchAll(pattern)) tokens.push({ index: match.index ?? 0, token: match[0] });
  }
  for (const { index, token } of tokens) {
    const after = text.slice(index + token.length);
    const toMatch = /^\s+to\s+/i.exec(after);
    if (!toMatch) continue;
    const rest = after.slice(toMatch[0].length);
    const secondToken = DAY_TO_DAY_START.exec(rest)?.[0];
    if (!secondToken) continue;
    const first = campaignReplyDates(token, receivedAt)[0];
    const second = campaignReplyDates(secondToken, receivedAt)[0];
    if (!first || !second) continue;
    windowed.add(first);
    windowed.add(second);
  }
  return windowed;
}

/** A named date range written with a hyphen or en-dash between two named days is a window, not those nights. */
const RANGE_DATE_START = /^(?:the\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\s+\d{1,2}|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})/iu;
const RANGE_DASH = /^\s*[\u2013\u2014-]\s*/;

function hyphenRangeNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  const tokens: Array<{ index: number; token: string }> = [];
  for (const pattern of [ISO_DATE, NAMED_DATE, DAY_MONTH, NUMERIC_DATE]) {
    for (const match of text.matchAll(pattern)) tokens.push({ index: match.index ?? 0, token: match[0] });
  }
  for (const { index, token } of tokens) {
    const after = text.slice(index + token.length);
    const dash = RANGE_DASH.exec(after);
    if (!dash) continue;
    const rest = after.slice(dash[0].length);
    const secondToken = RANGE_DATE_START.exec(rest)?.[0];
    if (!secondToken) continue;
    const first = campaignReplyDates(token, receivedAt)[0];
    const second = campaignReplyDates(secondToken, receivedAt)[0];
    if (!first || !second) continue;
    windowed.add(first);
    windowed.add(second);
  }
  return windowed;
}

/** A named date range written as one named day through / thru another is a window, not those nights. */
const THROUGH_RANGE_START = /^(?:the\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\s+\d{1,2}|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})/iu;

function throughRangeNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  const tokens: Array<{ index: number; token: string }> = [];
  for (const pattern of [ISO_DATE, NAMED_DATE, DAY_MONTH, NUMERIC_DATE]) {
    for (const match of text.matchAll(pattern)) tokens.push({ index: match.index ?? 0, token: match[0] });
  }
  for (const { index, token } of tokens) {
    const after = text.slice(index + token.length);
    const through = /^\s+(?:through|thru)\s+/i.exec(after);
    if (!through) continue;
    const rest = after.slice(through[0].length);
    const secondToken = THROUGH_RANGE_START.exec(rest)?.[0];
    if (!secondToken) continue;
    const first = campaignReplyDates(token, receivedAt)[0];
    const second = campaignReplyDates(secondToken, receivedAt)[0];
    if (!first || !second) continue;
    windowed.add(first);
    windowed.add(second);
  }
  return windowed;
}

/** A named date that is only up to, by, no later than, as late as, at the latest, prior to, or that day or earlier is a window, not that night. */
const UP_TO_WINDOW = /\bup\s+to\s+|(?<!\b(?:come|stop|drop|swing|stand)\s+)\bby\s+|\b(?:no|not)\s+later\s+than\s+|\bas\s+late\s+as\s+|\bprior\s+to\s+|\bat\s+the\s+latest\s+/gi;
const DATE_THEN_AT_LATEST = /(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\.?\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})\s+at\s+the\s+latest\b(?!\s*(?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)))/gi;
const DATE_THEN_OR_EARLIER = /(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\.?\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})\s+or\s+(?:earlier|before|sooner)\b(?!\s*(?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)))/gi;

function upToWindowNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  for (const match of text.matchAll(UP_TO_WINDOW)) {
    const at = match.index ?? 0;
    const rest = text.slice(at + match[0].length, at + match[0].length + 40);
    const first = campaignReplyDates(rest, receivedAt)[0];
    if (!first) continue;
    // The window date must start right after the phrase, not a later named night or a clock time.
    if (/^(?:the\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|[A-Za-zÀ-ÿ.]{3,}\s+\d{1,2}|\d{1,2}(?:\.|\s+)[A-Za-zÀ-ÿ.]{3,})/iu.test(rest.trimStart())) {
      windowed.add(first);
    }
  }
  for (const match of text.matchAll(DATE_THEN_AT_LATEST)) {
    const first = campaignReplyDates(match[0], receivedAt)[0];
    if (first) windowed.add(first);
  }
  for (const match of text.matchAll(DATE_THEN_OR_EARLIER)) {
    const first = campaignReplyDates(match[0], receivedAt)[0];
    if (first) windowed.add(first);
  }
  return windowed;
}

function bookingClauses(text: string) {
  return text
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+|;\s*/))
    .flatMap((part) => part.split(/\s*(?:,\s+|\s+)(?:but|however|instead)\b\s*/i))
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Named nights they already have a show / wedding / private event / another act on. */
function occupiedNamedDates(text: string, receivedAt: Date | string) {
  const taken = new Set<string>();
  for (const clause of bookingClauses(text)) {
    if (!NIGHT_ALREADY_HAS.test(clause)) continue;
    if (/\b(?:don'?t|do not|doesn'?t|does not)\b/i.test(clause)) continue;
    for (const day of campaignReplyDates(clause, receivedAt)) taken.add(day);
  }
  return taken;
}

/** Named nights marked out / a no in their own clause. */
function rejectedNamedDates(text: string, receivedAt: Date | string) {
  const rejected = new Set<string>();
  for (const clause of bookingClauses(text)) {
    if (!NIGHT_REJECTED.test(clause)) continue;
    for (const day of campaignReplyDates(clause, receivedAt)) rejected.add(day);
  }
  return rejected;
}

/** Named nights they can't do / can't make / can't play in their own clause. */
function cantDoNamedDates(text: string, receivedAt: Date | string) {
  const rejected = new Set<string>();
  for (const clause of bookingClauses(text)) {
    if (!NIGHT_CANT_DO.test(clause)) continue;
    for (const day of campaignReplyDates(clause, receivedAt)) rejected.add(day);
  }
  return rejected;
}

/** Named nights marked taken / not available / unavailable / sold out / closed / spoken for / reserved / already reserved / tied up / committed / double-booked / claimed / occupied / busy / packed / filled / dark / gone / locked / held / on hold / private / blacked out / a buyout / rented out / promised / a wedding / a corporate / a festival / a rental / a party / a benefit / a fundraiser / does not work in their own clause. */
function unavailableNamedDates(clauses: string[], receivedAt: Date | string) {
  const taken = new Set<string>();
  for (const clause of clauses) {
    if (!NIGHT_UNAVAILABLE.test(clause)) continue;
    for (const day of campaignReplyDates(clause, receivedAt)) taken.add(day);
  }
  return taken;
}

/** Match the addressed band by name when the venue uses it in place of "you". */
function namedHoldRecipient(clause: string, bandName?: string | null) {
  const name = bandName?.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Boolean(name && new RegExp(String.raw`(?:\b(?:for|with) ${name}(?![\w-])|(?<![\w-])${name} (?:has|holds|is on)\b)`, "i").test(clause));
}

function availabilityClauses(text: string, receivedAt: Date | string) {
  const parts = bookingClauses(text).flatMap((clause) => clause.split(
    /(?:,\s*|\band\s+)(?=(?:you (?:have|got)|(?:we )?can (?:offer|give you|put you)|would you take|(?:first|1st|second|2nd)[ -]+hold)\b)/i
  ));
  return parts.flatMap((part) => {
    const pieces: string[] = [];
    for (const piece of part.split(/(?:,\s*|\s+)and\s+/i)) {
      const previous = pieces.at(-1);
      if (previous) {
        const separateDate = (OFFERED_NIGHT.test(piece) || VENUE_HOLD.test(piece) || NIGHT_UNAVAILABLE.test(piece)) &&
          (VENUE_HOLD.test(previous) || HOLD_POSITION.test(previous) || NIGHT_UNAVAILABLE.test(previous)) &&
          campaignReplyDates(piece, receivedAt).length > 0;
        if (!separateDate) {
          pieces[pieces.length - 1] = `${previous} and ${piece}`;
          continue;
        }
      }
      pieces.push(piece);
    }
    return pieces;
  });
}

function holdFacts(clauses: string[], namedDays: string[], receivedAt: Date | string, bandName?: string | null) {
  const held = new Map<string, CampaignReplyHold>();
  const elsewhere = new Set<string>();
  const challenged = new Set<string>();
  const booked = new Set<string>();
  const tentativeHolds = new Set<string>();
  const competingPositions = clauses.filter((clause) => HOLD_POSITION.test(clause)).length > 1;
  for (const clause of clauses) {
    const days = campaignReplyDates(clause, receivedAt);
    const positionText = HOLD_POSITION.exec(clause)?.[1]?.toLowerCase();
    if (!days.length && namedDays.length === 1 &&
        ((competingPositions && positionText) || /\b(?:it|that (?:date|night)|your hold)\b/i.test(clause))) {
      days.push(namedDays[0]!);
    }
    if (!days.length) continue;
    if (ALREADY_BOOKED.test(clause)) for (const day of days) booked.add(day);
    const position = positionText ? (/^(?:first|1st)$/.test(positionText) ? 1 : 2) : null;
    const challenge = HOLD_CHALLENGE.test(clause);
    const hold = position !== null || VENUE_HOLD.test(clause);
    if ((!hold && !challenge) || DENIED_HOLD.test(clause)) continue;
    const forBand = SCHEDULED_HOLD_RECIPIENT.test(clause) || namedHoldRecipient(clause, bandName);
    const proposed = PROPOSED_HOLD.test(clause) || clause.endsWith("?");
    for (const date of days) {
      if (challenge && !proposed) challenged.add(date);
      if (hold && forBand && !proposed) {
        held.set(date, { date, position: position ?? held.get(date)?.position ?? null, challenged: false });
        if (/\btentatively booked\b/i.test(clause)) tentativeHolds.add(date);
      } else if (!forBand && (challenge || HELD_ELSEWHERE.test(clause) || (hold && !proposed))) {
        elsewhere.add(date);
      }
    }
  }
  for (const [date, hold] of held) {
    hold.challenged = challenged.has(date);
    elsewhere.delete(date);
  }
  return { held, elsewhere, booked, tentativeHolds };
}

/** Named nights marked only as a maybe / still-to-check in their own clause. */
function tentativeNamedDates(text: string, receivedAt: Date | string) {
  const maybe = new Set<string>();
  for (const clause of bookingClauses(text)) {
    if (!NIGHT_TENTATIVE.test(clause)) continue;
    for (const day of campaignReplyDates(clause, receivedAt)) maybe.add(day);
  }
  return maybe;
}

/** A named date that is only that day or so / -ish / thereabouts is not an offered night. */
const OR_SO_AFTER = /^(?:\s*(?:-?\s*ish\b|or\s+so\b|or\s+thereabouts\b))/i;

function orSoNamedDates(text: string, receivedAt: Date | string) {
  const windowed = new Set<string>();
  const markIfFuzzy = (match: RegExpMatchArray) => {
    const after = text.slice((match.index ?? 0) + match[0].length);
    if (!OR_SO_AFTER.test(after)) return;
    const first = campaignReplyDates(match[0], receivedAt)[0];
    if (first) windowed.add(first);
  };
  for (const match of [...text.matchAll(NAMED_DATE)]) markIfFuzzy(match);
  for (const match of [...text.matchAll(DAY_MONTH)]) markIfFuzzy(match);
  for (const match of [...text.matchAll(NUMERIC_DATE)]) markIfFuzzy(match);
  for (const match of [...text.matchAll(ISO_DATE)]) markIfFuzzy(match);
  return windowed;
}

function campaignReplyAmount(text: string) {
  // A named fee mocked against the room (an N-cap room) with a standalone
  // "come on" / "yeah right" / "as if" is not an offer. A real guarantee
  // without that mock, including a large number, still is.
  if (ROOM_CAP.test(text) && MOCK_FEE.test(text)) return null;
  const amounts: Array<{ minor: number | null; feeForReview: string | null; paid: boolean }> = [];
  for (const match of text.matchAll(MONEY)) {
    const whole = match[1] ?? match[3];
    if (!whole) continue;
    const before = text.slice(Math.max(0, match.index - 20), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 20);
    // A price the crowd pays, not the band: "cover is $10", "$15 tickets", "$15 at the door".
    if (/\b(?:cover(?: charge)?|tickets?|admission|entry|presale|adv(?:ance)?|drinks?|beers?|parking)\b[^$\d]*$/i.test(before) ||
      /^\s*(?:cover|tickets?|admission|entry|presale|adv(?:ance)?|at the door|a ticket|per (?:person|ticket|head))\b/i.test(after)) continue;
    const near = text.slice(Math.max(0, match.index - 25), match.index + match[0].length + 25);
    const minor = Number(whole.replaceAll(",", "")) * 100 + Number(match[2] ?? match[4] ?? 0);
    const prefix = /[+−-]\s*$/.exec(before)?.[0] ?? "";
    const paid = FEE_CONTEXT.test(near);
    if (prefix || /^\$\s*[+−-]/.test(match[0]) || minor > MAX_FEE_MINOR) {
      amounts.push({ minor: null, feeForReview: clip(`${prefix}${match[0]}`, 120), paid });
    } else if (minor > 0) {
      amounts.push({ minor, feeForReview: null, paid });
    }
  }
  return amounts.find((amount) => amount.paid) ?? amounts[0] ?? null;
}

/** The payable fee in cents. Prefers pay words and skips ticket and cover prices. */
export function campaignReplyFee(text: string): number | null {
  return campaignReplyAmount(text)?.minor ?? null;
}

function firstMatchIndex(pattern: RegExp, value: string) {
  const match = pattern.exec(value);
  return match ? match.index : -1;
}

/** Own-words that only point at quoted mail, with no booking decision of their own. */
function isForwardPointer(own: string) {
  const line = own.normalize("NFKC").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
  return FORWARD_POINTER.test(line);
}

/** Among date, terms, and links asks, the first one in their own words wins. */
function firstAsk(text: string, questions: readonly string[]): CampaignReplyKind | null {
  const sendOrAsk = questions.length > 0 || /\b(?:send|share|(?:love|want|like|need) to (?:hear|see|get|check))\b/i.test(text);
  const candidates: Array<[number, CampaignReplyKind]> = [];
  const datesAt = firstMatchIndex(ASKS_DATES, text);
  if (datesAt >= 0) candidates.push([datesAt, "asks_dates"]);
  const termsAt = questions.length && ASKS_TERMS.test(text) ? firstMatchIndex(ASKS_TERMS, text) : -1;
  if (termsAt >= 0) candidates.push([termsAt, "asks_terms"]);
  const linksAt = sendOrAsk && ASKS_LINKS.test(text) ? firstMatchIndex(ASKS_LINKS, text) : -1;
  if (linksAt >= 0) candidates.push([linksAt, "asks_links"]);
  candidates.sort((a, b) => a[0] - b[0]);
  return candidates[0]?.[1] ?? null;
}

/** The text up to the quoted pitch: the venue's own words plus their signature. */
function ownPart(body: string) {
  const lines: string[] = [];
  const source = body.split(/\r?\n/);
  for (const [index, raw] of source.entries()) {
    const line = raw.trim();
    if (line.startsWith(">")) break;
    if (isQuotedReplyLine(line, source[index + 1]?.trim() ?? "")) break;
    if (/^(?:-{2,}\s*)?(?:original message|forwarded message|begin forwarded message)/i.test(line) || /^from:\s/i.test(line)) break;
    lines.push(line);
  }
  return { own: lines.join("\n"), quoted: source.slice(lines.length).join("\n") };
}

function digits(phone: string) {
  return phone.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
}

/** Who signed the reply: the name line right under a sign-off, else the From name. */
export function campaignReplySigner(body: string, fromName?: string | null): string | null {
  const lines = ownPart(body).own.split("\n").map((line) => line.trim()).filter(Boolean);
  for (const [index, line] of lines.entries()) {
    const inline = /(?:^|[.!?]\s+)(?:thanks|thank you|best|cheers|regards)\s*[,!.-]+\s*([A-Z][a-zA-Z'’-]+(?: [A-Z][a-zA-Z'’.-]*){0,2})$/i.exec(line)?.[1];
    if (inline && NAME_LINE.test(inline)) return inline;
    if (SIGN_OFF.test(line) && lines[index + 1] && NAME_LINE.test(lines[index + 1]!)) return lines[index + 1]!;
  }
  const name = fromName?.trim();
  return name && NAME_LINE.test(name) && !/\b(?:booking|bookings|info|team|events?|music|talent|office|admin)\b/i.test(name) ? name : null;
}

const clip = (text: string, size = 160) => (text.length > size ? `${text.slice(0, size - 1)}…` : text);
const dayText = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const nightText = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
const money = (minor: number) => `$${(minor / 100).toLocaleString("en-US", { minimumFractionDigits: minor % 100 ? 2 : 0 })}`;

export function campaignReplyHoldLabel({ date, position, challenged }: CampaignReplyHold) {
  const label = position === 1 ? "First hold" : position === 2 ? "Second hold" : "Hold";
  return `${label} for you on ${dayText(date)}${challenged ? " (challenged)" : ""}.`;
}

const INTENT: Record<CampaignReplyKind, CampaignReplyReadIntent> = {
  said_yes: "interested", offered_date: "interested", offer: "offer", interested: "interested", asks_dates: "interested",
  asks_links: "needs_info", asks_terms: "needs_info", question: "needs_info", not_booking: "decline", opt_out: "decline",
  wrong_contact: "unknown", out_of_office: "out_of_office", auto_reply: "out_of_office", bounce: "unknown", unclear: "unknown"
};

function nextAction(kind: CampaignReplyKind, read: Pick<CampaignReplyRead, "dates" | "holds" | "proposedDate" | "proposedFeeMinor" | "feeForReview" | "materialConditions" | "redirectEmail" | "suggestedReply" | "needsTermsReview">, later: boolean) {
  if (read.holds.some((hold) => hold.challenged)) return "Review the challenged hold with the venue. Ask who has priority and when they need an answer.";
  if (kind === "offered_date" && read.holds.length) return "The venue is holding a date for you. Check both bands' calendars and confirm when the hold expires.";
  if (read.needsTermsReview && ["interested", "asks_dates", "asks_links", "question", "unclear"].includes(kind)) {
    return "Review the pay or contract terms before replying.";
  }
  const hold = read.proposedDate?.slice(0, 10);
  const date = hold ? dayText(hold) : null;
  switch (kind) {
    case "said_yes": return `They said yes${date ? ` for ${date}` : ""}. Check both bands' calendars, then confirm date, pay, set length and load-in before anything is booked.`;
    case "offered_date": return `They offered ${date ?? "a date"}. Check both bands' calendars and the band rules, then answer.`;
    case "offer": return read.feeForReview ? "Confirm the amount with the venue before accepting or countering."
      : `They named terms${read.proposedFeeMinor !== null ? ` (${money(read.proposedFeeMinor)})` : read.materialConditions ? " (a door deal)" : ""}. Check them against the fee floor in the band rules, then accept or counter.`;
    case "interested": return read.suggestedReply ? "They're interested. An answer with open nights (checked against both bands' calendars) is ready to prepare." : "They're interested. Answer with two or three open nights.";
    case "asks_dates": return read.suggestedReply ? "They want dates. An answer with open nights (checked against both bands' calendars) is ready to prepare." : "They want dates. Answer with two or three open nights that fit the band rules.";
    case "asks_links": return read.suggestedReply ? "They asked for music or a press kit. An answer with the saved links is ready to prepare." : "They asked for music or a press kit. Add the press kit or live video link to the booking profile, then answer.";
    case "asks_terms": return "They asked about pay, draw or tech. Answer with real numbers only; nothing is filled in for you.";
    case "question": return "They asked a question. Answer it.";
    case "not_booking": return later ? "They passed for now but said to try later. Note when, and follow up then." : "They passed. Close it out; no follow-up will be suggested.";
    case "wrong_contact": return read.redirectEmail ? `They say someone else books. Add ${read.redirectEmail} as the contact, then pitch them.` : "They say someone else books. Find the right contact before pitching again.";
    case "opt_out": return "They asked not to be contacted. Do not pitch them again.";
    case "out_of_office": return "Out of office. Wait for them to get back; follow-ups still pause on this reply.";
    case "auto_reply": return "Automatic reply. Wait for a person to answer.";
    case "bounce": return "The address bounced. Find a working email, or reach them by phone or their website's booking form.";
    case "unclear": return "Read it yourself and decide what it is.";
  }
}

/** Answer a links request from saved facts only. Null when a needed link is missing. */
function linksAnswer(text: string, facts: CampaignReplyFacts) {
  const wantsVideo = /\b(?:videos?|live (?:footage|clips?)|youtube)\b/i.test(text);
  const wantsAudio = /\b(?:epk|press kit|links?|music|songs|tracks|spotify|bandcamp|recordings?|demo|samples?|hear|website|socials|instagram)\b/i.test(text);
  const lines: string[] = [];
  if (wantsAudio || !wantsVideo) {
    if (!facts.pressKitUrl) return null;
    lines.push(`Press kit and music: ${facts.pressKitUrl}`);
  }
  if (wantsVideo) {
    if (!facts.liveVideoUrl && !facts.pressKitUrl) return null;
    lines.push(facts.liveVideoUrl ? `Live video: ${facts.liveVideoUrl}` : "Live video is in the press kit above.");
  }
  return lines;
}

export function readCampaignReply(message: CampaignReplyMessage & { fromName?: string | null }, facts: CampaignReplyFacts = {}): CampaignReplyRead {
  const subject = message.subject ?? "";
  const { own, quoted } = ownPart(message.body ?? "");
  const authored = dropTakenBackClaims(authoredBody(message.body ?? "").normalize("NFKC").replace(/[‘’]/g, "'"));
  const text = authored || dropTakenBackClaims(own.normalize("NFKC").replace(/[‘’]/g, "'"));
  const evidence: string[] = [];

  const quotedPhones = new Set([...quoted.matchAll(PHONE)].map((match) => digits(match[0])));
  const phone = [...own.matchAll(PHONE)].map((match) => match[0].trim()).find((value) => !quotedPhones.has(digits(value))) ?? null;
  const from = message.fromEmail.trim().toLowerCase();
  const quotedEmails = new Set((quoted.match(EMAIL) ?? []).map((value) => value.toLowerCase()));
  const otherEmail = (own.match(EMAIL) ?? []).map((value) => value.toLowerCase()).find((value) => value !== from && !quotedEmails.has(value)) ?? null;

  const dates = campaignReplyDates(text, message.receivedAt);
  const occupiedNights = occupiedNamedDates(text, message.receivedAt);
  const maybeNights = tentativeNamedDates(text, message.receivedAt);
  const clauses = availabilityClauses(text, message.receivedAt);
  const holdRead = holdFacts(clauses, dates, message.receivedAt, facts.bandName);
  const takenNights = unavailableNamedDates(clauses, message.receivedAt);
  const aroundNights = aroundWindowNamedDates(text, message.receivedAt);
  const orSoNights = orSoNamedDates(text, message.receivedAt);
  const rejectedNights = rejectedNamedDates(text, message.receivedAt);
  const cantDoNights = cantDoNamedDates(text, message.receivedAt);
  const unavailableNights = new Set([...occupiedNights, ...takenNights, ...rejectedNights, ...cantDoNights, ...holdRead.elsewhere, ...holdRead.booked]);
  const boundNights = dateBoundWindowNamedDates(text, message.receivedAt);
  const untilNights = untilThroughWindowNamedDates(text, message.receivedAt);
  const betweenNights = betweenWindowNamedDates(text, message.receivedAt);
  const fromToNights = fromToWindowNamedDates(text, message.receivedAt);
  const upToNights = upToWindowNamedDates(text, message.receivedAt);
  const untilRangeNights = untilRangeNamedDates(text, message.receivedAt);
  const weekNights = weekWindowNamedDates(text, message.receivedAt);
  const dayToDayNights = dayToDayWindowNamedDates(text, message.receivedAt);
  const hyphenNights = hyphenRangeNamedDates(text, message.receivedAt);
  const throughNights = throughRangeNamedDates(text, message.receivedAt);
  const candidates = dates.filter((day) => !unavailableNights.has(day) && (!maybeNights.has(day) || holdRead.tentativeHolds.has(day)) && !aroundNights.has(day) && !orSoNights.has(day) && !boundNights.has(day) && !untilNights.has(day) && !betweenNights.has(day) && !fromToNights.has(day) && !upToNights.has(day) && !untilRangeNights.has(day) && !weekNights.has(day) && !dayToDayNights.has(day) && !hyphenNights.has(day) && !throughNights.has(day));
  const holds = candidates.flatMap((day) => holdRead.held.get(day) ?? []);
  const withdrawn = HOLD_WITHDRAWAL.test(text);
  const schedule = withdrawn ? "review" : scheduleSignal(text, dates, message.receivedAt);
  const newActPass = NEW_ACT_PASS.test(text);
  const passedThisTime = PASS_THIS_TIME.test(text);
  const amount = campaignReplyAmount(text);
  const fee = amount?.minor ?? null;
  const feeForReview = amount?.feeForReview ?? null;
  const door = DOOR.exec(text)?.[0]?.trim() ?? null;
  const conditions = [feeForReview && `Confirm “${feeForReview}” with the venue.`, door].filter(Boolean).join("\n");
  const hasTerms = fee !== null || feeForReview !== null || door !== null;
  const classified = classifyBookingAgentReply(subject, message.body ?? "", undefined, { checkAutomated: false });
  const takeOff = readTakeOff(message.body ?? "");
  const questions = classified.questions.slice(0, 10).map((question) => clip(question, 300));
  const contactName = campaignReplySigner(message.body ?? "", message.fromName);

  let kind: CampaignReplyKind;
  let confidence: number;
  const automated = detectAutomated({ fromEmail: message.fromEmail, subject, body: message.body ?? "", headers: message.headers });
  if (automated.kind === "bounce_hard" || automated.kind === "bounce_soft") {
    kind = "bounce"; confidence = automated.kind === "bounce_hard" ? 0.95 : 0.7;
    evidence.push(automated.kind === "bounce_hard" ? "A delivery failure says the address does not work." : "A delivery notice says the email may not have arrived.");
  } else if (automated.kind !== "human") {
    kind = automated.kind === "out_of_office" ? "out_of_office" : "auto_reply"; confidence = 0.9;
    evidence.push(kind === "out_of_office" ? "Reads as an out-of-office message." : "Marked as an automatic message.");
  } else if (quoted.trim() && isForwardPointer(own)) {
    kind = "unclear"; confidence = 0.25;
    evidence.push("Only points at quoted mail; no own booking decision.");
  } else if (takeOff === "opt_out" || (takeOff === "none" && classified.kind === "opt_out")) {
    kind = "opt_out"; confidence = 1;
    evidence.push("Asks not to be contacted.");
  } else if (classified.kind === "needs_info" && takeOff !== "none") {
    kind = "unclear"; confidence = 0.4;
    evidence.push("A removal in a question stays with a person.");
  } else if ((takeOff === "ambiguous" || takeOff === "schedule") && !(takeOff === "ambiguous" && /\b(?:just kidding|psych|jk)\b/i.test(message.body ?? "") && dates.length > 0)) {
    // A one-night removal is not interest and not a global opt-out. An unclear
    // removal is the same: a person reads it, and the sender is not blocked.
    kind = "unclear"; confidence = 0.4;
    evidence.push(takeOff === "schedule" ? "They want off one night. A person should move the date." : "Take-off wording is not a clear opt-out. A person should read it.");
  } else if (schedule === "review" || ((passedThisTime || newActPass) && (dates.length || hasTerms))) {
    kind = "unclear"; confidence = 0.4;
    evidence.push(schedule === "review" ? "The timing or status of an existing booking may have changed."
      : "A possible pass also mentions a date or payment.");
  } else if (WRONG_CONTACT.test(text)) {
    kind = "wrong_contact"; confidence = otherEmail ? 0.9 : 0.75;
    evidence.push(otherEmail ? "Says someone else handles booking and gives another address." : "Says someone else handles booking.");
  } else if (stackedNeverExcept(text) && dates.length === 0 && !hasTerms) {
    kind = "unclear"; confidence = 0.25;
    evidence.push("Stacked never and except, with no usable night or fee.");
  } else if (classified.kind === "no" || newActPass || (!dates.length && !hasTerms && passedThisTime) || NOT_BOOKING.test(text) || NOT_BOOKING_I18N.test(text)) {
    kind = "not_booking"; confidence = 0.9;
    evidence.push("Says they are not booking this.");
  } else if (CLOSED_CALENDAR.test(text) && !hasTerms && !(dates.length && (classified.kind === "offered_date" || classified.kind === "counter_offer" || classified.kind === "yes" || OFFERED_NIGHT.test(text)))) {
    kind = "not_booking"; confidence = 0.9;
    evidence.push("Says they are not booking this.");
  } else if (hasTerms) {
    kind = "offer"; confidence = 0.85;
    evidence.push(fee !== null ? `Names money: ${money(fee)}.` : feeForReview ? "Names a fee that needs review." : "Names a door deal.");
  } else if (classified.kind === "yes") {
    kind = "said_yes"; confidence = 0.9;
    evidence.push("Reads as a yes.");
  } else if (candidates.length && (schedule === "vacancy" || schedule === "proposal" || holds.length || classified.kind === "offered_date" || classified.kind === "counter_offer" || OFFERED_NIGHT.test(text) || DATE_INVITATION.test(text))) {
    kind = "offered_date"; confidence = 0.85;
    evidence.push("Names a date they could do.");
  } else if (hearsFromYouLater(text)) {
    // "love to hear from you in the spring" is a later note. It is not a music ask and not a pitch to send now.
    kind = "not_booking"; confidence = 0.8;
    evidence.push("Asks to hear from you later.");
  } else {
    const ask = firstAsk(text, questions) ?? (asksForLinks(text) ? "asks_links" : null);
    if (ask === "asks_dates") {
      kind = "asks_dates"; confidence = 0.85;
      evidence.push("Asks which dates you want.");
    } else if (ask === "asks_terms") {
      kind = "asks_terms"; confidence = 0.8;
      evidence.push("Asks about pay, draw or tech.");
    } else if (ask === "asks_links") {
      kind = "asks_links"; confidence = 0.85;
      evidence.push("Asks for music, video or a press kit.");
    } else if (INTERESTED.test(text)) {
      kind = "interested"; confidence = 0.75;
      evidence.push("Sounds interested.");
    } else if (questions.length) {
      kind = "question"; confidence = 0.7;
      evidence.push("Asks a question.");
    } else {
      kind = "unclear"; confidence = 0.25;
      evidence.push("No clear booking signal in the wording.");
    }
  }

  // Money changes a yes or a date into something a person must look at.
  if ((kind === "said_yes" || kind === "offered_date") && hasTerms) kind = "offer";
  // "Try us again in the spring": a pass for now with a date to come back. The booking moves to nurture, not closed.
  const received = new Date(message.receivedAt);
  const receivedOn = Number.isFinite(received.getTime()) ? received.toISOString().slice(0, 10) : "";
  const mixedPass = kind === "unclear" && schedule !== "review" && (passedThisTime || newActPass);
  // An offered hold is a possible date, not evidence of an existing hold.
  const proposal = (kind === "offered_date" || kind === "offer" || kind === "said_yes") && !holds.length
    ? OFFER_HOLD.exec(text) : null;
  const holdName = proposal?.[1] ? (/^(first|1st)$/i.test(proposal[1]) ? "first hold" : "second hold") : "hold";
  const needsScheduleReview = Boolean(proposal) || mixedPass || (kind === "unclear" && schedule === "review");
  const softPass = !needsScheduleReview && !passedThisTime && takeOff !== "ambiguous" && (kind === "not_booking" || ((kind === "unclear" || kind === "question") && !dates.length && !hasTerms));
  // Opt-out wins over "try again", the same classifier logged replies use.
  const repitch = kind === "opt_out" || !softPass || automated.kind !== "human" ? null : readRepitchLater(text, receivedOn);
  if (repitch && kind !== "not_booking") { kind = "not_booking"; confidence = 0.8; }
  const reviewBeforeClosing = kind === "not_booking" && !repitch && (passedThisTime || newActPass);
  const later = kind === "not_booking" && (Boolean(repitch) || LATER.test(text));
  if (later) evidence.push(repitch ? `Says to try again later (“${repitch.phrase}”).` : "Says to try again later.");
  const actionable = kind === "offered_date" || kind === "offer" || kind === "said_yes";
  const extractedFee = actionable || kind === "not_booking" || kind === "wrong_contact" ? fee : null;
  const offeredDates = actionable ? candidates : [];
  const venueHolds = actionable ? holds : [];
  if (dates.length) evidence.push(`Dates named: ${dates.slice(0, 4).map(dayText).join(", ")}.`);
  if (door) evidence.push(`Deal in their words: ${clip(door, 120)}`);
  if (contactName) evidence.push(`Signed by ${contactName}.`);

  let suggestedReply: CampaignReplyRead["suggestedReply"] = null;
  const needsTermsReview = classified.mentionsMoneyOrContract || feeForReview !== null;
  if (kind === "asks_links" && !needsTermsReview) {
    const lines = linksAnswer(text, facts);
    const signer = facts.signerName?.trim();
    // Only when the links request is the whole ask; any other question needs a person.
    const others = questions.filter((question) => !ASKS_LINKS.test(question));
    if (lines && signer && !others.length) {
      const first = contactName?.split(" ")[0];
      const original = subject.trim().replace(/^(?:(?:re|fw|fwd)\s*:\s*)+/i, "") || "Booking";
      suggestedReply = { subject: `Re: ${original}`, body: `${first ? `Hi ${first},` : "Hi,"}\n\nHere you go.\n${lines.join("\n")}\n\nThanks,\n${signer}` };
    }
  }

  if ((kind === "asks_dates" || kind === "interested") && !needsTermsReview) {
    const signer = facts.signerName?.trim();
    const nights = [...new Set(facts.openDates ?? [])].filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day)).sort().slice(0, CAMPAIGN_REPLY_MAX_OFFERED_NIGHTS);
    // Only a dates question is answered here; money, draw or tech questions need a person.
    const others = questions.filter((question) => !ASKS_DATES.test(question) && !INTERESTED.test(question));
    if (signer && nights.length >= 2 && !others.length && fee === null && !door && !ASKS_TERMS.test(text) && !ASKS_LINKS.test(text)) {
      const first = contactName?.split(" ")[0];
      const original = subject.trim().replace(/^(?:(?:re|fw|fwd)\s*:\s*)+/i, "") || "Booking";
      const named = nights.map(nightText);
      const list = named.length === 2 ? `${named[0]} or ${named[1]}` : `${named.slice(0, -1).join(", ")} or ${named.at(-1)}`;
      suggestedReply = { subject: `Re: ${original}`, body: `${first ? `Hi ${first},` : "Hi,"}\n\nThanks for getting back to me. We could do ${list}. Would any of those work?\n\nThanks,\n${signer}` };
      evidence.push(`Open nights to offer: ${named.join(", ")}.`);
    }
  }

  // The picker, the summary and the stored facts must agree. Never fall back to a mere mention.
  const holdNight = offeredDates[0];
  const decision = proposal ? "Proposed " + holdName : mixedPass ? "Possible pass with conflicting details" : needsScheduleReview ? "Possible change to an existing show" : LABEL[kind];
  const read = {
    kind, bounce: kind === "bounce" ? (automated.kind === "bounce_hard" ? "hard" as const : "soft" as const) : null,
    intent: proposal ? "unknown" as const : INTENT[kind], confidence, dates, offeredDates, holds: venueHolds,
    unavailableDates: automated.kind === "human" ? dates.filter((day) => unavailableNights.has(day)) : [],
    proposedDate: holdNight ? `${holdNight}T12:00:00.000Z` : null,
    needsScheduleReview, reviewBeforeClosing,
    proposedFeeMinor: extractedFee, proposedCurrency: extractedFee !== null ? "USD" : null,
    feeForReview: actionable ? feeForReview : null,
    materialConditions: actionable && conditions ? clip(conditions, 500) : null,
    questions, contactName, contactPhone: phone, redirectEmail: kind === "wrong_contact" ? otherEmail : null,
    suggestedReply, needsTermsReview
  };
  return {
    ...read,
    summary: `${decision}.${venueHolds.length ? ` ${venueHolds.slice(0, 4).map(campaignReplyHoldLabel).join(" ")}` : holdNight ? ` Date: ${dayText(holdNight)}.` : ""}${actionable && fee !== null ? ` Money: ${money(fee)}.` : ""}${read.redirectEmail ? " Gave another contact." : ""}`,
    recommendedNextAction: proposal
      ? "Proposed " + holdName + ". Check the calendar and ask when the hold would start and expire." +
        (hasTerms || needsTermsReview ? " Review the terms before agreeing." : "")
      : withdrawn && needsScheduleReview
      ? "Check the hold with the venue before changing the booking. Keep existing dates under review."
      : mixedPass
      ? "Read the full reply before closing the pitch or changing a booking. Check any dates and terms separately."
      : needsScheduleReview
      ? "Check which show or time changed with the venue. Review the booking and planned promotion before making changes." +
        (hasTerms || needsTermsReview ? " Verify the terms separately." : "")
      : reviewBeforeClosing ? "They passed on this pitch. Stop follow-ups and review any existing booking before closing it."
      : repitch ? repitchLaterCopy(repitch) : nextAction(kind, read, later),
    repitch,
    evidence: evidence.slice(0, 5).map((line) => clip(line, 500))
  };
}

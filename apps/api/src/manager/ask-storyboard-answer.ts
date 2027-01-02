import { festivalQuestion } from "./ask-booking-read";
import { bandWeekdays, stripDuderGreeting, pitchWindowDays, isBookingRequest, asksAboutBookingPipeline, asksAboutHolds, asksAboutMarketPitch, asksAboutNextRehearsal, asksAboutOpenTasks, asksAboutSocialStatus, asksToPublishOrSchedule, isStrictHttpsUrl, type AskStoryBoardCitation } from "@storyboard/shared";
import { z } from "zod";
import { managerAnswerClaimsUnverifiedWrite } from "./manager-write-claim";

type AskIntent =
  | { kind: "festivals"; radius:number; market:string }
  | { kind: "band_preferences" }
  | { kind: "pending"; search: string; alias?: string }
  | { kind: "pending_invites" }
  | { kind: "contact"; search: string; weekday: string | null }
  | { kind: "clarify_window" }
  | { kind: "silence"; days: number }
  | { kind: "follow_up"; search: string }
  | { kind: "booking_request" }
  | { kind: "show_campaign"; weekday: string }
  | { kind: "market_pitch" }
  | { kind: "weekend_promotion"; next: boolean }
  | { kind: "money" | "next_show_deal" | "next_show" | "missing_lyrics" | "next_rehearsal" | "open_tasks" | "booking_pipeline" | "holds" | "social_status" | "overview" };

export const ASK_EVIDENCE_LIMIT = 12;

export type AskEvidence = AskStoryBoardCitation & {
  summary: string;
  // Construct only from code-owned labels and typed fields. CRM prose stays local.
  facts: Record<string, string | number | boolean | null>;
};

const weekday = /\b(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)s?\b/i;
const unquote = (value: string) => value.trim().replace(/^["“']|["”']$/g, "");
const nextGig = /\bnext (?:confirmed )?(?:show|gig)\b/i;

function lyricDocControlChar(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

/** Inline lyrics, or an https lyric Doc. http, javascript, blanks, and credentialed URLs do not count. */
export function songHasRecordedLyrics(song: { lyrics?: string | null; lyricsUrl?: string | null }) {
  if (song.lyrics?.trim()) return true;
  const url = song.lyricsUrl;
  if (typeof url !== "string" || lyricDocControlChar(url)) return false;
  const trimmed = url.trim();
  return Boolean(trimmed) && isStrictHttpsUrl(trimmed);
}

function asksAboutNextShowDeal(value: string) {
  if (!nextGig.test(value)) return false;
  return /\b(?:payouts?|fees?|get paid|how much|what do we (?:make|get|earn))\b/i.test(value);
}

function asksAboutMissingLyrics(value: string) {
  return /\b(?:lyrics|lyric docs?)\b/i.test(value) && /\b(?:missing|need|needs|needed|without|lacking)\b/i.test(value);
}

function campaignWeekday(value: string) {
  const request = value.toLowerCase().replace(/\s+/g, " ")
    .replace(/^(?:(?:can|could|would) (?:you|we)|let's|let us) /, "")
    .replace(/^please /, "")
    .replace(/(?:, ?| )please$/, "");
  const campaign = /^(?:draft|make|create|start|build|plan|prepare|write|put together|(?:i|we)(?: need|(?:'d| would) like))(?: us| me)? (?:a |the |our )?(?:social(?: media)? |promo |promotion |marketing )?campaign (?:for|to promote) /;
  const action = campaign.exec(request) ?? /^(?:help (?:me|us) )?promote /.exec(request);
  if (!action) return null;

  // Require the whole target to be a weekday show. Leave publishing and compound requests on their existing routes.
  const target = request.slice(action[0].length).replace(/^(?:our|my|the) /, "");
  const dayFirst = /^(?:this |next )?(\w+)(?:'s)?(?: (?:show|gig|concert))?$/.exec(target);
  const showFirst = /^(?:show|gig|concert) (?:on )?(?:this |next )?(\w+)$/.exec(target);
  const day = dayFirst?.[1] ?? showFirst?.[1];
  return bandWeekdays.find(name => name.toLowerCase() === day);
}

export function askIntent(question: string): AskIntent {
  const value = stripDuderGreeting(question).replaceAll("’", "'").replace(/[?!.]+$/, "").trim();
  // Match an explicit booking verb and its direct object before searching
  // for status keywords anywhere in the request. Keep all secondary tasks
  // in the editable brief and never turn a hold or deal change into a plan.
  if (isBookingRequest(value)) return { kind: "booking_request" };
  const festival = festivalQuestion(value);
  if (festival) return festival;
  if (/^(?:(?:what|which)(?: are| is|'s)?|(?:show|list|tell)(?: me)?)(?: me)? (?:our|the|my) (?:band |duder )?(?:rules|memory rules|memory|voice|preferences|booking preferences)(?: (?:and|&) (?:band )?(?:memory|voice|preferences|rules))?(?: does duder remember)?$/i.test(value) || /^what does duder remember(?: about us)?$/i.test(value)) return { kind: "band_preferences" };
  const followUp = /^(?:please )?(?:prepare|draft|propose) (?:an? |the )?follow[- ]?up (?:for|with|to) (.+)$/i.exec(value);
  if (followUp?.[1]) return { kind: "follow_up", search: unquote(followUp[1]) };
  const showDay = campaignWeekday(value);
  if (showDay) return { kind: "show_campaign", weekday: showDay };
  if (asksToPublishOrSchedule(value)) return { kind: "social_status" };

  const weekend = /\b(?:this|next|the|our)\s+weekend\b|\bweekend (?:promo|promotion|campaign|shows?|gigs?)\b/i.exec(value);
  const promotion = /\b(?:promote|promotion|promo)\b/i.test(value) ||
    (/\bcampaign\b/i.test(value) && !/\bbooking\b/i.test(value));
  if (weekend && promotion && !/\b(?:last|past|previous) weekend\b/i.test(value)) {
    return { kind: "weekend_promotion", next: /^next\b/i.test(weekend[0]) };
  }

  const contact = /\bwho (?:books|handles booking|is the (?:booking )?contact)\b(.*?)\bat\s+(.+)$/i.exec(value);
  if (contact?.[2]) {
    const day = weekday.exec(contact[1] ?? "")?.[1];
    return { kind: "contact", search: unquote(contact[2]), weekday: day ? day[0]!.toUpperCase() + day.slice(1).toLowerCase() : null };
  }

  if (/\b(?:average|avg|typical)\b/i.test(value) && /\b(?:show|gig|settlements?|earnings?|gross|net|make)\b/i.test(value)) return { kind: "money" };
  if (asksAboutMissingLyrics(value)) return { kind: "missing_lyrics" };
  if (asksAboutNextShowDeal(value)) return { kind: "next_show_deal" };
  if (nextGig.test(value)) return { kind: "next_show" };
  // Invite and reply reads stay ahead of rehearsal and task lookups.
  if (/\b(?:pending invites|outstanding (?:band )?invites|who has(?:n't| not) accepted(?: their| an)? invite)\b/i.test(value)) return { kind: "pending_invites" };
  const waitingForReply = /^(?:who (?:hasn't|has not) (?:answered(?: us| me)?|(?:got|gotten) back to (?:us|me))|who (?:are we|am i) waiting to hear back from)(?: yet)?(?= |$)/i.exec(value);
  const reply = /\b(?:haven't|hadn't|hasn't|not|never) (?:yet )?(?:replied|responded|heard back)|\b(?:no repl(?:y|ies)|no response|unanswered|gone quiet)\b/i.exec(value);
  const stem = waitingForReply ?? reply;
  if (stem) {
    const remainder = value.slice(stem.index + stem[0].length).trim();
    const days = pitchWindowDays(remainder);
    if (days === "clarify") return { kind: "clarify_window" };
    if (days !== null) return { kind: "silence", days };
    if (reply && /\b(?:days?|weeks?|months?|years?)\b/i.test(value)) return { kind: "clarify_window" };
    if (reply || !remainder) return { kind: "silence", days: 7 };
  }
  // After money, lyrics, deal, show, invites, and replies. Writes stay overview via asksToChangeRecords.
  if (asksAboutNextRehearsal(value)) return { kind: "next_rehearsal" };
  if (asksAboutOpenTasks(value)) return { kind: "open_tasks" };
  // Booking and hold reads stay after every write guard inside their matchers.
  if (asksAboutMarketPitch(value)) return { kind: "market_pitch" };
  if (asksAboutHolds(value)) return { kind: "holds" };
  if (asksAboutBookingPipeline(value)) return { kind: "booking_pipeline" };
  if (asksAboutSocialStatus(value)) return { kind: "social_status" };
  const pending = /\bpending (?:for|in|with)\s+(.+)$/i.exec(value);
  if (pending?.[1]) {
    const search = unquote(pending[1]);
    if (/^(?:okc|oklahoma city)$/i.test(search)) return { kind: "pending", search: "Oklahoma City", alias: "OKC" };
    return { kind: "pending", search };
  }
  return { kind: "overview" };
}

const ASK_SCHEDULE_LABELS = ["Load-in", "Doors", "Set", "Curfew"] as const;
type AskScheduleLabel = (typeof ASK_SCHEDULE_LABELS)[number];

/** Next-show zone, or Central when the stored zone is missing or not a real IANA name. */
export function askShowTimeZone(timezone: string | null | undefined) {
  const zone = timezone?.trim() || "America/Chicago";
  try {
    Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return "America/Chicago";
  }
}

export function formatAskBandDate(value: Date, timezone: string | null | undefined) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: askShowTimeZone(timezone)
  }).format(value);
}

function askClock(value: Date | string | null | undefined, zone: string) {
  if (value == null || value === "") return null;
  const instant = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(instant.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone }).format(instant);
}

export function advancePacketScheduleLines(content: unknown): string[] {
  if (!content || typeof content !== "object") return [];
  const sections = (content as { sections?: unknown }).sections;
  if (!Array.isArray(sections)) return [];
  const lines: string[] = [];
  for (const section of sections) {
    if (!section || typeof section !== "object") continue;
    const sectionLines = (section as { lines?: unknown }).lines;
    if (!Array.isArray(sectionLines)) continue;
    for (const line of sectionLines) {
      if (typeof line === "string" && line.trim()) lines.push(line.trim());
    }
  }
  return lines;
}

function packetClocks(lines: readonly string[] | null | undefined) {
  const found: Partial<Record<AskScheduleLabel, string>> = {};
  for (const line of lines ?? []) {
    const match = /^(Load-in|Doors|Set|Curfew):\s+(\S.*)$/.exec(line.trim());
    if (!match?.[1] || !match[2]) continue;
    const label = match[1] as AskScheduleLabel;
    const value = match[2].trim();
    if (!value || /\b(?:undefined|null)\b/i.test(value)) continue;
    found[label] = value;
  }
  return found;
}

/** Recorded load-in, doors, set, and curfew in the show's zone. Missing times are omitted. */
export function formatAskShowSchedule(input: {
  timezone?: string | null;
  loadInAt?: Date | string | null;
  doorsAt?: Date | string | null;
  setAt?: Date | string | null;
  curfewAt?: Date | string | null;
  packetLines?: readonly string[] | null;
}) {
  const zone = askShowTimeZone(input.timezone);
  const recorded: Record<AskScheduleLabel, Date | string | null | undefined> = {
    "Load-in": input.loadInAt,
    Doors: input.doorsAt,
    Set: input.setAt,
    Curfew: input.curfewAt
  };
  const packet = packetClocks(input.packetLines);
  const parts = ASK_SCHEDULE_LABELS.flatMap((label) => {
    const clock = askClock(recorded[label], zone);
    if (clock) return [`${label} ${clock}`];
    const fromPacket = packet[label];
    return fromPacket ? [`${label} ${fromPacket}`] : [];
  });
  return parts.length ? parts.join(" · ") : null;
}

export function askEvidenceLinks(evidence: AskEvidence[]): AskStoryBoardCitation[] {
  return evidence.map(({ id, href, label }) => ({ id, href, label }));
}

export function askProviderFacts(evidence: AskEvidence[]) {
  return evidence.map(({ facts }, index) => ({ ref: `R${index + 1}`, facts }));
}

const providerAnswerSchema = z.object({
  answer: z.string().trim().min(1).max(1600),
  citations: z.array(z.string().regex(/^R[1-9]\d?$/)).min(1).max(ASK_EVIDENCE_LIMIT)
}).strict();

export function resolveAskProviderAnswer(output: unknown, evidence: AskEvidence[]) {
  const parsed = providerAnswerSchema.safeParse(output);
  if (!parsed.success) return null;
  const { answer, citations } = parsed.data;
  if (/https?:|www\.|\]\(|<\w|\b(?:file|data|javascript):/i.test(answer) || managerAnswerClaimsUnverifiedWrite(answer)) return null;
  const unique = [...new Set(citations)];
  const indices = unique.map((ref) => Number(ref.slice(1)) - 1);
  if (indices.some((index) => !evidence[index])) return null;
  const marks = [...answer.matchAll(/\[\[(R[1-9]\d?)\]\]/g)].map((match) => match[1]);
  if (marks.some((mark) => !mark || !unique.includes(mark)) || unique.some((ref) => !marks.includes(ref))) return null;
  return {
    answer: answer.replace(/\[\[(R[1-9]\d?)\]\]/g, (_, ref: string) => `[${unique.indexOf(ref) + 1}]`),
    citations: askEvidenceLinks(indices.map((index) => evidence[index]!))
  };
}

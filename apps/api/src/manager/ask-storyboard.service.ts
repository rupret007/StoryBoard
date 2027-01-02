import { AnalyticsService } from "../observability/analytics.service";
import { FestivalDiscoveryService } from "../booking/festival-discovery.service";
import { loadBandVoiceContext } from "../band-preferences/band-preferences.service";
import { opportunityDatesConflicts } from "../booking/opportunity-conflicts";
import { bookingRequestPitch, type BookingRequest, type BookingCalendar, type BookingCalendarSource } from "@storyboard/shared";
import { stripDuderGreeting, parseBookingRequest, bandDay, bandWeekdays, bandVoicePromptLines, stripDashesPreservingLinks } from "@storyboard/shared";
import { randomUUID } from "node:crypto";
import { BadRequestException, Injectable, Optional } from "@nestjs/common";
import {
  BAND_MEMBERS_HREF, asksToChangeDealOrHold, asksToPublishOrSchedule, bandToday, describeTaskDueDate, formatRecordedShowTime, holdState, outboundEmailBatchPayloadSchema,
  bandAddDays, bandInstantDay, bandShowTimeLabel, showPromotionHref, socialWeekContaining,
  readMetricoolBandRecord, scrubClipboardText, taskOverdueUtcCutoff,
  type AskStoryBoardAnswer, type AskStoryBoardProposal
} from "@storyboard/shared";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import { BookingFollowUpsService } from "../booking/booking-follow-ups.service";
import { QuietVenuesService } from "../booking/quiet-venues.service";
import type { Prisma } from "../generated/prisma/client";
import { ArtistMembershipRole, MembershipInviteStatus } from "../generated/prisma/enums";
import { deterministicShowReadiness } from "../operations/event-readiness";
import { inactivePeopleWhenNoneActive } from "../operations/inactive-people";
import { PrismaService } from "../prisma/prisma.service";
import { venueTimeZone } from "../venues/venue-contact-history";
import { ASK_EVIDENCE_LIMIT, advancePacketScheduleLines, askEvidenceLinks, askIntent, askProviderFacts, askShowTimeZone, formatAskBandDate, formatAskShowSchedule, resolveAskProviderAnswer, songHasRecordedLyrics, type AskEvidence } from "./ask-storyboard-answer";
import { presentBookingPipelineRead, presentFestivalRead, presentHoldsRead } from "./ask-booking-read";
import { presentSocialStatus } from "./ask-social-status";
import { loadSocialStatusRecords } from "./social-status.service";
import { managerQuestionContainsCredential } from "./manager-memory-capture";
import { MarketPitchDeskService } from "./market-pitch-desk.service";
import { managerQuestionAsksAboutVenuePack, managerQuestionAsksForBookingPackage } from "./manager-intelligence";
import { managerPilotQuestion } from "./manager-pilot-desk";
import { lineupNextStep } from "./manager-team-load";
import { ManagerService } from "./manager.service";

const DAY_MS = 86_400_000;
const REHEARSAL_OPEN_MS = 2 * 60 * 60 * 1000;
const LIST_LIMIT = 8;
const OPEN_TASK_LIST = 25;
const OPEN_TASK_COUNT_CAP = 500;
const OPEN_TASK_SHOWN = 5;
const SONG_LIBRARY_LIMIT = 500;
const INACTIVE_DEAL_STATUSES = new Set(["cancelled", "canceled", "declined"]);
const CONFIRMED_DEAL_STATUSES = new Set(["accepted", "completed"]);
const OPEN_STAGES = ["target", "outreach", "conversation", "offer", "hold"] as const;
const PENDING_APPROVALS = ["proposed", "pending"] as const;
const RECENT = [{ updatedAt: "desc" }, { id: "asc" }] as const;
const recordDate = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
const currencyCode = (value: string) => /^[a-z]{3}$/i.test(value) ? value.toUpperCase() : "unspecified currency";
const amount = (minor: number, currency: string) => `${currencyCode(currency)} ${(minor / 100).toFixed(2)}`;
const match = (value: string) => ({ contains: value, mode: "insensitive" as const });
const idPath = encodeURIComponent;
const bookingHref = (id: string) => `/booking?opportunity=${idPath(id)}#opportunity-${idPath(id)}`;
const showHref = (id: string) => `/operations/events/${idPath(id)}`;
const moneyHref = (kind: "deal" | "settlement", id: string) => `/operations?tab=deals#${kind}-${idPath(id)}`;
const venueHref = (id: string) => `/venues?venue=${idPath(id)}`;
const musicHref = "/operations?tab=music";

type Answer = Pick<AskStoryBoardAnswer, "marketPitch"> & { answer: string; evidence: AskEvidence[]; proposal?: AskStoryBoardProposal; useProvider?: boolean };

function evidence(id: string, label: string, href: string, summary: string, facts: AskEvidence["facts"]): AskEvidence {
  return { id, label, href, summary, facts };
}

const REHEARSAL_BIDI = new Set([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);
const REHEARSAL_EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const REHEARSAL_TOKEN = /\b(?:sk-[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|Bearer\s+\S{8,})/i;
const REHEARSAL_PHONE = /(?:\+?\d{1,3}[\s.-])?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b|\b\d{10,}\b/;

function rehearsalFieldLeaks(value: string) {
  return REHEARSAL_EMAIL.test(value) || REHEARSAL_TOKEN.test(value) || REHEARSAL_PHONE.test(value) || /mailto:|sms:/i.test(value);
}

/** Recorded rehearsal text with controls and bidi removed. Emails, phones, and tokens are omitted. */
function safeRehearsalText(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value) return null;
  // Soft hyphens, zero-width marks, and bidi overrides are deleted, not turned into spaces, before the leak check.
  const source = value.replace(/[\u00AD\u200B-\u200D\uFEFF\u2060\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "");
  let cleaned = "";
  let packed = "";
  for (const char of source) {
    const code = char.codePointAt(0) ?? 0;
    if (REHEARSAL_BIDI.has(code)) continue;
    if (code <= 31 || code === 127 || (code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      cleaned += " ";
      continue;
    }
    cleaned += char;
    packed += char;
  }
  const text = cleaned.replace(/\s+/g, " ").trim();
  if (!text || rehearsalFieldLeaks(text) || rehearsalFieldLeaks(packed)) return null;
  return text;
}

function usableTimeZone(zone: string | null | undefined): string | null {
  const trimmed = zone?.trim() ?? "";
  if (!trimmed) return null;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return trimmed;
  } catch {
    return null;
  }
}

function rehearsalInstant(value: Date | string | null | undefined): Date | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const instant = new Date(value);
  return Number.isFinite(instant.getTime()) ? instant : null;
}

/** In progress or still upcoming. An end before the start occupies two hours from the start. */
function rehearsalStillOpen(startsAt: Date | string | null | undefined, endsAt: Date | string | null | undefined, now: Date) {
  const start = rehearsalInstant(startsAt);
  if (!start) return false;
  const end = rehearsalInstant(endsAt);
  const until = end && end.getTime() >= start.getTime() ? end.getTime() : start.getTime() + REHEARSAL_OPEN_MS;
  return until >= now.getTime();
}

/** Titles and reasons with invisible characters removed before email, phone, token, and query-URL redaction. */
function scrubTaskText(value: string | null | undefined): string {
  return scrubClipboardText(value);
}

/** UTC calendar day, matching My Tasks and list_overdue_tasks. A due date later today is not overdue. */
function openTaskDueLabel(dueAt: Date | null | undefined, now: Date): string | null {
  const due = describeTaskDueDate(dueAt, now);
  if (!due) return null;
  if (due.timing === "past") return "overdue";
  if (due.timing === "today") return "today";
  return due.label;
}

function compareOpenTasks(
  left: { id: string; dueAt: Date | null; createdAt: Date },
  right: { id: string; dueAt: Date | null; createdAt: Date },
  now: Date
) {
  const rank = (row: { dueAt: Date | null }) => {
    const label = openTaskDueLabel(row.dueAt, now);
    if (label === "overdue") return 0;
    if (label) return 1;
    return 2;
  };
  const group = rank(left) - rank(right);
  if (group) return group;
  const leftDue = left.dueAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const rightDue = right.dueAt?.getTime() ?? Number.POSITIVE_INFINITY;
  if (leftDue !== rightDue) return leftDue - rightDue;
  const created = left.createdAt.getTime() - right.createdAt.getTime();
  if (created) return created;
  return left.id.localeCompare(right.id);
}

function oneLine(value: string | null | undefined, fallback: string) {
  let cleaned = "";
  const raw = value ?? "";
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index);
    cleaned += code <= 31 || code === 127 ? " " : raw.charAt(index);
  }
  const collapsed = cleaned.replace(/\s+/g, " ").trim();
  return collapsed || fallback;
}

function dealStatusLabel(status: string | null | undefined) {
  return oneLine(status, "unrecorded").replaceAll("_", " ").toLowerCase();
}

function documentLine(kind: "Agreement" | "Invoice", label: string | null | undefined, status: string | null | undefined) {
  if (!status?.trim()) return null;
  const recorded = status.trim().replaceAll("_", " ");
  const name = label?.trim();
  return name ? `${kind}: ${name} · ${recorded}` : `${kind}: ${recorded}`;
}

type LyricSong = {
  id: string;
  artistId?: string | null;
  title?: string | null;
  lyrics?: string | null;
  lyricsUrl?: string | null;
  active?: boolean;
};

function bandSetlistSongs(setlist: {
  artistId?: string | null;
  items?: {
    id: string;
    sortOrder?: number | null;
    itemType?: string | null;
    song?: LyricSong | null;
  }[] | null;
} | null | undefined, artistId: string) {
  if (!setlist || setlist.artistId !== artistId) return [];
  const items = [...(setlist.items ?? [])].sort((left, right) => (left.sortOrder ?? 0) - (right.sortOrder ?? 0) || left.id.localeCompare(right.id));
  const seen = new Set<string>();
  const songs: LyricSong[] = [];
  for (const item of items) {
    if (item.itemType === "break" || item.itemType === "note") continue;
    const song = item.song;
    if (!song || song.artistId !== artistId || seen.has(song.id)) continue;
    seen.add(song.id);
    songs.push(song);
  }
  return songs;
}

function listed(heading: string, rows: AskEvidence[], maximum = LIST_LIMIT): Answer {
  const shown = rows.slice(0, maximum);
  return {
    answer: [
      heading,
      ...shown.map((row) => `• ${row.summary}`),
      ...(rows.length > maximum ? ["Open the linked workspace for more records."] : [])
    ].join("\n"),
    evidence: shown
  };
}

@Injectable()
export class AskStoryBoardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly manager: ManagerService,
    private readonly followUps: BookingFollowUpsService,
    private readonly quietVenues: QuietVenuesService,
    @Optional() private readonly marketPitchDesk?: MarketPitchDeskService,
    @Optional() private readonly festivals?: FestivalDiscoveryService,
    @Optional() private readonly analytics?: AnalyticsService
  ) {}

  async checkCalendar(artistId: string, request: BookingRequest, now = new Date(), knownZone?: string): Promise<BookingCalendar | null | undefined> {
    const zone = knownZone ?? await venueTimeZone(this.prisma.client, artistId);
    const today = bandDay(now, zone);
    const preview = bookingRequestPitch(request, "", today, "");
    if (!preview.dates) return undefined;
    const { city, dates } = preview;
    try {
      const matches = await opportunityDatesConflicts(this.prisma.client, artistId,
        dates.map(date => ({ date, city })), now, { includeBookingSource: true });
      // Project references only. Never put titles, musician names or other bands in the plan.
      const scope = "planBand=" + encodeURIComponent(artistId);
      const nights = dates.map((date, index) => {
        const sources = new Map<string, BookingCalendarSource>();
        for (const { kind, href, booking } of matches[index]!) {
          const id = booking && encodeURIComponent(booking.id);
          const source: BookingCalendarSource = {
            kind: booking?.confirmed ? "confirmed" : kind === "show" && href === "/calendar" ? "busy" : kind,
            href: id ? "/booking?opportunity=" + id + "&" + scope + "#opportunity-" + id :
              kind === "time_off" ? "/operations?tab=events&" + scope + "#time-off" :
              href === "/calendar" ? null : href + "?" + scope
          };
          sources.set(source.kind + source.href, source);
        }
        return { date, sources: [...sources.values()] };
      });
      return { city, today, zone, nights };
    } catch {
      // A calendar outage must never look like a clear night or discard the private draft.
      return null;
    }
  }

  async ask(artistId: string, operator: RequestOperator, question: string, now = new Date()): Promise<AskStoryBoardAnswer> {
    if (managerQuestionContainsCredential(question)) {
      throw new BadRequestException("Remove credentials from your question and ask again.");
    }
    const artist = await this.prisma.client.artist.findUniqueOrThrow({ where: { id: artistId }, select: { name: true } });
    const intent = askIntent(question);
    // An opener may be the support act the user wants to recruit. Ask before searching band records.
    if (intent.kind === "clarify_window" ||
        (intent.kind === "overview" && /^(?:can we get|could we get|find us|we need) an opener\b/i.test(stripDuderGreeting(question)))) {
      await this.audit.log({
        artistId, aggregateType: "StoryBoardQuestion", aggregateId: randomUUID(), action: "manager.question_answered",
        actorOperatorId: operator.id, actorLabel: operator.email, metadata: { mode: "deterministic", intent: intent.kind === "clarify_window" ? "clarify_window" : "clarify_opener" }
      });
      if (intent.kind === "clarify_window") return {
        bandName: artist.name, mode: "deterministic", proposal: null, citations: [], unansweredDays: null,
        answer: "How old should unanswered pitches be? Choose a minimum age between 1 and 365 days, like “at least 14 days”."
      };
      return {
        bandName: artist.name, mode: "deterministic", proposal: null, citations: [],
        answer: "Do you want to open for another act or find a band to open for you? If you want to play, start with “Find us an opening slot” and include the city, nights, month and year."
      };
    }
    if (intent.kind === "booking_request") {
      const record = (outcome?: "prepared" | "failed") => {
        const actor = { id: operator.id, devBypass: operator.devBypass };
        try {
          if (outcome) this.analytics?.captureFor(actor, artistId, "booking_request_outcome", { outcome });
          else this.analytics?.captureFor(actor, artistId, "booking_request_started", {});
        } catch {
          // Private plans remain usable when analytics is unavailable.
        }
      };
      record();
      try {
        const [zone, voice] = await Promise.all([
          venueTimeZone(this.prisma.client, artistId),
          loadBandVoiceContext(this.prisma.client, artistId)
        ]);
        await this.audit.log({
          artistId, aggregateType: "StoryBoardQuestion", aggregateId: randomUUID(), action: "manager.question_answered",
          actorOperatorId: operator.id, actorLabel: operator.email, metadata: { mode: "deterministic", intent: intent.kind }
        });
        const request = parseBookingRequest(question);
        const calendar = await this.checkCalendar(artistId, request, now, zone);
        const result: AskStoryBoardAnswer = {
          bandName: artist.name, mode: "deterministic", proposal: null, citations: [],
          answer: "Check your booking plan. Nothing has been sent or booked.",
          bookingPlan: { request, ...(calendar !== undefined && { calendar }), today: bandDay(now, zone),
            signOff: voice.preferences.defaultSignOff }
        };
        record("prepared");
        return result;
      } catch (error) {
        record("failed");
        throw error;
      }
    }
    if (intent.kind === "festivals") {
      const {radius,market} = intent;
      if (!this.festivals || radius < 1 || radius > 500) throw new BadRequestException("Choose a radius from 1 to 500 miles.");
      const result = await this.festivals.search(artistId,operator,{radius,consent:false});
      return {
        bandName:artist.name, mode:"deterministic", proposal:null, answer:presentFestivalRead(result,market),
        citations:[{id:"festivals",label:"Review saved festivals in Prospects",
          href:`/booking?tab=venues&festivalRadius=${radius}#festivals`}]
      };
    }
    let read = intent.kind === "overview" || intent.kind === "next_show" || intent.kind === "next_rehearsal"
      ? await this.missingLineup(artistId, stripDuderGreeting(question))
      : null;
    if (!read) switch (intent.kind) {
      case "band_preferences": {
        const context = await loadBandVoiceContext(this.prisma.client, artistId);
        const p = context.preferences;
        const lines = [
          `Writing voice: ${p.writingVoice}`,
          p.noDashes ? "No dashes or em dashes in drafts." : "Dashes are allowed.",
          p.defaultSignOff && `Sign-off: ${p.defaultSignOff}`,
          p.thingsToAvoid && `Avoid: ${p.thingsToAvoid}`,
          p.minimumPay ? `Minimum pay: $${p.minimumPay}` : "No minimum pay set.",
          p.blackoutDays.length && `Blackout days: ${p.blackoutDays.map(d => bandWeekdays[Number(d)] ?? d).join(", ")}`,
          p.targetCities.length && `Target cities: ${p.targetCities.join(", ")}`,
          p.targetGenres.length && `Target genres: ${p.targetGenres.join(", ")}`
        ].filter(Boolean);
        lines.push("Band memory", ...context.memoryRules.map(rule => rule.text));
        if (!context.memoryRules.length) lines.push("No active rules yet.");
        read = { answer: lines.join("\n"), evidence: [evidence("band_preferences", "Settings", "/settings#band-voice", "Band voice and memory", { type: "preferences" })] };
        break;
      }
      case "pending": read = await this.pending(artistId, intent.search, intent.alias, now); break;
      case "silence": read = await this.silence(artistId, intent.days, now, operator.id); break;
      case "money": read = await this.money(artistId); break;
      case "next_show_deal": read = await this.nextShowDeal(artistId, now); break;
      case "weekend_promotion": read = await this.weekendPromotion(artistId, now, intent.next); break;
      case "next_show": read = await this.nextShow(artistId, now); break;
      case "next_rehearsal": read = await this.nextRehearsal(artistId, now); break;
      case "open_tasks": read = await this.openTasks(artistId, now); break;
      case "booking_pipeline": read = await this.bookingPipeline(artistId, now); break;
      case "holds": read = await this.bandHolds(artistId, now); break;
      case "market_pitch": read = await this.marketPitchAnswer(artistId, operator, now); break;
      case "social_status": read = await this.socialStatus(artistId, question, now); break;
      case "missing_lyrics": read = await this.missingLyrics(artistId, now); break;
      case "pending_invites": read = await this.pendingInvites(artistId, operator.id, now); break;
      case "contact": read = await this.contact(artistId, intent.search, intent.weekday); break;
      case "follow_up": read = await this.followUp(artistId, intent.search, now, operator.id); break;
      case "overview": read = await this.overview(artistId, question, now); break;
    }
    const facts = [...new Map(read.evidence.map((row) => [row.id, row])).values()].slice(0, ASK_EVIDENCE_LIMIT);
    // Band voice applies to every answer, including the deterministic fallback when no model is configured.
    const context = await loadBandVoiceContext(this.prisma.client, artistId);
    const providerContext = read.useProvider && facts.length ? context : null;
    const provider = providerContext
      ? resolveAskProviderAnswer(await this.manager.answerRecordedQuestion(artistId, question, askProviderFacts(facts), bandVoicePromptLines(context)), facts)
      : null;
    const result: AskStoryBoardAnswer = {
      ...(intent.kind === "silence" && { unansweredDays: intent.days }),
      ...(read.marketPitch && { marketPitch: read.marketPitch }),
      bandName: artist.name, answer: provider && context.preferences.noDashes ? stripDashesPreservingLinks(provider.answer) : provider?.answer ?? read.answer, citations: provider?.citations ?? askEvidenceLinks(facts),
      proposal: read.proposal ?? null, mode: provider ? "openai" : "deterministic"
    };
    const cited = result.citations.filter(item => item.href.startsWith("/approvals#approval-"));
    if (cited.length) {
      const rows = await this.prisma.client.approvalRequest.findMany({
        where: { artistId, id: { in: cited.map(item => item.id) }, status: { in: [...PENDING_APPROVALS] },
          actionType: { in: ["outbound_email_batch", "outbound_email_send_batch"] } },
        select: { id: true, revision: true, payload: true }
      });
      const single = cited.flatMap(citation => {
        const row = rows.find(item => item.id === citation.id);
        if (!row) return [];
        // Match the GET /card parse path so Ask never attaches a card the card API refuses to open.
        const parsed = outboundEmailBatchPayloadSchema.safeParse(row.payload);
        return parsed.success && parsed.data.drafts.length === 1 ? [{ approvalId: row.id, revision: row.revision }] : [];
      });
      if (single.length === 1) {
        result.approvalCard = single[0]!;
        result.approvalId = single[0]!.approvalId;
      } else if (single.length) result.approvalCards = single;
    }
    const omitText = result.approvalId || result.approvalCards || intent.kind === "follow_up" || intent.kind === "silence" || intent.kind === "contact";
    await this.audit.log({
      artistId, aggregateType: "StoryBoardQuestion", aggregateId: randomUUID(), action: "manager.question_answered",
      actorLabel: operator.email, actorOperatorId: operator.id,
      metadata: {
        ...(omitText ? {} : { question, ...(intent.kind === "band_preferences" ? {} : { answer: result.answer }) }),
        mode: result.mode, intent: intent.kind, citations: result.citations.map((row) => row.id), proposal: result.proposal?.kind ?? null
      }
    });
    return result;
  }

  private async missingLineup(artistId: string, question: string): Promise<Answer | null> {
    const packaging = managerQuestionAsksForBookingPackage(question);
    if (!packaging && managerPilotQuestion(question, true) !== "missing_lineup") return null;
    if (asksToChangeDealOrHold(question)) return null;

    // An active person sorts first. An inactive row and no row require different actions.
    const db = this.prisma.client;
    const member = await db.bandMember.findFirst({ where: { artistId }, orderBy: { active: "desc" }, select: { active: true } });
    if (member?.active) return null;
    const step = lineupNextStep(member ? 1 : 0);
    const links = [evidence("band-members", "Band profile", BAND_MEMBERS_HREF, step, { type: "lineup" })];
    if (!packaging) return { answer: step, evidence: links };

    const opportunities = await db.bookingOpportunity.findMany({
      where: { artistId, stage: { not: "closed" } }, orderBy: { updatedAt: "desc" }, take: 30,
      select: { id: true, title: true, stage: true, targetDate: true, venue: { select: { artistId: true, name: true } } }
    });
    const target = managerQuestionAsksAboutVenuePack(question, opportunities.map(row => ({
      ...row, venueName: row.venue?.artistId === artistId ? row.venue.name : null
    })));
    if (!target) return null;
    links.push(evidence(target.id, target.title, bookingHref(target.id), target.title, { type: "booking", stage: target.stage }));
    return { answer: `Booking package for ${target.title}\n${step}`, evidence: links };
  }

  private opportunities(artistId: string, search?: string, alias?: string, holdsOnly = false) {
    const terms = [search, alias].filter((value): value is string => Boolean(value));
    return this.prisma.client.bookingOpportunity.findMany({
      where: {
        artistId, stage: { in: holdsOnly ? ["hold"] : [...OPEN_STAGES] },
        ...(terms.length ? { OR: terms.flatMap((term) => [
          { title: match(term) }, { marketNotes: match(term) }, { venue: { artistId, OR: [{ name: match(term) }, { city: match(term) }] } }
        ]) } : {})
      },
      select: {
        id: true, title: true, stage: true, targetDate: true, holdExpiresOn: true,
        venue: { select: { artistId: true, name: true, city: true } },
        approvals: { where: { artistId, status: { in: [...PENDING_APPROVALS] } }, orderBy: [...RECENT], take: 1, select: { id: true, title: true, status: true, actionType: true } },
        bookingReplies: { where: { artistId, processingStatus: { not: "archived" } }, orderBy: [{ receivedAt: "desc" }, { id: "asc" }], take: 1, select: { id: true, intent: true, receivedAt: true, subject: true } }
      },
      orderBy: [...RECENT], take: LIST_LIMIT + 1
    });
  }

  private bookingEvidence(artistId: string, bookings: Awaited<ReturnType<AskStoryBoardService["opportunities"]>>, today: string) {
    return bookings.map((row) => {
      const venue = row.venue?.artistId === artistId ? row.venue : null;
      const date = recordDate(row.targetDate);
      const expiresOn = recordDate(row.holdExpiresOn);
      const hold = row.stage === "hold" ? holdState(expiresOn, today) : null;
      const holdLabel = hold === "no_expiry" ? "no hold expiry recorded" : hold ? `${hold} hold${expiresOn ? ` through ${expiresOn}` : ""}` : "";
      const detail = [row.stage, venue?.name, venue?.city, date, holdLabel,
        row.approvals.length ? "approval waiting" : null,
        row.bookingReplies[0] ? `reply recorded ${recordDate(row.bookingReplies[0].receivedAt)}` : null
      ].filter(Boolean).join(" · ");
      return evidence(row.id, row.title, bookingHref(row.id), `${row.title} - ${detail}`, {
        type: "booking", stage: row.stage, date, hold, holdExpiresOn: expiresOn, approvalWaiting: row.approvals.length > 0, hasReply: row.bookingReplies.length > 0
      });
    });
  }

  private async socialStatus(artistId: string, question: string, now: Date): Promise<Answer> {
    const records = await loadSocialStatusRecords(this.prisma.client, artistId);
    const artist = this.prisma.client.artist?.findUnique
      ? await this.prisma.client.artist.findUnique({ where: { id: artistId }, select: { socialMetadata: true } })
      : null;
    const read = presentSocialStatus({
      artistId,
      now,
      publishRequest: asksToPublishOrSchedule(stripDuderGreeting(question)),
      ...records,
      metricool: readMetricoolBandRecord(artist?.socialMetadata)
    });
    return { answer: read.answer, evidence: read.evidence };
  }

  private async marketPitchAnswer(artistId: string, operator: RequestOperator, now: Date): Promise<Answer> {
    if (!this.marketPitchDesk) throw new BadRequestException("The market pitch list is unavailable.");
    const desk = await this.marketPitchDesk.read(artistId, operator.id, now);
    return {
      answer: desk.brief,
      marketPitch: { city: desk.scope.market.city, state: desk.state, stateDetail: desk.stateDetail, venues: desk.venues, incomplete: desk.incomplete },
      evidence: desk.venues.slice(0, ASK_EVIDENCE_LIMIT).map((row) => evidence(
        row.recordId, row.venueName, row.href, `${row.venueName} - ${row.action}`,
        { type: "market_pitch", bucket: row.bucket, evidence: row.evidenceKind }
      ))
    };
  }

  private async pending(artistId: string, search: string, alias: string | undefined, now: Date): Promise<Answer> {
    if (!search) return { answer: "Enter a city or venue to check for open bookings.", evidence: [] };
    const [bookings, zone] = await Promise.all([this.opportunities(artistId, search, alias), venueTimeZone(this.prisma.client, artistId)]);
    const rows = this.bookingEvidence(artistId, bookings, bandToday(now, zone));
    if (!rows.length) return { answer: `No open bookings match ${search} in this band.`, evidence: [] };
    const result = listed(`Open bookings for ${search}`, rows);
    for (const booking of bookings.slice(0, LIST_LIMIT)) {
      for (const reply of booking.bookingReplies) result.evidence.push(this.replyEvidence(reply));
      for (const approval of booking.approvals) result.evidence.push(this.approvalEvidence(approval));
    }
    return result;
  }

  private pitchEvidence(row: { recipientId: string; campaignName: string; prospectName: string; sentAt: Date; notice: string | null }, now: Date) {
    const days = Math.floor((now.getTime() - row.sentAt.getTime()) / DAY_MS);
    const date = recordDate(row.sentAt);
    const label = `${row.prospectName} · ${row.campaignName} · ${date} UTC`;
    return evidence(row.recipientId, label, `/booking?tab=campaigns#campaign-recipient-${idPath(row.recipientId)}`,
      `${label} · sent ${days} day${days === 1 ? "" : "s"} ago${row.notice ? " · " + row.notice : ""}`, { type: "campaign_pitch", daysSinceSend: days });
  }

  private async silence(artistId: string, days: number, now: Date, operatorId: string): Promise<Answer> {
    const cutoff = new Date(now.getTime() - days * DAY_MS);
    const { pitches, limited } = await this.followUps.askPitches(artistId, now, operatorId, { cutoff });
    const rows = pitches.sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime()).map(row => this.pitchEvidence(row, now));
    const heading = rows.length ? "No reply recorded in BandDuder. Check the original mailbox before following up."
      : `No verified open pitches found at least ${days} day${days === 1 ? "" : "s"} old. Check the original mailbox for replies.`;
    return listed(heading + (limited ? " Only part of the history could be checked." : ""), rows);
  }

  private async money(artistId: string): Promise<Answer> {
    const where = { artistId, status: "finalized", event: { artistId, type: "gig", status: { not: "cancelled" } } } satisfies Prisma.SettlementWhereInput;
    const [totals, records] = await Promise.all([
      this.prisma.client.settlement.groupBy({ where, by: ["currency"], _avg: { netMinor: true, grossMinor: true }, _count: { id: true }, orderBy: { currency: "asc" } }),
      this.prisma.client.settlement.findMany({
        where, select: { id: true, currency: true, grossMinor: true, netMinor: true, event: { select: { title: true } } },
        orderBy: [{ finalizedAt: "desc" }, { id: "asc" }], take: LIST_LIMIT
      })
    ]);
    if (!totals.length) return { answer: "There are no finalized show settlements to calculate an average.", evidence: [] };
    const lines = totals.map((row) => {
      const netAverage = amount(Math.round(row._avg.netMinor ?? 0), row.currency);
      const grossAverage = amount(Math.round(row._avg.grossMinor ?? 0), row.currency);
      return `• ${netAverage} net and ${grossAverage} gross per show across ${row._count.id} finalized settlement${row._count.id === 1 ? "" : "s"}.`;
    });
    const count = totals.reduce((total, row) => total + row._count.id, 0);
    return {
      answer: ["Average per show from finalized settlements", ...lines, ...(count > records.length ? [`The links show the ${records.length} most recent settlements.`] : [])].join("\n"),
      evidence: records.map((row) => evidence(row.id, `Settlement for ${row.event.title}`, moneyHref("settlement", row.id), row.event.title,
        { type: "settlement", grossMinor: row.grossMinor, netMinor: row.netMinor, currency: currencyCode(row.currency) }))
    };
  }

  private async weekendPromotion(artistId: string, now: Date, next: boolean): Promise<Answer> {
    const zone = await venueTimeZone(this.prisma.client, artistId);
    const { weekEnd } = socialWeekContaining(bandDay(now, zone));
    const sunday = bandAddDays(weekEnd, next ? 7 : 0);
    const saturday = bandAddDays(sunday, -1);
    // Allow for UTC offsets on both sides, then check each venue’s calendar day.
    const shows = await this.prisma.client.bandEvent.findMany({
      where: {
        artistId, type: "gig", status: "confirmed",
        startsAt: {
          gte: new Date(Math.max(now.getTime(), Date.parse(saturday) - DAY_MS)),
          lt: new Date(Date.parse(sunday) + 2 * DAY_MS)
        }
      },
      select: { id: true, title: true, startsAt: true, timezone: true },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }]
    });
    const choices = shows.flatMap(show => {
      if (!show.startsAt) return [];
      const day = bandInstantDay(show.startsAt, zone, show.timezone);
      if (day !== saturday && day !== sunday) return [];
      const label = `${show.title} · ${bandShowTimeLabel(show.startsAt, show.timezone, zone)}`;
      return [evidence(show.id, label, showPromotionHref(show.id), label, { type: "show", day })];
    });
    return {
      answer: choices.length ? "Which show would you like to promote?"
        : "No upcoming confirmed shows for that weekend. Check the dates and show status in Shows.",
      evidence: choices
    };
  }

  private nextConfirmedShow(artistId: string, now: Date) {
    return this.prisma.client.bandEvent.findFirst({
      where: { artistId, type: "gig", status: "confirmed", startsAt: { gte: now } },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      include: {
        venue: { select: { id: true, artistId: true, name: true } },
        contact: { select: { id: true, artistId: true } },
        participants: { where: { bandMember: { artistId } } },
        tasks: { where: { artistId }, orderBy: [{ dueAt: "asc" }, { id: "asc" }] },
        setlist: {
          include: {
            items: {
              orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
              select: {
                id: true, sortOrder: true, itemType: true, label: true,
                song: {
                  where: { artistId },
                  select: { artistId: true, id: true, title: true, durationSeconds: true, lyrics: true, lyricsUrl: true }
                }
              }
            }
          }
        },
        deals: { where: { artistId }, include: { agreements: { where: { artistId } }, invoices: { where: { artistId } } } },
        invoices: { where: { artistId } },
        advancePacket: { select: { artistId: true, id: true, status: true, content: true } }
      }
    });
  }

  private async nextShow(artistId: string, now: Date): Promise<Answer> {
    const db = this.prisma.client;
    const [event, members] = await Promise.all([
      this.nextConfirmedShow(artistId, now),
      db.bandMember.findMany({ where: { artistId, active: true }, select: { id: true } })
    ]);
    if (!event) return { answer: "No upcoming confirmed show with a recorded start is on this band’s calendar.", evidence: [] };
    const venue = event.venue?.artistId === artistId ? event.venue : null;
    const setlist = event.setlist?.artistId === artistId ? {
      id: event.setlist.id,
      items: event.setlist.items.map((item) => ({ ...item, song: item.song?.artistId === artistId ? item.song : null }))
    } : null;
    const readiness = deterministicShowReadiness({
      ...event, venueId: venue?.id ?? null,
      contactId: event.contact?.artistId === artistId ? event.contact.id : null, setlist
    }, members, now, await inactivePeopleWhenNoneActive(db, artistId, members.length));
    const packet = event.advancePacket?.artistId === artistId ? event.advancePacket : null;
    const tasks = event.tasks.filter((task) => task.status !== "done");
    const shownTasks = tasks.slice(0, 3);
    const heading = `Next confirmed show: ${event.title} · ${formatRecordedShowTime(event.startsAt?.toISOString(), event.timezone)}${venue?.name ? ` · ${venue.name}` : ""}.`;
    const schedule = formatAskShowSchedule({
      timezone: event.timezone,
      loadInAt: event.loadInAt,
      doorsAt: event.doorsAt,
      setAt: event.setAt,
      curfewAt: event.curfewAt,
      packetLines: packet ? advancePacketScheduleLines(packet.content) : []
    });
    return {
      answer: [
        heading,
        ...(schedule ? [schedule] : []),
        packet ? `Advance packet: ${packet.status}.` : "No advance packet is recorded.",
        ...(readiness.gaps.length ? readiness.gaps.map((gap) => `• ${gap.title}. ${gap.detail}`) : ["The recorded readiness check shows no gaps."]),
        ...shownTasks.map((task) => `• Open task: ${task.title}`),
        ...(tasks.length > shownTasks.length ? [`${tasks.length - shownTasks.length} more tasks are open on the show.`] : [])
      ].join("\n"),
      evidence: [
        evidence(event.id, event.title, showHref(event.id), heading, { type: "show", status: event.status }),
        ...(packet ? [evidence(packet.id, "Show advance packet", showHref(event.id), packet.status, { type: "advance", status: packet.status })] : []),
        ...shownTasks.map((task) => this.taskEvidence(task)),
        ...event.deals.filter((deal) => readiness.evidenceIds.includes(deal.id)).map((deal) => this.dealEvidence(deal))
      ]
    };
  }

  private async nextRehearsal(artistId: string, now: Date): Promise<Answer> {
    const recentStart = new Date(now.getTime() - REHEARSAL_OPEN_MS);
    const [rows, settings] = await Promise.all([
      this.prisma.client.bandEvent.findMany({
        where: {
          artistId,
          type: "rehearsal",
          status: { notIn: ["cancelled", "completed"] },
          startsAt: { not: null },
          OR: [
            { endsAt: { gte: now } },
            { startsAt: { gte: recentStart } }
          ]
        },
        select: {
          id: true, artistId: true, type: true, status: true, title: true,
          startsAt: true, endsAt: true, timezone: true, locationName: true
        },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        take: 50
      }),
      this.prisma.client.managerSettings.findUnique({ where: { artistId }, select: { artistId: true, timezone: true } })
    ]);
    const bandZone = settings?.artistId === artistId ? settings.timezone : null;
    const event = rows
      .filter((row) => row.artistId === artistId && row.type === "rehearsal" && row.status !== "cancelled" && row.status !== "completed" && rehearsalStillOpen(row.startsAt, row.endsAt, now))
      .sort((left, right) => {
        const start = (rehearsalInstant(left.startsAt)?.getTime() ?? 0) - (rehearsalInstant(right.startsAt)?.getTime() ?? 0);
        return start || left.id.localeCompare(right.id);
      })[0];
    const rehearsals = evidence("rehearsals", "Rehearsals", "/rehearsals", "Rehearsals", { type: "rehearsal" });
    if (!event?.startsAt) {
      return {
        answer: "No upcoming rehearsal is scheduled for this band.\nOpen /rehearsals to schedule one.",
        evidence: [rehearsals]
      };
    }
    const start = rehearsalInstant(event.startsAt);
    if (!start) {
      return {
        answer: "No upcoming rehearsal is scheduled for this band.\nOpen /rehearsals to schedule one.",
        evidence: [rehearsals]
      };
    }
    const zone = usableTimeZone(event.timezone) ?? usableTimeZone(bandZone) ?? "America/Chicago";
    const title = safeRehearsalText(event.title) ?? "Rehearsal";
    const location = safeRehearsalText(event.locationName);
    const when = formatRecordedShowTime(start.toISOString(), zone).replaceAll("\u202f", " ").replaceAll("\u00a0", " ");
    const heading = `Next rehearsal: ${title} · ${when}${location ? ` · ${location}` : ""}.`;
    return {
      answer: `${heading}\nOpen rehearsals at /rehearsals or this event at ${showHref(event.id)}.`,
      evidence: [
        evidence(event.id, title, showHref(event.id), heading, { type: "rehearsal", status: event.status }),
        rehearsals
      ]
    };
  }

  private async nextShowDeal(artistId: string, now: Date): Promise<Answer> {
    const event = await this.nextConfirmedShow(artistId, now);
    if (!event || event.artistId !== artistId) {
      return { answer: "No upcoming confirmed show with a recorded start is on this band’s calendar.", evidence: [] };
    }
    const title = oneLine(event.title, "Show title is not recorded");
    const when = event.startsAt ? formatAskBandDate(event.startsAt, event.timezone) : "Date unavailable";
    const heading = `${title} · ${when}`;
    const deals = event.deals.filter((deal) => deal.artistId === artistId).sort((left, right) => left.id.localeCompare(right.id));
    const active = deals.filter((deal) => !INACTIVE_DEAL_STATUSES.has(dealStatusLabel(deal.status)));
    const inactive = deals.filter((deal) => INACTIVE_DEAL_STATUSES.has(dealStatusLabel(deal.status)));
    const lines = [heading];
    const seenInvoices = new Set<string>();
    if (!deals.length) lines.push("No deal is recorded for this show.");
    else if (!active.length) {
      lines.push("No active deal is on file.");
      for (const deal of inactive) {
        lines.push(`${oneLine(deal.title, "Deal")} - recorded status: ${dealStatusLabel(deal.status)}.`);
      }
    }
    for (const deal of active) {
      const fee = deal.offerAmountMinor != null ? `Fee: ${amount(deal.offerAmountMinor, deal.currency)}` : "No fee is recorded on the deal.";
      const label = oneLine(deal.title, "Deal");
      const status = dealStatusLabel(deal.status);
      lines.push(CONFIRMED_DEAL_STATUSES.has(status) ? `${label} - ${fee}` : `${label} - ${status} - ${fee}`);
      const agreements = [...deal.agreements].filter((row) => row.artistId === artistId).sort((left, right) => left.version - right.version || left.id.localeCompare(right.id));
      for (const agreement of agreements) {
        const line = documentLine("Agreement", agreement.title, agreement.status);
        if (line) lines.push(line);
      }
      lines.push(...this.invoiceStatusLines(deal.invoices, artistId, seenInvoices));
    }
    lines.push(...this.invoiceStatusLines(event.invoices, artistId, seenInvoices));
    const cited = active.length ? active : inactive.map((deal) => ({ ...deal, offerAmountMinor: null }));
    return {
      answer: lines.join("\n"),
      evidence: [
        evidence(event.id, title, showHref(event.id), heading, { type: "show", status: event.status }),
        ...cited.map((deal) => this.dealEvidence(deal))
      ]
    };
  }

  private invoiceStatusLines(rows: { id: string; artistId: string; number: string; status: string }[], artistId: string, seen: Set<string>) {
    const lines: string[] = [];
    const own = rows.filter((row) => row.artistId === artistId).sort((left, right) => left.id.localeCompare(right.id));
    for (const row of own) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      const line = documentLine("Invoice", row.number, row.status);
      if (line) lines.push(line);
    }
    return lines;
  }

  private async missingLyrics(artistId: string, now: Date): Promise<Answer> {
    const event = await this.nextConfirmedShow(artistId, now);
    const ownEvent = event?.artistId === artistId ? event : null;
    const setlist = ownEvent?.setlist?.artistId === artistId ? ownEvent.setlist : null;
    const setlistSongs = bandSetlistSongs(setlist, artistId);
    if (setlistSongs.length) {
      const name = oneLine(setlist?.name, "the setlist");
      const report = this.lyricsReport(name, setlist?.id ?? "setlist", setlistSongs);
      return { answer: `Checked ${name} on the next show.\n${report.answer}`, evidence: report.evidence };
    }
    const note = !ownEvent
      ? "No upcoming confirmed show is recorded. Checked the song library."
      : !setlist
        ? "No setlist is recorded on the next show. Checked the song library."
        : "No songs are recorded on the next show’s setlist. Checked the song library.";
    const library = await this.librarySongs(artistId);
    if (!library.songs.length) return { answer: `${note}\nThe song library has no songs.`, evidence: [] };
    const report = this.lyricsReport("the song library", "song-library", library.songs);
    const limitNote = library.hasMore ? "\nThe song library check stopped at 500 active songs." : "";
    return { answer: `${note}\n${report.answer}${limitNote}`, evidence: report.evidence };
  }

  private async librarySongs(artistId: string) {
    const rows = await this.prisma.client.song.findMany({
      where: { artistId, active: true },
      select: { id: true, artistId: true, title: true, lyrics: true, lyricsUrl: true, active: true },
      orderBy: [{ title: "asc" }, { id: "asc" }],
      take: SONG_LIBRARY_LIMIT + 1
    });
    const songs = rows
      .filter((song) => song.artistId === artistId && song.active !== false)
      .sort((left, right) => (left.title ?? "").localeCompare(right.title ?? "") || left.id.localeCompare(right.id));
    return { songs: songs.slice(0, SONG_LIBRARY_LIMIT), hasMore: songs.length > SONG_LIBRARY_LIMIT };
  }

  private lyricsReport(scopeName: string, scopeId: string, songs: LyricSong[]): Answer {
    const name = oneLine(scopeName, "the setlist");
    const missing = songs.filter((song) => !songHasRecordedLyrics(song));
    if (!missing.length) {
      const answer = songs.length === 1
        ? `All 1 song in ${name} has lyrics or a lyric Doc.`
        : `All ${songs.length} songs in ${name} have lyrics or a lyric Doc.`;
      return {
        answer,
        evidence: [evidence(scopeId, name, musicHref, answer, { type: "setlist", missingLyrics: 0, songCount: songs.length })]
      };
    }
    const heading = missing.length === 1
      ? `1 song in ${name} is missing lyrics.`
      : `${missing.length} songs in ${name} are missing lyrics.`;
    const report = listed(heading, missing.map((song) => {
      const label = oneLine(song.title, "Song title is not recorded");
      return evidence(song.id, label, musicHref, label, { type: "song", missingLyrics: true });
    }));
    report.evidence.unshift(evidence(scopeId, name, musicHref, heading, { type: "setlist", missingLyrics: missing.length, songCount: songs.length }));
    return report;
  }

  /** Timezone of the next confirmed gig. Central when that show has no usable zone. */
  private async nextShowTimeZone(artistId: string, now: Date) {
    const event = await this.prisma.client.bandEvent.findFirst({
      where: { artistId, type: "gig", status: "confirmed", startsAt: { gte: now } },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      select: { artistId: true, timezone: true }
    });
    if (!event || event.artistId !== artistId) return askShowTimeZone(null);
    return askShowTimeZone(event.timezone);
  }

  private async pendingInvites(artistId: string, operatorId: string, now: Date): Promise<Answer> {
    const [membership, invites] = await Promise.all([
      this.prisma.client.artistMembership.findUnique({
        where: { operatorId_artistId: { operatorId, artistId } },
        select: { role: true, artistId: true }
      }),
      this.prisma.client.artistMembershipInvite.findMany({
        where: {
          artistId,
          status: MembershipInviteStatus.pending,
          revokedAt: null,
          expiresAt: { gt: now }
        },
        select: { id: true, email: true, expiresAt: true, artistId: true },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }]
      })
    ]);
    const rows = invites.filter((invite) => invite.artistId === artistId);
    const owner = membership?.artistId === artistId && membership.role === ArtistMembershipRole.owner;
    const team = evidence("pending-invites", "Team invites", "/team", rows.length ? `${rows.length} pending` : "No pending invites", { type: "invite", count: rows.length });
    if (!rows.length) {
      return {
        answer: "No pending invites are waiting for this band.\nBand owners manage invite details at /team.",
        evidence: [team]
      };
    }
    if (!owner) {
      const noun = rows.length === 1 ? "invite is" : "invites are";
      return {
        answer: `${rows.length} pending ${noun} waiting.\nBand owners manage invite details at /team.`,
        evidence: [team]
      };
    }
    const zone = await this.nextShowTimeZone(artistId, now);
    const expiry = (value: Date) => formatAskBandDate(value, zone);
    const lines = rows.map((invite) => `• ${invite.email} · expires ${expiry(invite.expiresAt)}`);
    return {
      answer: [
        `${rows.length} pending invite${rows.length === 1 ? "" : "s"}:`,
        ...lines,
        "Manage invites at /team."
      ].join("\n"),
      evidence: [
        team,
        ...rows.map((invite) => evidence(invite.id, invite.email, "/team", `${invite.email} · expires ${expiry(invite.expiresAt)}`, {
          type: "invite", email: invite.email
        }))
      ]
    };
  }

  private async contact(artistId: string, search: string, weekday: string | null): Promise<Answer> {
    if (!search) return { answer: "Enter a venue name to look up its booking contact.", evidence: [] };
    const venues = await this.prisma.client.venue.findMany({
      where: { artistId, name: match(search) },
      select: {
        id: true, name: true, city: true, primaryContactId: true,
        contacts: { where: { artistId }, select: { id: true, role: true, fullName: true, contactKind: true }, orderBy: { fullName: "asc" } }
      },
      orderBy: [{ name: "asc" }, { id: "asc" }], take: LIST_LIMIT + 1
    });
    const exact = venues.filter((venue) => venue.name.toLowerCase() === search.toLowerCase());
    const matches = exact.length ? exact : venues;
    if (!matches.length) return { answer: `No venue called ${search} is recorded for this band.`, evidence: [] };
    if (matches.length > 1) {
      return listed("Several venues match. Check the venue’s city or use its full name.",
        matches.map((venue) => evidence(venue.id, venue.name, venueHref(venue.id), `${venue.name} · ${venue.city}`, { type: "venue" })));
    }
    const venue = matches[0]!;
    const day = weekday ? new RegExp(`\\b${weekday}s?\\b`, "i") : null;
    const booking = venue.contacts.filter((row) => row.id === venue.primaryContactId || /\b(?:book(?:er|ing|s)|talent buyer|promoter)\b/i.test(row.role ?? ""));
    const byDay = day ? booking.filter((row) => day.test(row.role ?? "")) : [];
    const people = byDay.length ? byDay : booking;
    const heading = byDay.length
      ? `Recorded ${weekday} booking contact at ${venue.name}`
      : weekday
        ? `No ${weekday}-specific booking contact is recorded for ${venue.name}.${people.length ? " General contacts on file" : ""}`
        : people.length ? `Booking contacts at ${venue.name}` : `No booking contact is recorded for ${venue.name}.`;
    const result = listed(heading, people.map((row) => evidence(row.id, row.fullName, venueHref(venue.id),
      `${row.fullName}${row.role ? ` · ${row.role}` : ""}`, { type: "contact", primary: row.id === venue.primaryContactId })));
    result.evidence.unshift(evidence(venue.id, venue.name, venueHref(venue.id), venue.name, { type: "venue" }));
    return result;
  }

  private async followUp(artistId: string, search: string, now: Date, operatorId: string): Promise<Answer> {
    if (!search) return { answer: "Enter the exact venue or booking name to prepare a follow-up.", evidence: [] };
    const same = (value: string) => value.trim().toLowerCase() === search.toLowerCase();
    const [quiet, include] = await Promise.all([
      this.quietVenues.list(artistId, now),
      this.opportunities(artistId, search)
    ]);
    const own = new Map(include.filter((row) => same(row.title) || (row.venue?.artistId === artistId && same(row.venue.name))).map((row) => [row.id, row]));
    const { pitches, limited } = await this.followUps.askPitches(artistId, now, operatorId, { search, opportunities: [...own.keys()] });
    const pending = [
      ...[...own.values()].flatMap(row => row.approvals.filter(a => a.actionType.startsWith("outbound_email_"))),
      ...pitches.flatMap(row => row.approvalId
        ? [{ id: row.approvalId, title: [row.prospectName, row.campaignName, row.notice].filter(Boolean).join(" · "), status: "pending" }] : [])
    ];
    if (pending.length) return listed("Existing email for review. Check the original mailbox before acting.", [
      ...pending.map(row => this.approvalEvidence(row)),
      ...this.bookingEvidence(artistId, [...own.values()], recordDate(now)!)
    ]);
    const proposals: { proposal: AskStoryBoardProposal; record: AskEvidence }[] = [];
    for (const row of quiet.quiet) {
      const booking = own.get(row.opportunityId);
      if (!booking || quiet.voice !== "member") continue;
      proposals.push({
        proposal: { kind: "quiet_venue_follow_up", opportunityId: row.opportunityId, label: `Prepare follow-up for ${booking.title}` },
        record: evidence(row.opportunityId, booking.title, bookingHref(row.opportunityId), booking.title, { type: "booking" })
      });
    }
    const history = pitches.map(row => this.pitchEvidence(row, now));
    if (limited) return listed("Only part of the history could be checked. Review the original mailbox before following up.", history);
    for (const row of pitches) {
      if (!row.due) continue;
      proposals.push({
        proposal: { kind: "campaign_follow_up", recipientId: row.recipientId, label: `Prepare follow-up for ${row.prospectName}` },
        record: this.pitchEvidence(row, now)
      });
    }
    const [choice] = proposals;
    if (!choice && pitches.length === 1 && pitches[0]?.dateIssue) {
      return listed(`${pitches[0].dateIssue} Check the campaign dates in Booking. No new draft was prepared.`, history);
    }
    if (!choice && history.length) return listed("Check the original mailbox and contact before following up. No new draft was prepared.", history);
    if (!choice) return { answer: "No eligible follow-up draft matches that venue or booking. Check the name and follow-up status in Booking.", evidence: this.bookingEvidence(artistId, [...own.values()], recordDate(now)!) };
    if (proposals.length > 1) return listed("Several follow-ups match. Open the linked booking or campaign to choose one.", proposals.map(({ record }) => record));
    return {
      answer: choice.proposal.kind === "campaign_follow_up"
        ? `Check the original mailbox for a reply to ${choice.record.label}. If needed, prepare a draft for review.`
        : `A follow-up is due for ${choice.record.label}. Prepare a draft for review in Approvals.`,
      evidence: [choice.record], proposal: choice.proposal
    };
  }

  private replyEvidence(row: { id: string; intent: string | null; receivedAt: Date; subject: string | null }) {
    const day = recordDate(row.receivedAt);
    return evidence(row.id, row.subject ?? "Booking reply", `/booking-inbox#reply-${idPath(row.id)}`,
      `${row.subject ?? "Booking reply"} · ${day}${row.intent ? ` · ${row.intent.replaceAll("_", " ")}` : ""}`, { type: "reply", date: day, intent: row.intent });
  }

  private approvalEvidence(row: { id: string; title: string; status: string }) {
    return evidence(row.id, row.title, `/approvals#approval-${idPath(row.id)}`, `${row.title} · ${row.status}`, { type: "approval", status: row.status });
  }

  private taskEvidence(row: { id: string; title: string; status: string; dueAt: Date | null }) {
    const dueOn = recordDate(row.dueAt);
    return evidence(row.id, row.title, `/tasks#task-${idPath(row.id)}`,
      `${row.title} · ${row.status.replaceAll("_", " ")}${dueOn ? ` · due ${dueOn}` : ""}`, { type: "task", status: row.status, dueOn });
  }

  private dealEvidence(row: { id: string; title: string; status: string; offerAmountMinor: number | null; currency: string }) {
    return evidence(row.id, row.title, moneyHref("deal", row.id),
      `${row.title} · ${row.status}${row.offerAmountMinor != null ? ` · ${amount(row.offerAmountMinor, row.currency)}` : ""}`,
      { type: "deal", status: row.status, feeMinor: row.offerAmountMinor, currency: currencyCode(row.currency) });
  }

  private async openTasks(artistId: string, now: Date): Promise<Answer> {
    const cutoff = taskOverdueUtcCutoff(now);
    const openWhere = { artistId, status: { not: "done" as const } };
    const [listed, openScan, overdueScan] = await Promise.all([
      this.prisma.client.task.findMany({
        where: openWhere,
        select: { id: true, artistId: true, title: true, status: true, dueAt: true, blockedReason: true, createdAt: true },
        orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }],
        take: OPEN_TASK_LIST
      }),
      this.prisma.client.task.findMany({
        where: openWhere,
        select: { id: true, artistId: true, status: true },
        take: OPEN_TASK_COUNT_CAP + 1
      }),
      this.prisma.client.task.findMany({
        where: { artistId, status: { not: "done" }, dueAt: { lt: cutoff } },
        select: { id: true, artistId: true, status: true, dueAt: true },
        take: OPEN_TASK_COUNT_CAP + 1
      })
    ]);
    const ownOpen = openScan.filter((row) => row.artistId === artistId && row.status !== "done");
    const openCapped = ownOpen.length > OPEN_TASK_COUNT_CAP;
    const openCount = Math.min(ownOpen.length, OPEN_TASK_COUNT_CAP);
    const ownOverdue = overdueScan.filter((row) => row.artistId === artistId && row.status !== "done" && describeTaskDueDate(row.dueAt, now)?.timing === "past");
    const overdueCapped = ownOverdue.length > OPEN_TASK_COUNT_CAP;
    const overdueCount = Math.min(ownOverdue.length, OPEN_TASK_COUNT_CAP);
    const tasksLink = evidence("open-tasks", "Tasks", "/tasks", openCount ? `${openCount} open` : "No open tasks", {
      type: "task", open: openCount, overdue: overdueCount
    });
    if (!openCount) {
      return { answer: "This band has no open tasks.\nOpen tasks at /tasks.", evidence: [tasksLink] };
    }
    const shown = listed
      .filter((row) => row.artistId === artistId && row.status !== "done")
      .sort((left, right) => compareOpenTasks(left, right, now))
      .slice(0, OPEN_TASK_SHOWN);
    const openSummary = openCapped ? `At least ${OPEN_TASK_COUNT_CAP} open tasks` : `${openCount} open ${openCount === 1 ? "task" : "tasks"}`;
    const overdueSummary = overdueCapped ? `At least ${OPEN_TASK_COUNT_CAP} overdue` : overdueCount > 0 ? `${overdueCount} overdue` : "";
    const summary = overdueSummary ? `${openSummary}. ${overdueSummary}.` : `${openSummary}.`;
    const lines = shown.map((task) => {
      const title = scrubTaskText(task.title) || "Task";
      const status = task.status === "blocked" ? "blocked" : task.status === "in_progress" ? "in progress" : "todo";
      const due = openTaskDueLabel(task.dueAt, now);
      const reason = task.status === "blocked" ? scrubTaskText(task.blockedReason) : "";
      return `• ${status} - ${title}${due ? ` - ${due}` : ""}${reason ? ` - ${reason}` : ""}`;
    });
    return {
      answer: [summary, ...lines, "Open tasks at /tasks."].join("\n"),
      evidence: [tasksLink]
    };
  }

  private async bookingPipeline(artistId: string, now: Date): Promise<Answer> {
    const rows = await this.prisma.client.bookingOpportunity.findMany({
      where: { artistId },
      select: {
        id: true, artistId: true, title: true, stage: true, targetDate: true,
        venue: { select: { artistId: true, name: true, city: true } }
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: 501
    });
    const read = presentBookingPipelineRead(artistId, rows, now);
    return {
      answer: read.answer,
      evidence: [evidence("booking-pipeline", "Booking", read.href, read.summary, { type: "booking", total: read.total })]
    };
  }

  private async bandHolds(artistId: string, now: Date): Promise<Answer> {
    const zone = await venueTimeZone(this.prisma.client, artistId);
    const today = new Date(`${bandToday(now, zone)}T00:00:00.000Z`);
    const select = {
      id: true, artistId: true, title: true, stage: true, targetDate: true, holdExpiresOn: true,
      venue: { select: { artistId: true, name: true } }
    } as const;
    const db = this.prisma.client.bookingOpportunity;
    const live = await db.findMany({
      where: { artistId, stage: "hold", OR: [{ holdExpiresOn: null }, { holdExpiresOn: { gte: today } }] },
      select,
      orderBy: [{ holdExpiresOn: "asc" }, { id: "asc" }],
      take: 101
    });
    const room = 101 - live.length;
    const expired = room > 0 ? await db.findMany({
      where: { artistId, stage: "hold", holdExpiresOn: { lt: today } },
      select,
      orderBy: [{ holdExpiresOn: "desc" }, { id: "asc" }],
      take: room
    }) : [];
    const read = presentHoldsRead(artistId, [...live, ...expired], now, zone);
    return {
      answer: read.answer,
      evidence: [evidence("holds", "Booking", read.href, read.summary, { type: "booking", active: read.active, expiring: read.expiring })]
    };
  }

  private async overview(artistId: string, question: string, now: Date): Promise<Answer> {
    if (asksToChangeDealOrHold(question)) {
      return {
        answer: "That would change a deal or hold. Nothing was changed.\nOpen booking at /booking.",
        evidence: [evidence("booking", "Booking", "/booking", "Review booking before changing a deal or hold", { type: "booking" })]
      };
    }
    const db = this.prisma.client;
    const bookings = /\b(?:pipeline|bookings?|opportunit(?:y|ies)|holds?|venues?)\b/i.test(question);
    const holdsOnly = /\bholds?\b/i.test(question) && !/\b(?:pipeline|bookings?|opportunit(?:y|ies))\b/i.test(question);
    const approvals = /\bapprov(?:al|als|e|ed)\b/i.test(question);
    const tasks = /\b(?:tasks?|blocked|overdue|to.?dos?)\b/i.test(question);
    const deals = /\b(?:deals?|offers?|money|fees?|terms?)\b/i.test(question);
    const replies = /\b(?:repl(?:y|ies)|inbox|responses?)\b/i.test(question);
    const any = bookings || approvals || tasks || deals || replies;
    const search = /["“]([^"”]+)["”]/.exec(question)?.[1];
    const labelFilter = search ? { title: match(search) } : {};
    const [bookingRows, zone, approvalRows, taskRows, dealRows, replyRows] = await Promise.all([
      bookings || !any ? this.opportunities(artistId, search, undefined, holdsOnly) : [],
      bookings || !any ? venueTimeZone(db, artistId) : "UTC",
      approvals || !any ? db.approvalRequest.findMany({ where: { artistId, status: { in: [...PENDING_APPROVALS] }, ...labelFilter },
        select: { id: true, title: true, status: true }, orderBy: [...RECENT], take: any ? LIST_LIMIT + 1 : 2 }) : [],
      tasks || !any ? db.task.findMany({ where: { artistId, status: { not: "done" }, ...labelFilter },
        select: { id: true, title: true, status: true, dueAt: true }, orderBy: [{ dueAt: "asc" }, { id: "asc" }], take: any ? LIST_LIMIT + 1 : 2 }) : [],
      deals || !any ? db.dealOffer.findMany({ where: { artistId, status: { in: ["proposed", "negotiating", "accepted"] }, ...labelFilter },
        select: { id: true, title: true, status: true, offerAmountMinor: true, currency: true },
        orderBy: [...RECENT], take: any ? LIST_LIMIT + 1 : 2 }) : [],
      replies || !any ? db.bookingReply.findMany({ where: { artistId, processingStatus: { not: "archived" }, ...(search ? { subject: match(search) } : {}) },
        select: { id: true, subject: true, intent: true, receivedAt: true }, orderBy: [{ receivedAt: "desc" }, { id: "asc" }], take: any ? LIST_LIMIT + 1 : 2 }) : []
    ]);
    const rows = [
      ...this.bookingEvidence(artistId, any ? bookingRows : bookingRows.slice(0, 2), bandToday(now, zone)),
      ...approvalRows.map((row) => this.approvalEvidence(row)),
      ...taskRows.map((row) => this.taskEvidence(row)),
      ...dealRows.map((row) => this.dealEvidence(row)),
      ...replyRows.map((row) => this.replyEvidence(row))
    ];
    if (any && rows.length) return { ...listed("Matching records in this band", rows), useProvider: true };
    if (any) return { answer: "No matching records are in this band’s current booking and operations view.", evidence: [] };
    return {
      ...listed("Try a city, an unanswered pitch window, average show pay, the next show, or a venue contact. Here is some current band work.", rows),
      useProvider: true
    };
  }
}

import { mentions, namesCity, startsWithCity } from "../city-aliases";
import { finding } from "../copy";
import type { Check } from "../types";

const opener = /\b(?:opening (?:slots?|spots?|act|for)|openers?|(?:we|us) (?:to )?open (?:for|at|on|a|an)|support slot|jump on (?:a|the) bill)\b/i;
const lineup = /\b(?:hold a date|bring bands|put together (?:a|the) (?:bill|lineup)|build (?:a|the) (?:bill|lineup)|our own show)\b/i;
const performance = /\b(?:shar(?:e|ing) (?:an? |the )?(?:[\w'-]+ ){0,3}(?:bill|show|stage)|play(?:ing)? (?:a show|a gig|together|in|at)|book(?:ing)? (?:a|an|some) (?:show|gig|date)s?|spot for us|show swap|looking for (?:a |an |some )?(?:shows?|gigs?|dates?))\b/i;
const visit = /\b(?:we(?:['’]re| are|['’]d like to| want to| hope to| would love to)?|i(?:['’]m| am| would like to)?)\s+(?:(?:looking|hoping|planning) to )?(?:(?:come|coming|heading|travel(?:l?ing)?) (?:up |down |out )?to|(?:play|playing|perform|performing)(?: a show| a gig)? in|(?:book|looking for) (?:a show|shows|a gig|gigs) in)\s+/gi;

export function statesVisit(body: string, city: string) {
  return [...body.matchAll(visit)].some(match => {
    const rest = body.slice(match.index + match[0].length).split(/[!?;\n]/, 1)[0]!;
    return startsWithCity(rest, city);
  });
}

// Follow-ups often inherit the opening request in their subject. The body
// still has to be evaluated even when it is labeled as a reply.
export function bookingSignals(body: string, subject: string | null) {
  const text = !subject || /^\s*(?:re|fw|fwd):/i.test(subject) ? body : subject + "\n" + body;
  return {
    open: opener.test(text) || /\bopening at\b/i.test(body),
    build: lineup.test(text),
    generic: /\btalking about a show at\b/i.test(body),
    performance: performance.test(text)
  };
}

// Initial campaigns and older drafts can lack structured intent. Check the
// actual outbound text at review and execution, even if a thread ID is supplied.
export const bookingDestination: Check = ({ body, subject, intent }, ctx) => {
  if (ctx.reply || (intent?.direction === "hosting_in_home" && ctx.recipientKind === "local_band")) return [];
  const kind = ctx.recipientKind ?? intent?.recipientKind;
  if (kind && !["venue", "promoter", "local_band"].includes(kind)) return [];
  const signals = bookingSignals(body, subject);
  const { open, build, generic } = signals;
  if (!open && !build && !generic && !signals.performance) return [];
  if (ctx.networking && !intent && !open && !build && kind === "local_band" &&
      /would you be into sharing a bill sometime\?/i.test(body) &&
      !performance.test(body.replace(/would you be into sharing a bill sometime\?/i, ""))) return [];
  const city = ctx.targetCity || intent?.target.city;
  const venue = ctx.venueName || intent?.target.venueName;
  const issues = [];
  if (!city) issues.push(finding("target_city_missing", "Choose the destination", "Save the city where your band wants to play before approving this pitch."));
  else if (intent?.direction !== "coming_to_target" && !statesVisit(body, city)) {
    issues.push(finding("travel_direction_missing", "Say where your band wants to play", "Start with “We’re looking to play in …” and name the destination. A reference to local bands or a return show isn’t enough."));
  }
  if (!intent && kind === "venue" && (!venue || !mentions(body, venue)))
    issues.push(finding("target_venue_missing", "Name the room", "Include the venue you want to play in your message."));
  if (!intent && (open || generic) && !build && kind !== "local_band" && !/\b(?:existing (?:show|bill|lineup)|(?:show|bill|lineup) (?:you (?:already )?have |that is |that's )?(?:already )?(?:booked|scheduled))\b/i.test(body))
    issues.push(finding("ask_kind_unstated", "Clarify the opening request", "Ask to open a show they already have booked. Requesting a date to build a new lineup is a different ask."));
  if (!intent && city && namesCity(body, city) && statesVisit(body, city)) {
    const ask = body.search(/\b(?:could we|would you|are you open|opening slot|hold a date)\b/i);
    if (ask >= 0 && !statesVisit(body.slice(0, ask), city))
      issues.push(finding("home_only_intro", "Lead with the destination", "Say where you want to play before asking about the show."));
  }
  return issues;
};

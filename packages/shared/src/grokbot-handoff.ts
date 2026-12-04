import { z } from "zod";

/**
 * Grok Bot handoffs, in the app only: when to suggest asking Grok Bot, the
 * briefing packet it gets, and the structured result it hands back. A
 * handoff waits for an owner's approval; nothing here calls or messages
 * anyone.
 */
export type GrokBotHandoffKind = "call" | "negotiate" | "research" | "other";

export const GROKBOT_RESULT_OUTCOMES = ["reached", "left_message", "no_answer", "info_found", "declined", "other"] as const;
export type GrokBotResultOutcome = (typeof GROKBOT_RESULT_OUTCOMES)[number];
export const GROKBOT_RESULT_OUTCOME_LABELS: Record<GrokBotResultOutcome, string> = {
  reached: "Reached them", left_message: "Left a message", no_answer: "No answer",
  info_found: "Found the information", declined: "They passed", other: "Other"
};

const resultBody = {
  outcome: z.enum(GROKBOT_RESULT_OUTCOMES),
  summary: z.string().trim().min(1).max(2000),
  facts: z.array(z.object({ label: z.string().trim().min(1).max(80), value: z.string().trim().min(1).max(500) }).strict()).max(20).default([]),
  nextSteps: z.array(z.string().trim().min(1).max(300)).max(10).default([])
};
/** What Grok Bot found, recorded in the app. No recipients, no send instructions. */
export const grokBotResultSchema = z.object({ ...resultBody }).strict();
/** The in-app form also lets a person add the first next step as a task. */
export const grokBotResultEntrySchema = z.object({ ...resultBody, followUpTask: z.boolean().optional() }).strict();
export type GrokBotResult = z.infer<typeof grokBotResultSchema>;
export type GrokBotResultEntry = z.infer<typeof grokBotResultEntrySchema>;

export const GROKBOT_GUARDRAILS = [
  "Do not agree to dates, fees or terms. Bring options back.",
  "Do not send email or texts. Return a note or a draft for the band to approve.",
  "Do not share band members' personal contact details.",
  "If they ask not to be contacted again, say so in the result."
] as const;

const GOALS: Record<GrokBotHandoffKind, string> = {
  call: "Call the venue and find out how they book shows and whether they have open dates.",
  negotiate: "Help the band answer this offer: weigh it against the band's rules and suggest a reply.",
  research: "Research this and bring back facts the band can check.",
  other: "Help with the request below."
};

const QUESTIONS: Record<GrokBotHandoffKind, readonly string[]> = {
  call: ["Who books shows, and how do they want to be pitched?", "Which nights or months are open?", "Typical pay (guarantee or door) and capacity?", "Backline and sound provided?"],
  negotiate: ["Is the fee at or above the band's floor?", "Does the date fit the band's preferred nights and drive limit?", "What should the band ask for (deposit, set length, load-in)?"],
  research: ["Who is the booking contact, and what is the best way to reach them?", "What kind of acts and capacity does this room book?", "Any recent shows similar to this band?"],
  other: []
};

export type GrokBotBriefingInput = {
  kind: GrokBotHandoffKind;
  summary: string;
  bandName: string;
  venue: { name: string; city: string | null; tier: string | null; lastContactedOn: string | null; showsPlayed: number } | null;
  booking: { title: string; stage: string; targetDate: string | null } | null;
  /** Plain facts from the band's rules, e.g. "Fee floor: $300". */
  bandFacts: string[];
};

export type GrokBotBriefing = {
  version: 1;
  kind: GrokBotHandoffKind;
  goal: string;
  context: string;
  facts: string[];
  questions: string[];
  guardrails: string[];
  text: string;
};

export function buildGrokBotBriefing(input: GrokBotBriefingInput): GrokBotBriefing {
  const facts = [`Band: ${input.bandName}`];
  if (input.venue) {
    facts.push(`Venue: ${input.venue.name}${input.venue.city ? `, ${input.venue.city}` : ""}`);
    if (input.venue.tier) facts.push(`Relationship: ${input.venue.tier}`);
    facts.push(input.venue.lastContactedOn ? `Last contacted: ${input.venue.lastContactedOn}` : "Not contacted before");
    facts.push(input.venue.showsPlayed ? `Shows played there: ${input.venue.showsPlayed}` : "Has not played there");
  }
  if (input.booking) facts.push(`Booking: ${input.booking.title} (${input.booking.stage}${input.booking.targetDate ? `, ${input.booking.targetDate}` : ""})`);
  facts.push(...input.bandFacts);
  const goal = GOALS[input.kind];
  const questions = [...QUESTIONS[input.kind]];
  const guardrails = [...GROKBOT_GUARDRAILS];
  const text = [
    `Goal: ${goal}`,
    `Context: ${input.summary}`,
    "", "Facts", ...facts.map((line) => `- ${line}`),
    ...(questions.length ? ["", "Questions", ...questions.map((line) => `- ${line}`)] : []),
    "", "Rules", ...guardrails.map((line) => `- ${line}`)
  ].join("\n");
  return { version: 1, kind: input.kind, goal, context: input.summary, facts, questions, guardrails, text };
}

export type GrokBotSuggestionVenue = { id: string; name: string; doNotContact: boolean; hasEmail: boolean; hasPhone: boolean; hasWebsite: boolean; openHandoff: boolean };
export type GrokBotSuggestionOffer = { id: string; title: string; venueName: string | null; doNotContact: boolean; openHandoff: boolean };
export type GrokBotSuggestion = { kind: GrokBotHandoffKind; venueId: string | null; opportunityId: string | null; reason: string; summary: string };
export const GROKBOT_SUGGESTION_LIMIT = 10;

/**
 * When to suggest "Ask Grok Bot": an offer to weigh (negotiate), a venue with
 * a phone but no booking email (call), or a venue with no way to reach it
 * (research). Never for do-not-contact venues or anything already handed off.
 */
export function grokBotSuggestions(venues: readonly GrokBotSuggestionVenue[], offers: readonly GrokBotSuggestionOffer[]): GrokBotSuggestion[] {
  const out: GrokBotSuggestion[] = [];
  for (const offer of offers) {
    if (offer.doNotContact || offer.openHandoff) continue;
    out.push({ kind: "negotiate", venueId: null, opportunityId: offer.id, reason: "An offer is waiting on a decision.",
      summary: `Weigh the offer "${offer.title}"${offer.venueName ? ` from ${offer.venueName}` : ""} against our rules and suggest a reply.` });
  }
  const calls: GrokBotSuggestion[] = [];
  const research: GrokBotSuggestion[] = [];
  for (const venue of venues) {
    if (venue.doNotContact || venue.openHandoff || venue.hasEmail) continue;
    if (venue.hasPhone) {
      calls.push({ kind: "call", venueId: venue.id, opportunityId: null, reason: "No booking email, but there is a phone number.",
        summary: `Call ${venue.name} and ask how they book shows and which dates are open.` });
    } else if (!venue.hasWebsite) {
      research.push({ kind: "research", venueId: venue.id, opportunityId: null, reason: "No email, phone or website on file.",
        summary: `Find the booking contact for ${venue.name} and how they want to be pitched.` });
    }
  }
  const byName = (a: GrokBotSuggestion, b: GrokBotSuggestion) => a.summary.localeCompare(b.summary);
  return [...out, ...calls.sort(byName), ...research.sort(byName)].slice(0, GROKBOT_SUGGESTION_LIMIT);
}

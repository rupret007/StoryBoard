/**
 * Reply intent with confidence, and where the reply goes next. Each reply is
 * read as yes, maybe, no, question, counter or unclear. A confident read gets
 * a suggested step; a reply that is unclear, read with low confidence, or
 * whose wording disagrees with the read goes to the owner to read, with no
 * suggested answer. Pure and deterministic. Nothing here sends or decides.
 */

export const REPLY_INTENTS = ["yes", "maybe", "no", "question", "counter", "unclear"] as const;
export type ReplyIntent = (typeof REPLY_INTENTS)[number];

/** Below this, a read is not trusted. Same line the next-best-action engine uses. */
export const REPLY_INTENT_MIN_CONFIDENCE = 0.6;
/** A read whose wording points the other way is capped here, so it goes to the owner. */
export const REPLY_INTENT_CONFLICT_CAP = 0.4;

export type ReplyIntentRoute = "suggest" | "owner";
export type ReplyIntentReader = "model" | "rules" | "person" | "none";

export type ReplyIntentInput = {
  source: "campaign" | "agent";
  /** Campaign intent or agent classification, as stored. */
  stored: string | null;
  /** 0–1 from the reader; null when a person set it or nothing read it. */
  confidence: number | null;
  /** True when a person logged or set the intent by hand. */
  setByPerson: boolean;
  /** The reply's own words (not a model summary), for the cross-check. */
  text: string;
};

export type ReplyIntentRead = {
  intent: ReplyIntent;
  confidence: number | null;
  reader: ReplyIntentReader;
  route: ReplyIntentRoute;
  /** Plain reasons, in order: what was read, how sure, and why it routes where it does. */
  reasons: string[];
  /** Word patterns found in the reply text. */
  wordSignals: ReplyIntent[];
  inputs: ReplyIntentInput;
};

const CAMPAIGN: Record<string, ReplyIntent> = {
  interested: "maybe", offer: "counter", needs_info: "question", decline: "no", out_of_office: "unclear", unknown: "unclear"
};
const AGENT: Record<string, ReplyIntent> = {
  yes: "yes", no: "no", counter_offer: "counter", needs_info: "question", offered_date: "maybe", opt_out: "no",
  out_of_office: "unclear", unknown: "unclear", auto_reply: "unclear", bounce_hard: "unclear", bounce_soft: "unclear", unknown_empty: "unclear"
};
const LABEL: Record<ReplyIntent, string> = {
  yes: "a yes", maybe: "a maybe", no: "a no", question: "a question", counter: "a counter or offer", unclear: "unclear"
};

/** Plain word patterns. They only check the read; they never set it. */
const WORDS: [ReplyIntent, RegExp][] = [
  ["yes", /\b(you'?re booked|we'?d love to have you|let'?s do it|confirmed|count us in|we can book you|book you for)\b/i],
  ["no", /\b(not a (good )?fit|no thanks|we'?ll pass|have to pass|fully booked|not booking|not interested|can'?t use you|please remove)\b/i],
  ["counter", /(\$\s?\d|\bguarantee\b|\bdoor (deal|split)\b|\bwe can (only )?offer\b|\bour budget\b)/i],
  ["maybe", /\b(maybe|possibly|might work|tentative|pencil (you|it) in|let me check)\b/i],
  ["question", /\?/]
];
const POSITIVE: ReplyIntent[] = ["yes", "maybe", "counter"];
/** Word signals that back up a read. */
const SUPPORTS: Record<ReplyIntent, readonly ReplyIntent[]> = {
  yes: POSITIVE, maybe: POSITIVE, counter: POSITIVE, no: ["no"], question: ["question"], unclear: []
};
/** Word signals that point the other way from a read. */
const OPPOSES: Record<ReplyIntent, readonly ReplyIntent[]> = {
  yes: ["no"], maybe: ["no"], counter: ["no"],
  no: POSITIVE,
  question: ["yes", "no", "counter"],
  unclear: []
};

export function wordSignals(text: string): ReplyIntent[] {
  return WORDS.filter(([, pattern]) => pattern.test(text)).map(([intent]) => intent);
}

/**
 * The wording contradicts the read when it has a signal pointing the other way
 * and nothing backing the read up. Every read is checked: a positive read
 * against a no, a no against a yes, maybe or offer, and a question against a
 * yes, a no or an offer with no question in it.
 */
export function opposingSignals(intent: ReplyIntent, signals: readonly ReplyIntent[]): ReplyIntent[] {
  if (signals.some((signal) => SUPPORTS[intent].includes(signal))) return [];
  return signals.filter((signal) => OPPOSES[intent].includes(signal));
}

const pct = (value: number) => `${Math.round(value * 100)}%`;

export function readReplyIntent(input: ReplyIntentInput): ReplyIntentRead {
  const table = input.source === "campaign" ? CAMPAIGN : AGENT;
  const intent: ReplyIntent = input.stored ? table[input.stored] ?? "unclear" : "unclear";
  const signals = wordSignals(input.text);
  const reader: ReplyIntentReader = !input.stored ? "none"
    : input.setByPerson ? "person"
      : input.source === "agent" ? "rules" : input.confidence === null ? "person" : "model";
  const raw = reader === "person" ? 1 : reader === "none" ? null : input.confidence;
  const valid = raw !== null && Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : null;
  const reasons: string[] = [];
  const inputs = { ...input };

  if (reader === "none") {
    reasons.push("Nothing has read this reply yet.");
    return { intent, confidence: null, reader, route: "owner", reasons: [...reasons, "Sent to you to read; no answer is suggested."], wordSignals: signals, inputs };
  }
  reasons.push(reader === "person" ? `A person marked it as ${LABEL[intent]}.` : `Read as ${LABEL[intent]}${valid !== null ? ` at ${pct(valid)} confidence` : ""}.`);

  let confidence = valid;
  const opposing = reader === "person" ? [] : opposingSignals(intent, signals);
  if (opposing.length) {
    const shown = opposing.map((signal) => LABEL[signal]).join(" and ");
    reasons.push(`The wording reads more like ${shown}, so the read is not trusted.`);
    confidence = confidence === null ? REPLY_INTENT_CONFLICT_CAP : Math.min(confidence, REPLY_INTENT_CONFLICT_CAP);
  }

  let route: ReplyIntentRoute = "suggest";
  if (intent === "unclear") { route = "owner"; reasons.push("It is unclear, so it goes to you to read; no answer is suggested."); }
  else if (confidence === null || confidence < REPLY_INTENT_MIN_CONFIDENCE) {
    route = "owner";
    reasons.push(`Below the ${pct(REPLY_INTENT_MIN_CONFIDENCE)} line, so it goes to you to read; no answer is suggested.`);
  } else reasons.push("Sure enough to suggest a next step. You still decide.");

  return { intent, confidence, reader, route, reasons, wordSignals: signals, inputs };
}

type RoutableItem = { state: string; category: string; nextStep: string; canPrepareReply: boolean };

/**
 * Attach the read to a triage item. A reply routed to the owner that still
 * needs a person, unclear ones included, gets a "read it yourself" step and no
 * prepared answer.
 */
export function routeTriageItem<T extends RoutableItem>(item: T, read: ReplyIntentRead) {
  const owner = item.state === "needs_you" && (read.route === "owner" || item.category === "unknown");
  return {
    ...item,
    intent: read.intent,
    confidence: read.confidence,
    route: read.route,
    routeReasons: read.reasons,
    nextStep: owner ? `Not sure enough to suggest a step. ${read.reasons.join(" ")} Read it yourself and decide.` : item.nextStep,
    canPrepareReply: owner ? false : item.canPrepareReply
  };
}

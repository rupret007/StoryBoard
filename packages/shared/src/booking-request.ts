import { bandWeekdays } from "./band-voice";
import { pitchCity } from "./outreach-guardrails/city-aliases";

export const bookingMonths = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
] as const;

export type BookingRequest = {
  city: string;
  month: string;
  year: string;
  days: number[];
  limited?: boolean;
  slot: "" | "opening" | "headline";
};

export type BookingPlan = { request: BookingRequest; today: string; signOff: string };

const monthWord = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/gi;
const dayWord = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?\b/gi;
const shortDay = /\b(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)\b\.?/gi;
const shortMonth = /\b(jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b\.?(?=,?\s+(?:\d{1,4}|or|and)\b|$|[.?!;,])/gi;
// Peel a contiguous calendar suffix as a unit. The original words remain
// available to detect multiple months, years and weekday limits.
const dateToken = new RegExp("^(?:" + bookingMonths.join("|") + "|(?:" + bandWeekdays.join("|") + ")s?|" + shortDay.source + "|[0-9]{4}|nights?|evenings?)$", "i");
function withoutDates(candidate: string) {
  const tokens = candidate.split(" ");
  const keep = /^(?:Cape|Fort|Port|Mount|Lake|Point|Saint) /i.test(candidate) ? 2 : 1;
  while (tokens.length > keep && dateToken.test(tokens[tokens.length - 1]!.replace(/,$/, ""))) {
    tokens.pop();
    if (tokens.length > keep && /^(?:or|and)$/i.test(tokens[tokens.length - 1]!)) tokens.pop();
  }
  return tokens.join(" ").replace(/,$/, "");
}
const expandDays = (text: string) => text.replace(shortDay, (_, name: string) =>
  bandWeekdays.find(day => day.toLowerCase().startsWith(name.toLowerCase())) ?? name);
const expandMonths = (text: string) => text.replace(shortMonth, (_, name: string) =>
  bookingMonths.find(month => month.toLowerCase().startsWith(name.toLowerCase())) ?? name);
const join = (names: string[]) => new Intl.ListFormat("en", { type: "disjunction" }).format(names);

// End the main request at a sentence or instruction, keeping compound
// nights, city abbreviations and state codes together for both routers.
export function bookingRequestClause(text: string) {
  const sentence = text.split(/[!?;]|(?<!\bSt|\bFt|\bMt|\bFri|\bSat|\bSun|\bMon|\bTue|\bWed|\bThu)\.(?:\s+|$)/i, 1)[0] ?? "";
  const instruction = /(?:,\s*|\s+(?:and|then)\s+)(?=(?:please\s+)?(?:check|help|look|make|plan|prepare|draft|see|tell|find|show me|review|compare|write|post|promote|send|ask|avoid|ensure|verify|confirm|use)\b)/i;
  const condition = /\s+(?:that|which|without|but|so|as long as|if|while|to avoid)\s+(?=.*\b(?:clash\w*|overlap\w*|conflict\w*|interfer\w*|next (?:gig|show|rehearsal))\b)/i;
  return (sentence.split(instruction, 1)[0] ?? "").split(condition, 1)[0]?.trim() ?? "";
}

/** A one-off request for a private plan. Leave status questions, follow-ups and commands on their existing routes. */
export function isBookingRequest(text: string) {
  const value = bookingRequestClause(text).replace(/\s+/g, " ").replace(/^(?:please )?(?:(?:can|could|would) you (?:please )?)?/i, "");
  const verb = /^(?:find|look for|get (?:me|us)|book|(?:we |I )?need(?: to book)?|help (?:me|us) (?:find|book)|we(?:'re| are) looking for) /i.exec(value);
  if (!verb) return false;
  const target = value.slice(verb[0].length);
  const noun = /\b(?:opening slots?|support slots?|shows?|gigs?|headline slots?)\b/i.exec(target);
  if (!noun) return false;
  const prefix = target.slice(0, noun.index).trim();
  const tail = expandDays(expandMonths(target.slice(noun.index + noun[0].length).trim()));
  // "Find us an opener" asks for another act. A booking noun must be the
  // object itself, never a modifier in "a show promoter" or "gig insurance".
  const continuation = /^(?:in|on|at|near|around|for|by|with|during|from|before|after|this|next|today|tonight|tomorrow|sometime|anytime|please|and|to|as|where|if|any|early|mid|late|weekends?)\b/i;
  if (tail && !/^[.,!?;]/.test(tail) && !continuation.test(tail) && tail.search(dayWord) !== 0 && tail.search(monthWord) !== 0) return false;
  // Find a show on our schedule is a lookup. A later request to check
  // conflicts is a separate instruction and does not change the first intent.
  const object = tail;
  if (/\b(?:on|in|from|at|within)\b.*\b(?:calendars?|schedules?|itinerary|diary|records?|database|history|pipeline|spreadsheet|list|inbox|archives?)\b/i.test(object)) return false;
  if (/^(?:find|look for) $/i.test(verb[0]) && /\bfrom\b/i.test(object)) return false;
  if (/\b(?:played|performed|past|previous|ago|last (?:year|month|week|season|night)|used to)\b/i.test(object)) return false;
  // Only language that describes the booking itself can intervene. "Book a hotel near a show" is travel.
  const modifiers = expandDays(prefix).replace(dayWord, " ").replace(monthWord, " ").split(/[\s,\/–—-]+/);
  if (!modifiers.every(word => /^(?:me|us|an?|some|more|new|another|any|local|opening|support|headline|headlining|weekend|weekday|night|and|or|to|thru|through|this|next|first|last|second|third|fourth|\d{1,2}(?:st|nd|rd|th)?)$/i.test(word) || !word) ||
      /\b(?:research|bandsintown|ticketmaster|show calendar|events in)\b/i.test(value)) return false;
  if (/^(?:find|look for) $/i.test(verb[0]) && /^(?:shows?|gigs?)$/i.test(noun[0])) {
    return /^(?:me|us|an?|some|more|new)(?: |$)/i.test(prefix);
  }
  return true;
}

// A date qualifier can follow the city directly or start a separate "in" clause.
const partialPeriod = /\b(?:early|mid|late|later|around|(?:first|second|latter|last) half|(?:week|beginning|middle|end|start) of)\b/i;
const timeBoundary = /(?:^|\s+)(?:the )?(?:sometime|anytime|any|ideally|preferably|to|please|if|where|when|because|that|which|near|at|on|for|during|this|next|today|tomorrow|tonight|upcoming|with|from|by|before|after|starting)\b/i;

function destination(value: string) {
  const cities = value.split(/\s+in\s+/i).slice(1).flatMap(part => {
    const phrase = part.split(/[!?;]|(?<!\bSt|\bFt|\bMt)\.(?:\s+|$)/i)[0] ?? "";
    const period = phrase.search(partialPeriod);
    const where = period < 0 ? phrase : phrase.slice(0, period).replace(/(?:^| )the $/i, "");
    const candidate = where.split(timeBoundary)[0]?.trim() ?? "";
    if (!candidate || bookingMonths.some(label => candidate.split(" ")[0]?.toLowerCase() === label.toLowerCase())) return [];
    const place = withoutDates(candidate);
    // Only infer a bounded name. Unclassified prose stays in the private
    // request. The separate city field accepts user-confirmed spellings.
    const parts = place.split(" ");
    const name = parts.length <= 5 && parts.every((word, i) =>
      i === 0 || /^\p{Lu}/u.test(word) || /^(?:de|del|la|las|los|le|of|the|city|beach|springs|falls|heights|valley|park)$/i.test(word));
    return [name ? place : ""];
  });
  return cities.length === 1 ? cities[0]! : "";
}

/** Never accept two cities as one destination or paste instructions into the pitch. */
function validCity(value: string) {
  return value.length <= 80 && /^\p{L}[\p{L}\p{M} .’'-]*(?:, [A-Za-z]{2})?$/u.test(value) &&
    !/\b(?:or|and|not|except|then|also|but|email|send|post|contact|pitch|prepare|book|check|promote|unless)\b/i.test(value.replace(/, [A-Z]{2}$/, ""));
}

export function parseBookingRequest(input: string): BookingRequest {
  const text = expandMonths(input.trim().replace(/\s+/g, " "));
  const place = destination(text);
  // A weekday in the place name is not an instruction. Remove the entered spelling before expanding aliases.
  const at = place ? text.toLowerCase().indexOf(" in " + place.toLowerCase()) : -1;
  // A hometown or tour stop mentioned later cannot supply a missing destination.
  const city = at >= 0 && !/[.!?;]/.test(expandDays(text.slice(0, at))) ? pitchCity(place) : "";
  const dates = expandDays(at < 0 ? text : text.slice(0, at) + " " + text.slice(at + 4 + place.length));
  // Recognize only a simple, affirmative date request. A weekday in another
  // sentence or mixed with free prose may be a conflict, rehearsal or deadline.
  const [request = "", ...notes] = dates.split(/[.!?;]+/);
  // Distinguish a month from the verb in "we may be free" or "may we bring a guest?"
  const months = new Set([...request.matchAll(monthWord)].flatMap(match => {
    const name = match[0].toLowerCase();
    if (name !== "may") return [name];
    const before = request.slice(0, match.index);
    const after = request.slice(match.index + name.length);
    const dateContext = /\b(?:in|on|for|of|during|from|until|through|to|or|and|early|late|mid|around)[ -]$/i;
    return dateContext.test(before) || /^,? \d{1,4}\b/.test(after) ? [name] : [];
  }));
  // A later month cannot supply a missing window, but a second option
  // must not be silently discarded. Avoid treating modal "may" as a date.
  if (months.size) {
    for (const note of notes) {
      for (const match of note.matchAll(monthWord)) {
        const name = match[0].toLowerCase();
        if (name !== "may" || /\bmay (?:works|too|also|is|\d)/i.test(note)) months.add(name);
      }
    }
  }
  const years = [...new Set(request.match(/\b\d{4}\b/g) ?? [])];
  const alternateYear = years.length === 1 && notes.some(note =>
    (note.match(/\b\d{4}\b/g) ?? []).some(year => year !== years[0]));
  // Unknown alternatives need a choice. Only skip a market clarification
  // for a calendar choice, a performance role or a separate instruction.
  const otherOption = request.split(/\bor\b/i).slice(1).some(part => {
    const option = part.trim().replace(/^(?:an?|on|in) /i, "");
    return option.search(dayWord) !== 0 && option.search(monthWord) !== 0 &&
      !/^(?:\d{4}|weekends?|weekdays?|open(?:ing)?|support|headlin(?:e|ing))\b/i.test(option);
  });
  // Punctuation inside the resolved place is already gone. Treat an
  // unclassified comma suffix like a note, including one after a date.
  const choices = [...request.split(/,\s*/).slice(1), ...notes];
  const alternatePlace = otherOption || choices.some(note => {
    const choice = note.trim();
    if (!choice || /^(?:thanks|thank you)(?: (?:so|very) much)?$/i.test(choice)) return false;
    if (/\b(?:back[- ]?up|fallback|alternative|second choice|plan b|other (?:option|market|city))\b/i.test(choice)) return true;
    const date = choice.replace(/^(?:or|maybe|alternatively)[, ]+/i, "");
    if (date.search(monthWord) === 0 || /^\d{1,4}\b/.test(date)) return false;
    if (/^(?:or|maybe|alternatively)\b|\b(?:also|too|as well|instead|another option|would consider)\b/i.test(choice)) return true;
    if (choice.search(dayWord) !== -1 || /\b(?:open|opening|opener|headline|headlining|support)\b/i.test(choice)) return false;
    return !/^(?:please|check|find|look|plan|prepare|draft|reach out|help|make sure|we may|may we|write)\b/i.test(choice);
  });
  const days = new Set([...request.matchAll(dayWord)].map(m => m[1]!.toLowerCase()));
  const broadDays = /\b(?:weekends?|weekdays?)\b/i.test(dates);
  const laterNight = notes.some(note => note.search(dayWord) !== -1);
  const words = request.replace(dayWord, "").replace(monthWord, "").replace(/\b\d{4}\b/g, "")
    .split(/[\s,\/]+/).filter(Boolean);
  const simpleNights = words.every(word =>
    /^(?:please|can|could|would|you|find|look|for|get|book|help|me|us|we|we['’]re|i|are|looking|need|to|an?|any|some|another|more|new|local|opening|opener|support|headlin(?:e|ing)|slots?|shows?|gigs?|on|in|during|sometime|anytime|or|and|only|nights?|evenings?|weekends?|weekdays?)$/i.test(word));
  // Request a performance role explicitly. Support with a draft, an open calendar
  // and a poster headline are unrelated. Mixed roles need a choice before drafting.
  const roles = [request, ...notes.filter(note =>
    /^(?:(?:we|i) (?:can|could|will|want to|would like to)|(?:an? )?(?:opening|support|headline|headlining) (?:slot|set)|(?:open|headline) (?:or|and) )\b/i.test(note.trim())
  )].join(". ");
  const opening = /\b(?:opening|support) (?:slots?|shows?|gigs?|sets?)\b/i.test(roles) ||
    /\b(?:we|i) (?:can|could|will|want to|would like to) open(?=$|[.,!?;]| (?:for|on|in|or|and)\b)/i.test(roles);
  const headline = /\b(?:headline|headlining) (?:slots?|shows?|gigs?|sets?)\b/i.test(roles) ||
    /\b(?:we|i) (?:can|could|will|want to|would like to) headline(?=$|[.,!?;]| (?:on|in|or|and)\b)/i.test(roles);
  const either = /\b(?:open(?:ing)?|opener|support|headlin(?:e|ing))\s*(?:\bor\b|\band\b|\/)\s*(?:open(?:ing)?|opener|support|headlin(?:e|ing))\b/i.test(roles);
  // Only explicit, unrestricted weekday lists may skip review. Ranges and exceptions stay in the original.
  const range = /\b(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?\s*(?:[-–—]|to\b|thr(?:u|ough)\b)/i;
  const limited = laterNight || (days.size > 0 && !simpleNights) || range.test(dates) || partialPeriod.test(dates) ||
    /\b(?:except\w*|cannot|cant|not|no|avoid|this|next|upcoming|coming|today|tomorrow|tonight|before|after|exclud\w*|through|until|never|without|skip|first|last|second|third|fourth|fifth|but|besides|other|apart|minus|unavailable|out|blocked|between|only if|instead|off|\d{1,2}(?:st|nd|rd|th)?)\b|n['’]t\b/i.test(text.replace(/\breach(?:ing)? out\b/gi, ""));
  // Keep an editable region even when the two-letter code needs correction.
  // The preview still requires a validated destination.
  const region = /^([^,]+), [\p{L} ]{3,}$/u.exec(city);
  return {
    city: !alternatePlace && (validCity(city) || (region && city.length <= 80 && validCity(region[1]!))) ? city : "",
    month: months.size === 1 ? bookingMonths.find(name => months.has(name.toLowerCase())) ?? "" : "",
    year: years.length === 1 && !alternateYear ? years[0]! : "",
    ...(limited && { limited: true }),
    days: limited || broadDays ? [] : bandWeekdays.flatMap((name, i) => days.has(name.toLowerCase()) ? [i] : []),
    slot: either || opening === headline ? "" : opening ? "opening" : "headline"
  };
}

type Preview = { question: string; subject?: never; body?: never } | { question?: never; subject: string; body: string };

/** No recipient, availability claim or delivery action. This text stays editable in the current band. */
export function bookingRequestPitch(plan: BookingRequest, bandName: string, today: string, signOff: string): Preview {
  const city = pitchCity(plan.city.trim());
  if (!validCity(city)) return { question: city.includes(",")
    ? "Enter one city. Use a two-letter code for the state or province."
    : "Which one city should we pitch?" };
  const month = bookingMonths.findIndex(label => label === plan.month) + 1;
  if (!month) return { question: "Which month should we ask about?" };
  if (!/^20\d{2}$/.test(plan.year)) return { question: "Which year should we ask about?" };
  const window = plan.year + "-" + String(month).padStart(2, "0");
  if (window < today.slice(0, 7)) return { question: "That month has passed. Choose a new month or year." };
  if (!plan.slot) return { question: "Do you want to open or headline?" };
  if (plan.limited) return { question: "Check the specific date or limit." };
  if (!plan.days.length) return { question: "Which nights should we ask about? Check any exceptions in your request." };
  const last = new Date(Date.UTC(Number(plan.year), month, 0)).getUTCDate();
  const first = window === today.slice(0, 7) ? Number(today.slice(8)) : 1;
  const options = Array.from({ length: last - first + 1 }, (_, i) => ({
    date: first + i, weekday: new Date(Date.UTC(Number(plan.year), month - 1, first + i)).getUTCDay()
  })).filter(day => plan.days.includes(day.weekday));
  if (!options.length) return { question: "Those nights have passed. Change the month or nights." };
  const names = bandWeekdays.filter((_, i) => options.some(day => day.weekday === i));
  const slot = plan.slot === "opening" ? "an opening slot" : "a headline show";
  const when = plan.month + " " + plan.year;
  const timing = options.length === 1
    ? names[0] + ", " + plan.month + " " + options[0]!.date + ", " + plan.year
    : (first > 1 ? "a remaining " : "a ") + join(names) + " in " + when;
  const request = slot + " in " + city + " on " + timing;
  const question = options.length === 1 ? "Are you booking that night?" : "Are you booking any of those nights?";
  return {
    subject: (plan.slot === "opening" ? "Opening slot" : "Headline show") + " in " + city + " for " + when,
    body: ["Hi,", "We're " + bandName + ". We're looking for " + request + ". " + question,
      (signOff.trim() || "Thanks,") + "\n" + bandName].join("\n\n")
  };
}

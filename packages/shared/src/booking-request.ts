import { asksToChangeDealOrHold } from "./manager-assistant";
import { isKnownMarketName } from "./region-match";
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

export type BookingCalendarSource = {
  kind: "show" | "hold" | "offer" | "confirmed" | "time_off" | "travel" | "busy";
  href: string | null;
};

export type BookingCalendar = {
  city: string;
  today: string;
  zone: string;
  nights: { date: string; sources: BookingCalendarSource[] }[];
};

export type BookingPlan = {
  request: BookingRequest;
  today: string;
  signOff: string;
  /** Missing on an incomplete request. Null means a check failed. */
  calendar?: BookingCalendar | null;
};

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

/** Keep classification and date extraction in sync, including dictated punctuation. */
export const stripDuderGreeting = (text: string) =>
  text.trim().replace(/^(?:(?:hey|hi|hello)(?:\s+|,\s*))?duder\b[\s,.!?:;…—–-]+/i, "");

/** A one-off request for a private plan. Leave status questions, follow-ups and commands on their existing routes. */
export function isBookingRequest(text: string) {
  const value = stripDuderGreeting(text).replace(/\s+/g, " ").replace(/^(?:please )?(?:(?:can|could|would) you (?:please )?)?/i, "");
  const verb = /^(?:find|look for|get (?:me|us)|book|(?:we |I )?need(?: to book)?|help (?:me|us) (?:find|book)|we(?:'re| are) looking for) /i.exec(value);
  if (!verb) return false;
  const target = value.slice(verb[0].length);
  const noun = /\b(?:opening slots?|support slots?|shows?|gigs?|headline slots?)\b/i.exec(target);
  if (!noun) return false;
  const prefix = target.slice(0, noun.index).trim();
  const tail = expandDays(expandMonths(target.slice(noun.index + noun[0].length).trim()));
  // "Find us an opener" asks for another act. A booking noun must be the
  // object itself, never a modifier in "a show promoter" or "gig insurance".
  const continuation = /^(?:in|on|at|near|around|for|by|with|during|from|before|after|this|next|today|tonight|tomorrow|sometime|anytime|please|and|to|as|where|if|that|which|without|any|early|mid|late|weekends?)\b/i;
  if (tail && !/^[.,!?;]/.test(tail) && !continuation.test(tail) && tail.search(dayWord) !== 0 && tail.search(monthWord) !== 0) return false;
  // Look for history filters on the booking object, not in background
  // supplied afterwards. Keep a preposition after a region abbreviation
  // ("D.C. from 2025") and a city prefix ("St. Louis") inside the object.
  const sentenceEnd = /[!?;]|(?<!\bSt|\bFt|\bMt)\.\s+(?!(?:from|in|at|on|within|where|that|which|we (?:played|performed) in)\b)/i;
  const first = tail.split(sentenceEnd, 1)[0] ?? "";
  const object = first.split(/(?:\s+|,\s*)(?=(?:see|check|review|prepare|draft|plan|make sure|confirm|compare|verify|ensure|research)\b)/i, 1)[0] ?? "";
  // A separate request to check holds or draft to the booking contact
  // must never reroute this private outline into an outreach command.
  const primary = verb[0] + target.slice(0, noun.index + noun[0].length) + " " + object;
  if (asksToChangeDealOrHold(primary)) return false;
  if (/\b(?:on|in|from|at|within)\b.*\b(?:calendars?|schedules?|itinerary|diary|records?|database|history|pipeline|spreadsheet|list|inbox|archives?)\b/i.test(object)) return false;
  if (/^(?:find|look for) $/i.test(verb[0]) && /\bfrom\b/i.test(object)) return false;
  if (/\b(?:played|performed|past|previous|ago|last (?:year|month|week|season|night)|used to)\b/i.test(object)) return false;
  // A relative clause describes an existing performance unless it
  // actually asks for a new opportunity. Don't guess the tense of each
  // possible verb ("paid", "made", "drew", ...).
  const description = /\b(?:that|which|where)\s+(.+)/i.exec(object)?.[1];
  if (description && !/^(?:(?:we|i|our band|the band) )?(?:can|could|will|would|might|want|need|have room|has room|fits?|works?|pays?|doesn't|won't|is looking|needs?)\b/i.test(description)) return false;
  if (/\b(?:we|i|our band|the band) (?:did|had|were|went|saw|sang|won|lost|made|paid|got|met|drew|(?!need\b)\w+ed)\b/i.test(object)) return false;
  if (/\b(?:lyrics?|setlists?|recordings?|posters?|summaries|recaps?)\b/i.test(object)) return false;
  const previous = /\blast\s+(.+)/i.exec(object)?.[1] ?? "";
  if (previous && (previous.search(monthWord) === 0 || previous.search(dayWord) === 0 ||
    /^(?:summer|spring|fall|autumn|winter|weekend)\b/i.test(previous))) return false;
  // Only language that describes the booking itself can intervene. "Book a hotel near a show" is travel.
  const modifiers = expandDays(prefix).replace(dayWord, " ").replace(monthWord, " ").split(/[\s,\/–—-]+/);
  if (!modifiers.every(word => /^(?:me|us|an?|some|more|new|another|any|local|opening|support|headline|headlining|weekend|weekday|night|and|or|to|thru|through|this|next|first|last|second|third|fourth|\d{1,2}(?:st|nd|rd|th)?)$/i.test(word) || !word) ||
      /\b(?:research|bandsintown|ticketmaster|show calendar|events in)\b/i.test(first)) return false;
  if (/^(?:find|look for) $/i.test(verb[0]) && /^(?:shows?|gigs?)$/i.test(noun[0])) {
    return /^(?:me|us|an?|some|more|new)(?: |$)/i.test(prefix);
  }
  return true;
}

// A date qualifier can follow the city directly or start a separate "in" clause.
const partialPeriod = /\b(?:early|mid|late|later|around|(?:first|second|latter|last) half|(?:week|beginning|middle|end|start) of)\b/i;
const timeBoundary = /(?:^|\s+)(?:the )?(?:sometime|anytime|any|ideally|preferably|to|please|if|where|when|because|that|which|near|at|on|for|during|this|next|today|tomorrow|tonight|upcoming|with|from|by|before|after|starting)\b/i;

// Never join two recognized markets into a single pitch, including after
// manual edits. Use the existing geographic vocabulary without geocoding.
function adjacentMarkets(value: string) {
  const name = value.split(",", 1)[0]!.trim();
  if (isKnownMarketName(name)) return false;
  const words = name.split(/\s+/);
  return words.slice(1).some((_, i) => isKnownMarketName(words.slice(0, i + 1).join(" ")) &&
    isKnownMarketName(words.slice(i + 1).join(" ")));
}

// Capitalization alone cannot distinguish a compound name from two
// destinations. Only infer conventional forms. An unfamiliar spelling
// can still be entered deliberately in the single-city editor.
function inferablePlace(value: string) {
  const name = value.split(",", 1)[0]!.trim();
  const words = name.split(/\s+/);
  if (words.length === 1 || isKnownMarketName(name)) return true;
  if (words.length === 2) {
    return /^(?:st\.?|saint|san|santa|santo|los|las|la|el|new|north|south|west|east|ft\.?|fort|mt\.?|mount|cape|port|lake|point|little|grand|palm|boca|baton|long|des|big) /i.test(name) ||
      / (?:city|beach|island|springs|falls|heights|valley|park|hills|creek|rock|rapids|bay|ridge|grove|plains|harbor|junction)$/i.test(name);
  }
  return words.length === 3 && (/^(?:north|south|west|east|new|st\.?|san|santa|salt|lake) \S+ (?:city|beach|lake|park|island|springs)$/i.test(name) ||
    /^\S+ (?:de|del|la|los|of|the) \S+$/i.test(name));
}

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
    return [name && inferablePlace(place) ? place : ""];
  });
  return cities.length === 1 ? cities[0]! : "";
}

/** Never accept two cities as one destination or paste instructions into the pitch. */
function validCity(value: string) {
  return value.length <= 80 && !adjacentMarkets(value) && /^\p{L}[\p{L}\p{M} .’'-]*(?:, [A-Za-z]{2})?$/u.test(value) &&
    !/\b(?:or|and|not|except|then|also|but|email|send|post|contact|pitch|prepare|book|check|promote|unless)\b/i.test(value.replace(/, [A-Z]{2}$/, ""));
}

// Only set aside complete background statements. Any following condition,
// even one in the same sentence, must still reach the ambiguity checks.
// This affects field inference only. The original question stays intact.
function contextOnly(note: string) {
  const text = note.trim().replaceAll("’", "'").replace(/^please /i, "");
  return /^we(?:'re| are) (?:a )?(?:\d+|two|three|four|five|six|seven|eight)[ -]piece(?: band)?$/i.test(text) ||
    /^we (?:played|performed) there (?:last (?:year|month|week|season|night)|in \d{4})$/i.test(text) ||
    /^our (?:last|previous) (?:gig|show) (?:was (?:great|sold out|a success)|went well|sold out)$/i.test(text) ||
    /^(?:also )?check (?:for conflicts with )?(?:our |the )?next (?:confirmed )?(?:show|gig|rehearsal)$/i.test(text);
}

export function parseBookingRequest(input: string): BookingRequest {
  const normalized = expandMonths(stripDuderGreeting(input).replace(/\s+/g, " ")
    .replace(/, ([A-Z])\.([A-Z])\.(?=\s|$)/g, ", $1$2"));
  const text = normalized.replace(/([.!?;]) ([^.!?;]+)/g, (clause, separator: string, note: string) =>
    contextOnly(note) ? separator : clause);
  const place = destination(text);
  // A weekday in the place name is not an instruction. Remove the entered spelling before expanding aliases.
  const at = place ? text.toLowerCase().indexOf(" in " + place.toLowerCase()) : -1;
  // A hometown or tour stop mentioned later cannot supply a missing destination.
  const city = at >= 0 && !/[.!?;]/.test(expandDays(text.slice(0, at))) ? pitchCity(place) : "";
  const dates = expandDays(at < 0 ? text : text.slice(0, at) + " " + text.slice(at + 4 + place.length));
  // Recognize only a simple, affirmative date request. A weekday in another
  // sentence or mixed with free prose may be a conflict, rehearsal or deadline.
  const [request = "", ...notes] = dates.split(/[.!?;]+/);
  // Use the same rule on either side of a separator. Only the main
  // request can supply a month, but a later option can make it ambiguous.
  const namedMonths = (part: string) => [...part.matchAll(monthWord)].flatMap(match => {
    const name = match[0].toLowerCase();
    const modal = /\b(?:we|i|they|you|he|she|it|venue|band) $/i.test(part.slice(0, match.index)) ||
      /^ (?:we|i|they|you|he|she|it|be|have|need|want|bring)\b/i.test(part.slice(match.index + name.length));
    return name === "may" && modal ? [] : [name];
  });
  const months = new Set(namedMonths(request));
  if (months.size) for (const name of notes.flatMap(namedMonths)) months.add(name);
  const years = [...new Set(request.match(/\b\d{4}\b/g) ?? [])];
  const alternateYear = years.length === 1 && notes.some(note =>
    (note.match(/\b\d{4}\b/g) ?? []).some(year => year !== years[0]));
  // The parsed place has already been removed. Require a choice for
  // unclassified alternatives even after a date, or inside an instruction.
  const choices = [...request.split(/\b(?:and|or|plus|maybe|possibly|also|perhaps|alternatively)\b|[,/]/i).slice(1), ...notes];
  // Inspect *all* text following the inferred destination, including
  // words between the city and the first date. A nearby reference is a
  // qualifier, not another selected market. The original stays visible.
  if (at >= 0) {
    const suffix = expandDays(text.slice(at + 4 + place.length)).split(/[.!?;]+/, 1)[0]?.trim() ?? "";
    const qualified = suffix.replace(/^near \p{Lu}[\p{L}'-]*(?: \p{Lu}[\p{L}'-]*){0,3}(?= in |$)/u, "");
    choices.push(qualified);
  }
  const calendarStart = [request.search(monthWord), request.search(/\b\d{4}\b/)].filter(index => index >= 0);
  if (calendarStart.length) choices.push(request.slice(Math.min(...calendarStart)));
  const backup = /\b(?:back[- ]?up|fallback|alternativ(?:e|ely)|second choice|plan b|other (?:option|market|city)|otherwise|instead|another city|would consider)\b/i;
  const alternatePlace = backup.test(dates) || choices.some(note => {
    const choice = note.trim().replaceAll("’", "'").replace(/\s+/g, " ").replace(/^(?:please )?(?:also )?/i, "");
    if (!choice || /^(?:thanks|thank you)(?: (?:so|very) much)?$/i.test(choice)) return false;
    if (/^[Ww]e(?:'re| are) from \p{Lu}[\p{L}'-]*(?: \p{Lu}[\p{L}'-]*){0,3}$/u.test(choice)) return false;
    // Require every word to be accounted for. Neither a familiar task
    // prefix nor a leading weekday can excuse an unknown destination.
    const rest = choice.replace(dayWord, " ").replace(monthWord, " ").replace(/\b\d{1,4}(?:st|nd|rd|th)?\b/g, " ");
    const terms = rest.replace(/[()]/g, " ").split(/[\s,\/–—-]+/).filter(Boolean);
    return terms.some(term =>
      !/^(?:an?|the|our|my|we|us|me|i|you|it|on|in|for|with|if|to|at|and|or|of|as|then|but|possible|this|coming|upcoming|today|tomorrow|tonight|after|before|anytime|sometime|ideally|preferably|during|around|early|mid|late|later|week|half|end|start|beginning|middle|latter|can|could|will|would|like|want|need|are|is|we're|may|be|have|who|where|that|which|any|only|there|every)$/i.test(term) &&
      !/^(?:open(?:ing)?|opener|headlin(?:e|ing)|support|slots?|shows?|sets?|gigs?|band|local|weekends?|weekdays?|nights?|evenings?|next|last|first|second|third|fourth|fifth|except|excluding|avoid|not|cannot|cant|can't|busy|booked|unavailable|rehearse|rehearsals?|family|friends|clubs?|room|celebrate|anniversary|birthday|plans?|job|play|impossible|clash|conflicts?|free|through|thru)$/i.test(term) &&
      !/^(?:please|also|check|see|fits|schedule|calendar|contacts?|venues?|know|reach|out|find|outreach|handle|replies|once|prepare|help|plan|draft|pitch|promote|promotion|poster|posts?|holds?|write|send|follow|up|make|sure|doesn't|get|booking|email|instagram|missing|lyrics|average|pays?|well|works?)$/i.test(term));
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

type Preview = { question: string; subject?: never; body?: never; dates?: never; city?: never } | { question?: never; subject: string; body: string; dates: string[]; city: string };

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
    city,
    dates: options.map(day => window + "-" + String(day.date).padStart(2, "0")),
    subject: (plan.slot === "opening" ? "Opening slot" : "Headline show") + " in " + city + " for " + when,
    body: ["Hi,", "We're " + bandName + ". We're looking for " + request + ". " + question,
      (signOff.trim() || "Thanks,") + "\n" + bandName].join("\n\n")
  };
}

/** Change only one explicit constraint on an existing local draft. Never drop exceptions. */
export function reviseBookingRequest(current: BookingRequest, message: string): BookingRequest | null {
  if (current.limited || message.length > 400) return null;
  const value = message.trim().toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ")
    .replace(/[.!]$/, "").replace(/^actually,? /, "").replace(/^please /, "")
    .replace(/^(?:make it|move it to|change it to|switch to|let's) /, "")
    .replace(/,? please$/, "").replace(/ instead$/, "");
  const when = /^([a-z]+)(?: (20\d{2}))?$/.exec(value);
  const month = bookingMonths.find(name => name.toLowerCase() === when?.[1]);
  if (month) return { ...current, month, year: when?.[2] ?? current.year };
  if (/^(?:open|(?:an? )?(?:opening|support) slot)$/.test(value)) return { ...current, slot: "opening" };
  if (/^(?:a )?headline(?: show| slot)?$/.test(value)) return { ...current, slot: "headline" };

  const nights = expandDays(value.replace(/^(?:just|only) /, "").replace(/ only$/, ""))
    .toLowerCase().split(/ (?:and|or) |, (?:and |or )?| ?[&/] ?/);
  const days = nights.map(word => bandWeekdays.findIndex(day =>
    day.toLowerCase() === word.replace(/ (?:nights?|evenings?)$/, "").replace(/s$/, "")));
  if (days.includes(-1)) return null;
  return { ...current, days: [...new Set(days)].sort((a, b) => a - b) };
}

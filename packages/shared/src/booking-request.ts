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
const trailingMonth = new RegExp("[, ]+(" + bookingMonths.join("|") + ")(?:,? +[0-9]{4})?$", "i");
const dayWord = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?\b/gi;
const join = (names: string[]) => new Intl.ListFormat("en", { type: "disjunction" }).format(names);

/** A one-off request for a private plan. Leave status questions, follow-ups and commands on their existing routes. */
export function isBookingRequest(text: string) {
  const value = text.trim().replace(/^(?:please\s+)?(?:(?:can|could|would) you (?:please )?)?/i, "");
  if (/^(?:find|look for)\s+(?:shows?|gigs?)$/i.test(value)) return false;
  return /^(?:find|get (?:me|us)|book|look for|(?:we |I )?need|help (?:me|us) (?:find|book)|we(?:'re| are) looking for)\b/i.test(value) &&
    /\b(?:opening slots?|support slots?|opener|shows?|gigs?|headline slots?)\b/i.test(value);
}

function destination(value: string) {
  const cities = value.split(/\s+in\s+/i).slice(1).flatMap(part => {
    const candidate = part.split(/\s+(?:on|for|during|this|next|tomorrow|tonight|upcoming|with|from|by|before|after|starting)\s+|[!?;]|(?<!\bSt|\bFt|\bMt)\.(?:\s+|$)/i)[0] ?? "";
    if (bookingMonths.some(label => candidate.split(" ")[0]?.toLowerCase() === label.toLowerCase())) return [];
    return [candidate.replace(trailingMonth, "").replace(/\s*,?\s+\d{4}$/, "").trim()];
  });
  return cities.length === 1 ? pitchCity(cities[0]!) : "";
}

/** Never accept two cities as one destination or paste instructions into the pitch. */
function validCity(value: string) {
  return value.length <= 80 && /^\p{L}[\p{L}\p{M} .’'-]*(?:, [A-Za-z]{2})?$/u.test(value) &&
    !/\b(?:or|and|not|except|then|also|but|email|send|post|contact|pitch|prepare|book|check|promote|unless)\b/i.test(value.replace(/, [A-Z]{2}$/, ""));
}

export function parseBookingRequest(input: string): BookingRequest {
  const text = input.trim().replace(/\s+/g, " ");
  const city = destination(text);
  const months = [...text.matchAll(monthWord)].map(m => m[0].toLowerCase());
  const years = text.match(/\b\d{4}\b/g) ?? [];
  const days = new Set([...text.matchAll(dayWord)].map(m => m[1]!.toLowerCase()));
  const opening = /\b(?:opening|opener|support)\b/i.test(text);
  const headline = /\bheadlin(?:e|ing)\b/i.test(text);
  // A specific date, exception or range must not silently become every named night in that month.
  const limited = /\b(?:except|not|no|avoid|this|next|upcoming|coming|today|tomorrow|tonight|early|late|before|after|excluding|through|until|never|without|skip|first|last|second|third|fourth|\d{1,2}(?:st|nd|rd|th)?)\b/i.test(text);
  return {
    city: validCity(city) ? city : "",
    month: months.length === 1 ? bookingMonths.find(name => name.toLowerCase() === months[0]) ?? "" : "",
    year: years.length === 1 ? years[0]! : "",
    ...(limited && { limited: true }),
    days: limited ? [] : bandWeekdays.flatMap((name, i) => days.has(name.toLowerCase()) ? [i] : []),
    slot: opening === headline ? "" : opening ? "opening" : "headline"
  };
}

type Preview = { question: string; subject?: never; body?: never } | { question?: never; subject: string; body: string };

/** No recipient, availability claim or delivery action. This text stays editable in the current band. */
export function bookingRequestPitch(plan: BookingRequest, bandName: string, today: string, signOff: string): Preview {
  const city = pitchCity(plan.city.trim());
  if (!validCity(city)) return { question: "Which one city should we pitch?" };
  const month = bookingMonths.findIndex(label => label === plan.month) + 1;
  if (!month) return { question: "Which month should we ask about?" };
  if (!/^20\d{2}$/.test(plan.year)) return { question: "Which year should we ask about?" };
  const window = plan.year + "-" + String(month).padStart(2, "0");
  if (window < today.slice(0, 7)) return { question: "That month has passed. Choose a new month or year." };
  if (!plan.slot) return { question: "Do you want to open or headline?" };
  if (plan.limited) return { question: "Your request has a specific date or limit. Check it before asking about the whole month." };
  const names = bandWeekdays.filter((_, i) => plan.days.includes(i));
  if (!names.length) return { question: "Which nights should we ask about? Check any exceptions in your request." };
  const last = new Date(Date.UTC(Number(plan.year), month, 0)).getUTCDate();
  const first = window === today.slice(0, 7) ? Number(today.slice(8)) : 1;
  const days = Array.from({ length: last - first + 1 }, (_, i) => new Date(Date.UTC(Number(plan.year), month - 1, i + first)).getUTCDay());
  if (!days.some(d => plan.days.includes(d))) return { question: "Those nights have passed. Change the month or nights." };
  const slot = plan.slot === "opening" ? "opening slot" : "headline show";
  const when = plan.month + " " + plan.year;
  const request = (plan.slot === "opening" ? "an" : "a") + " " + slot + " in " + city + " on a " + join(names) + " in " + when;
  return {
    subject: (plan.slot === "opening" ? "Opening slot" : "Headline show") + " in " + city + " for " + when,
    body: ["Hi,", "We're " + bandName + ". We're looking for " + request + ". Are you booking any of those nights?",
      (signOff.trim() || "Thanks,") + "\n" + bandName].join("\n\n")
  };
}

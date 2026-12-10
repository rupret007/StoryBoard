import { dateTimeLocalToIso, instantToDateTimeLocal } from "./zoned-date-time";

const timings = [
  ["load-in", "loadInAt"], ["soundcheck", "soundcheckAt"], ["doors", "doorsAt"],
  ["set time", "setAt"], ["curfew", "curfewAt"]
] as const;
const notes = [
  ["address", "address"], ["parking", "parkingNotes"], ["hospitality", "hospitalityNotes"],
  ["guest list", "guestListNotes"], ["backline", "backline"], ["set length", "setLength"]
] as const;

export const ADVANCE_REPLY_LABELS = Object.fromEntries(
  [...timings, ...notes].map(([label, field]) => [field, label])
);

type TimeField = typeof timings[number][1];
type NoteField = typeof notes[number][1];
export type AdvanceReplyField = TimeField | NoteField;
export type AdvanceReplyValues = Partial<Record<AdvanceReplyField, string>>;
type RecordedAdvance = {
  startsAt: string | null;
  timezone: string | null;
  fields: AdvanceReplyValues;
};
const fieldsByLabel = new Map<string, AdvanceReplyField>([...timings, ...notes, ["load in", "loadInAt"], ["set", "setAt"]]);
const timeFields = new Set<AdvanceReplyField>(timings.map(([, field]) => field));
const moneyTerms = /[$€£%]|\b(?:balance|bonus|bucks|commission|cut|deposit|dollars|fee|guarantee|merch(?:andise)?|pay(?:ment)?|rate|settlement|split|tax)\b/i;
const legalTerms = /\b(?:agreements?|breach|cancel\w*|contracts?|force majeure|governing law|hold\b.*\bharmless|indemn\w*|insurance|jurisdiction|legal|liabilit\w*|penalt(?:y|ies)|terms and conditions|waiv\w*)\b/i;

function timeValue(raw: string, showDate: string, timezone: string) {
  const match = /^(?:(\d{4}-\d{2}-\d{2})[ T])?(.*)$/.exec(raw);
  const day = match?.[1] ?? showDate;
  const clock = match?.[2]?.toLowerCase().replace(/([ap])\.m\.?$/i, "$1m").trim() ?? "";
  const twelveHour = /^(1[0-2]|[1-9])(?::([0-5]\d))?\s*(am|pm)$/.exec(clock);
  const twentyFourHour = /^([01]\d|2[0-3]):[0-5]\d$/.test(clock) ? clock : null;
  const time = twelveHour
    ? `${String(Number(twelveHour[1]) % 12 + (twelveHour[3] === "pm" ? 12 : 0)).padStart(2, "0")}:${twelveHour[2] ?? "00"}`
    : twentyFourHour;
  if (!time || day < showDate) return null;
  const parsed = dateTimeLocalToIso(`${day}T${time}`, timezone);
  return parsed.ok ? parsed.value : null;
}

function noteValue(field: AdvanceReplyField, value: string) {
  const length = field === "address" ? 500 : field === "backline" || field === "hospitalityNotes" ? 3000 : 2000;
  if (!value || value.length > length || value.includes("?") || value.includes("\0")) return null;
  if (moneyTerms.test(value) || legalTerms.test(value) || /\b(?:maybe|might|probably|tbd|tentative)\b/i.test(value)) return null;
  if (field !== "setLength") return value;
  const minutes = /^(\d{1,3})\s*(?:min(?:ute)?s?)$/i.exec(value);
  return minutes && Number(minutes[1]) > 0 ? String(Number(minutes[1])) : null;
}

/** Accept only unambiguous labeled lines and preserve fields the band has already recorded. */
export function readAdvanceReply(body: string, event: RecordedAdvance) {
  const day = event.startsAt && event.timezone ? instantToDateTimeLocal(event.startsAt, event.timezone) : null;
  const start = event.startsAt ? Date.parse(event.startsAt) : NaN;
  const candidates = new Map<AdvanceReplyField, { line: string; value: string }[]>();
  const manual: string[] = [];
  for (const line of body.split(/\r?\n/).map((row) => row.trim()).filter(Boolean)) {
    const match = /^([A-Za-z][A-Za-z -]{1,24}):\s*(.+)$/.exec(line);
    const field = match && fieldsByLabel.get(match[1]!.toLowerCase().trim());
    if (!field || !match) {
      manual.push(line);
      continue;
    }
    const raw = match[2]!.trim();
    const isTime = timeFields.has(field);
    const value = isTime
      ? event.timezone && day?.ok ? timeValue(raw, day.value.slice(0, 10), event.timezone) : null
      : noteValue(field, raw);
    if (!value || (isTime && Math.abs(Date.parse(value) - start) > 12 * 3_600_000)) {
      manual.push(line);
      continue;
    }
    const prior = candidates.get(field) ?? [];
    prior.push({ line, value });
    candidates.set(field, prior);
  }

  const updates: AdvanceReplyValues = {};
  for (const [field, rows] of candidates) {
    const value = rows[0]!.value;
    const recorded = event.fields[field]?.trim();
    if (rows.some((row) => row.value !== value) || (recorded && recorded !== value)) {
      manual.push(...rows.map(({ line }) => line));
    } else if (!recorded) {
      updates[field] = value;
    }
  }

  const schedule = timings.flatMap(([, field]) => {
    const value = updates[field] ?? event.fields[field];
    return value ? [Date.parse(value)] : [];
  });
  if (schedule.some((time, index) => index > 0 && time < schedule[index - 1]!)) {
    for (const [, field] of timings) {
      if (updates[field]) {
        manual.push(...(candidates.get(field) ?? []).map(({ line }) => line));
        delete updates[field];
      }
    }
  }
  return { updates, manual };
}

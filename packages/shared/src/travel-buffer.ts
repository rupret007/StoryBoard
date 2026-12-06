/**
 * Travel-day buffer: a rule that flags back-to-back out-of-town dates in
 * different cities. It is a warning only. A hold can still be placed with
 * "hold anyway". Cities are compared after trimming and lowercasing. A date
 * with no known city, or a date in the band's home city, never triggers it.
 */
export const TRAVEL_BUFFER_DAYS = 1;
export type TravelBooking = { date: string; city: string | null };
export type TravelProblem = { date: string; city: string; label: string };

const norm = (value: string | null | undefined) => value?.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ") || null;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

export function travelBufferProblems(
  candidate: TravelBooking,
  booked: readonly TravelBooking[],
  homeCity: string | null,
  bufferDays = TRAVEL_BUFFER_DAYS
): TravelProblem[] {
  const home = norm(homeCity);
  const here = norm(candidate.city);
  // Without a home city we can't tell what is out of town, so say nothing rather than guess.
  if (!home || !here || here === home || !/^\d{4}-\d{2}-\d{2}$/.test(candidate.date)) return [];
  const out: TravelProblem[] = [];
  for (const row of booked) {
    const there = norm(row.city);
    const city = row.city?.trim();
    if (!there || !city || there === home || there === here) continue;
    const gap = dayDiff(candidate.date, row.date);
    if (gap === 0 || Math.abs(gap) > bufferDays) continue;
    if (out.some((problem) => problem.date === row.date && norm(problem.city) === there)) continue;
    const when = gap > 0 ? (gap === 1 ? "the night before" : `${gap} nights before`) : (gap === -1 ? "the night after" : `${-gap} nights after`);
    out.push({ date: row.date, city, label: `Travel day: show in ${city} ${when}` });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

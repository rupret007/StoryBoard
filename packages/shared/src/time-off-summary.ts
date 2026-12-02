export const timeOffWeekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export type TimeOffPattern = { frequency: "weekly" | "monthly"; weekday?: number | null; dayOfMonth?: number | null };

export function timeOffSummary(rule: TimeOffPattern) {
  if (rule.frequency === "weekly") return `Every ${timeOffWeekdays[rule.weekday!]}`;
  const day = rule.dayOfMonth!;
  const suffix = day >= 11 && day <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[day % 10] ?? "th";
  return `Monthly on the ${day}${suffix}`;
}

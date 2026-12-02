import { timeOffSummary, type TimeOffPattern } from "@storyboard/shared";
import { z } from "zod";
import { calendarDate, dateOnly } from "./member-unavailability";

const bandMemberId = z.string().min(1);
const fields = { bandMemberId, startsOn: calendarDate, untilOn: calendarDate.optional(), note: z.string().max(200).trim().optional() };
export const timeOffRuleCreate = z.discriminatedUnion("frequency", [
  z.strictObject({ ...fields, frequency: z.literal("weekly"), weekday: z.int().min(0).max(6) }),
  z.strictObject({ ...fields, frequency: z.literal("monthly"), dayOfMonth: z.int().min(1).max(31) })
]).refine(({ startsOn, untilOn }) => !untilOn || startsOn <= untilOn, "Until must be on or after From");
export const timeOffRuleQuery = z.strictObject({ bandMemberId: bandMemberId.optional() });
export type TimeOffRuleCreate = z.infer<typeof timeOffRuleCreate>;

type RuleDates = { startsOn: string; untilOn?: string | null };
type Rule = TimeOffPattern & RuleDates & { id: string; bandMemberId: string; note: string | null; bandMember: { name: string } };

export function ruleOccurs(rule: TimeOffPattern & RuleDates, day: string) {
  if (day < rule.startsOn || (rule.untilOn && day > rule.untilOn)) return false;
  const date = new Date(day);
  if (Number.isNaN(date.getTime()) || dateOnly(date) !== day) return false;
  // Days 29–31 are skipped in months without that date.
  return rule.frequency === "monthly" ? date.getUTCDate() === rule.dayOfMonth : date.getUTCDay() === rule.weekday;
}

export function expandRules(rules: Rule[], fromDay: string, toDay: string) {
  if (!rules.length) return [];
  const blocks = [];
  const cursor = new Date(fromDay);
  for (let offset = 0; offset < 400 && cursor.getUTCFullYear() <= 9999; offset++, cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const day = dateOnly(cursor);
    if (day > toDay) break;
    for (const rule of rules) {
      if (ruleOccurs(rule, day)) {
        const { id: ruleId, bandMemberId, note, bandMember } = rule;
        blocks.push({ id: `rule:${ruleId}:${day}`, ruleId, bandMemberId, startsOn: day, endsOn: day, note, bandMember,
          source: "time_off" as const, recurring: true as const, summary: timeOffSummary(rule) });
      }
    }
  }
  return blocks;
}

export function ruleDates<T extends { startsOn: Date; untilOn: Date | null }>(row: T) {
  return { ...row, startsOn: dateOnly(row.startsOn), untilOn: row.untilOn && dateOnly(row.untilOn) };
}

/**
 * The band's booking rules and playbook (approved answers). Every value starts
 * empty: StoryBoard never invents a fee, a radius or a goal for a band. An
 * unset rule is reported as "not set", never treated as a pass or a fail.
 *
 * Pure helpers; the API stores the rules and feeds them in.
 */
import { z } from "zod";
import { bookingCopyLintViolations } from "./booking-cadence";

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export type PlaybookEntry = { topic: string; answer: string };

export type BandRules = {
  currency: string;
  feeFloorMinor: number | null;
  maxDriveMinutes: number | null;
  /** 0 = Sunday … 6 = Saturday. Empty means no preference recorded. */
  preferredNights: number[];
  setLengthMinutes: number | null;
  backlineNotes: string | null;
  merchCutPercent: number | null;
  showsPerMonthGoal: number | null;
  regions: string[];
  playbook: PlaybookEntry[];
};

/** Safe defaults: nothing set. */
export const EMPTY_BAND_RULES: BandRules = {
  currency: "USD", feeFloorMinor: null, maxDriveMinutes: null, preferredNights: [], setLengthMinutes: null,
  backlineNotes: null, merchCutPercent: null, showsPerMonthGoal: null, regions: [], playbook: []
};

const playbookEntry = z.object({
  topic: z.string().trim().min(1).max(200),
  answer: z.string().trim().min(1).max(4000)
}).strict();

export const bandRulesPatchSchema = z.object({
  currency: z.string().regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()),
  feeFloorMinor: z.number().int().min(0).max(2_147_483_647).nullable(),
  maxDriveMinutes: z.number().int().min(0).max(2880).nullable(),
  preferredNights: z.array(z.number().int().min(0).max(6)).max(7)
    .refine((nights) => new Set(nights).size === nights.length, { message: "List each night once" })
    .transform((nights) => [...nights].sort((a, b) => a - b)),
  setLengthMinutes: z.number().int().min(1).max(600).nullable(),
  backlineNotes: z.string().trim().max(2000).nullable().transform((value) => value || null),
  merchCutPercent: z.number().int().min(0).max(100).nullable(),
  showsPerMonthGoal: z.number().int().min(0).max(60).nullable(),
  regions: z.array(z.string().trim().min(1).max(100)).max(20)
    .refine((regions) => new Set(regions.map((region) => region.toLowerCase())).size === regions.length, { message: "List each region once" }),
  playbook: z.array(playbookEntry).max(50)
}).partial().strict()
  .refine((value) => Object.keys(value).length > 0, { message: "Change at least one rule" })
  .superRefine((value, context) => {
    // Approved answers go into drafts to venues, so they follow the same neutral-copy rule as every booking template.
    for (const [index, entry] of (value.playbook ?? []).entries()) {
      for (const field of ["topic", "answer"] as const) {
        const found = bookingCopyLintViolations(entry[field]);
        if (found.length) context.addIssue({ code: "custom", path: ["playbook", index, field], message: `Use neutral wording (${found.join(", ")})` });
      }
    }
    if (value.backlineNotes) {
      const found = bookingCopyLintViolations(value.backlineNotes);
      if (found.length) context.addIssue({ code: "custom", path: ["backlineNotes"], message: `Use neutral wording (${found.join(", ")})` });
    }
  });
export type BandRulesPatch = z.infer<typeof bandRulesPatchSchema>;

/** Stored playbook JSON back to entries; anything malformed is dropped, never guessed at. */
export function readPlaybook(value: unknown): PlaybookEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const parsed = playbookEntry.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

export type RuleCheckStatus = "ok" | "warn" | "unset" | "unknown";
export type RuleCheck = { rule: "fee_floor" | "night" | "drive" | "set_length"; status: RuleCheckStatus; message: string };
export type OfferForRules = {
  feeMinor: number | null;
  currency: string | null;
  /** YYYY-MM-DD */
  date: string | null;
  driveMinutes?: number | null;
  setLengthMinutes?: number | null;
};

function money(amountMinor: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amountMinor / 100);
  } catch {
    return `${currency} ${(amountMinor / 100).toFixed(2)}`;
  }
}

function weekday(day: string) {
  const time = Date.parse(`${day}T12:00:00.000Z`);
  return Number.isFinite(time) && /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(time).getUTCDay() : null;
}

/**
 * Check an offer against the band's rules. "warn" means a person should look
 * before saying yes; money below the floor always needs a person.
 */
export function bandRuleChecks(offer: OfferForRules, rules: BandRules): { checks: RuleCheck[]; needsPerson: boolean } {
  const checks: RuleCheck[] = [];

  if (rules.feeFloorMinor === null) checks.push({ rule: "fee_floor", status: "unset", message: "No fee floor set." });
  else if (offer.feeMinor === null) checks.push({ rule: "fee_floor", status: "unknown", message: "No fee in the offer yet." });
  else if (offer.currency && offer.currency.toUpperCase() !== rules.currency) {
    checks.push({ rule: "fee_floor", status: "warn", message: `The offer is in ${offer.currency.toUpperCase()}; your floor is in ${rules.currency}. Compare by hand.` });
  } else if (offer.feeMinor < rules.feeFloorMinor) {
    checks.push({ rule: "fee_floor", status: "warn", message: `${money(offer.feeMinor, rules.currency)} is below your floor of ${money(rules.feeFloorMinor, rules.currency)}.` });
  } else checks.push({ rule: "fee_floor", status: "ok", message: `At or above your floor of ${money(rules.feeFloorMinor, rules.currency)}.` });

  if (!rules.preferredNights.length) checks.push({ rule: "night", status: "unset", message: "No preferred nights set." });
  else {
    const night = offer.date ? weekday(offer.date) : null;
    if (night === null) checks.push({ rule: "night", status: "unknown", message: "No date in the offer yet." });
    else if (rules.preferredNights.includes(night)) checks.push({ rule: "night", status: "ok", message: `${WEEKDAY_NAMES[night]} is one of your nights.` });
    else checks.push({ rule: "night", status: "warn", message: `${WEEKDAY_NAMES[night]} is not one of your usual nights.` });
  }

  if (rules.maxDriveMinutes === null) checks.push({ rule: "drive", status: "unset", message: "No drive limit set." });
  else if (offer.driveMinutes == null) checks.push({ rule: "drive", status: "unknown", message: "Drive time to this venue is not recorded." });
  else if (offer.driveMinutes > rules.maxDriveMinutes) checks.push({ rule: "drive", status: "warn", message: `${offer.driveMinutes} minutes away; your limit is ${rules.maxDriveMinutes}.` });
  else checks.push({ rule: "drive", status: "ok", message: `Within your ${rules.maxDriveMinutes}-minute drive limit.` });

  if (rules.setLengthMinutes === null) checks.push({ rule: "set_length", status: "unset", message: "No set length set." });
  else if (offer.setLengthMinutes == null) checks.push({ rule: "set_length", status: "unknown", message: "Set length not in the offer yet." });
  else if (offer.setLengthMinutes > rules.setLengthMinutes) checks.push({ rule: "set_length", status: "warn", message: `They asked for ${offer.setLengthMinutes} minutes; your usual set is ${rules.setLengthMinutes}.` });
  else checks.push({ rule: "set_length", status: "ok", message: `Fits your ${rules.setLengthMinutes}-minute set.` });

  return { checks, needsPerson: checks.some((check) => check.status === "warn") };
}

/** Plain lines for a person reviewing a draft or a call briefing. Only rules the band set appear. */
export function bandRulesFacts(rules: BandRules): string[] {
  const facts: string[] = [];
  if (rules.feeFloorMinor !== null) facts.push(`Fee floor: ${money(rules.feeFloorMinor, rules.currency)}`);
  if (rules.preferredNights.length) facts.push(`Preferred nights: ${rules.preferredNights.map((night) => WEEKDAY_NAMES[night]).join(", ")}`);
  if (rules.maxDriveMinutes !== null) facts.push(`Drive limit: ${rules.maxDriveMinutes} minutes`);
  if (rules.setLengthMinutes !== null) facts.push(`Set length: ${rules.setLengthMinutes} minutes`);
  if (rules.backlineNotes) facts.push(`Backline: ${rules.backlineNotes}`);
  if (rules.merchCutPercent !== null) facts.push(`Merch cut the band accepts: up to ${rules.merchCutPercent}%`);
  if (rules.showsPerMonthGoal !== null) facts.push(`Goal: ${rules.showsPerMonthGoal} shows a month`);
  if (rules.regions.length) facts.push(`Regions: ${rules.regions.join(", ")}`);
  return facts;
}

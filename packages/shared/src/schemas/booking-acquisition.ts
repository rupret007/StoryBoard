import { z } from "zod";
import { sanitizeOperatorHref } from "../operator-href";

export const bookingProspectKinds = [
  "venue",
  "festival",
  "private_event",
  "corporate_event"
] as const;

export const bookingProspectStatuses = [
  "discovered",
  "qualified",
  "disqualified",
  "converted"
] as const;

export const bookingCampaignStatuses = ["draft", "active", "closed"] as const;
export const bookingMarketSprintStatuses = [
  "draft",
  "active",
  "completed",
  "abandoned"
] as const;
export const bookingCampaignDeliveryModes = [
  "draft_only",
  "send_on_execution"
] as const;
export const bookingRecipientOutcomeKinds = [
  "no_response",
  "wrong_fit",
  "date_unavailable",
  "budget",
  "booked_elsewhere",
  "other"
] as const;

export const bookingCampaignRecipientStatuses = [
  "needs_contact",
  "ready",
  "approval_requested",
  "drafted",
  "sent",
  "replied",
  "declined",
  "booked"
] as const;

const nullableText = z.string().trim().max(4_000).nullable().optional();
const nullableUrl = z.string().trim().url().max(2_000).nullable().optional();
const nullablePositiveInt = z.int().positive().max(1_000_000).nullable().optional();
const nullableId = z.string().trim().min(1).max(128).nullable().optional();
const isoDate = z.string().datetime({ offset: true });
export const defaultPreferredShowDays = [4, 5, 6] as const;

export const outreachWritingRulesSchema = z.object({
  concise: z.boolean().default(true),
  plainEnglish: z.boolean().default(true),
  noEmDashes: z.boolean().default(true),
  customNotes: z.string().trim().max(1000).optional()
});

export const artistBookingProfileSchema = z
  .object({
    activePromoTitle: nullableText,
    activePromoUrl: z.httpUrl().max(2000).nullish(),
    showSwapMarket: nullableText,
    setLengthMinutes: z.int().positive().max(1440).nullish(),
    changeoverMinutes: z.int().min(0).max(1440).nullish(),
    outreachWritingRules: outreachWritingRulesSchema.nullish(),
    homeCity: nullableText,
    homeRegion: nullableText,
    homeCountry: nullableText,
    genres: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
    targetCapacityMin: nullablePositiveInt,
    targetCapacityMax: nullablePositiveInt,
    bookingPitch: nullableText,
    pressKitUrl: nullableUrl,
    liveVideoUrl: nullableUrl,
    preferredShowDays: z.array(z.int().min(0).max(6)).max(7)
      .refine((days) => new Set(days).size === days.length, "Choose each night at most once.").optional(),
    typicalDraw: z.int().min(0).max(100_000).nullable().optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    const min = value.targetCapacityMin;
    const max = value.targetCapacityMax;
    if ((min == null) !== (max == null)) {
      ctx.addIssue({
        code: "custom",
        path: [min == null ? "targetCapacityMin" : "targetCapacityMax"],
        message: "Target capacity needs both a minimum and maximum."
      });
    }
    if (min != null && max != null && min > max) {
      ctx.addIssue({
        code: "custom",
        path: ["targetCapacityMax"],
        message: "Target capacity maximum must be at least the minimum."
      });
    }
  });

const prospectFields = {
  kind: z.enum(bookingProspectKinds),
  status: z.enum(bookingProspectStatuses).optional(),
  name: z.string().trim().min(1).max(240),
  city: z.string().trim().min(1).max(120),
  region: nullableText,
  country: nullableText,
  capacity: nullablePositiveInt,
  websiteUrl: nullableUrl,
  notes: nullableText,
  sourceSystem: z.string().trim().min(1).max(80).nullable().optional(),
  sourceRef: z.string().trim().min(1).max(240).nullable().optional(),
  sourceMetadata: z.record(z.string(), z.unknown()).nullable().optional(),
  venueId: nullableId,
  contactId: nullableId,
  opportunityId: nullableId,
  marketSprintId: nullableId
};

function sourcePairCheck(
  value: {
    sourceSystem?: string | null | undefined;
    sourceRef?: string | null | undefined;
  },
  ctx: z.RefinementCtx
) {
  if ((value.sourceSystem == null) !== (value.sourceRef == null)) {
    ctx.addIssue({
      code: "custom",
      path: [value.sourceSystem == null ? "sourceSystem" : "sourceRef"],
      message: "Source system and source reference must be provided together."
    });
  }
}

export const bookingProspectCreateSchema = z
  .object(prospectFields)
  .strict()
  .superRefine(sourcePairCheck);

export const bookingProspectPatchSchema = z
  .object({
    kind: z.enum(bookingProspectKinds).optional(),
    status: z.enum(bookingProspectStatuses).optional(),
    name: z.string().trim().min(1).max(240).optional(),
    city: z.string().trim().min(1).max(120).optional(),
    region: nullableText,
    country: nullableText,
    capacity: nullablePositiveInt,
    websiteUrl: nullableUrl,
    notes: nullableText,
    sourceSystem: z.string().trim().min(1).max(80).nullable().optional(),
    sourceRef: z.string().trim().min(1).max(240).nullable().optional(),
    sourceMetadata: z.record(z.string(), z.unknown()).nullable().optional(),
    venueId: nullableId,
    contactId: nullableId,
    opportunityId: nullableId,
    marketSprintId: nullableId
  })
  .strict();

export const bookingProspectDiscoverSchema = z
  .object({
    city: z.string().trim().min(1).max(120),
    region: z.string().trim().min(1).max(120).optional(),
    country: z.string().trim().min(1).max(120).optional(),
    keyword: z.string().trim().min(1).max(160).optional()
  })
  .strict();

export const bookingProspectConversionSchema = z
  .object({
    contactId: nullableId,
    contact: z
      .object({
        fullName: z.string().trim().min(1).max(160),
        role: nullableText,
        email: z.string().trim().email().max(320).nullable().optional(),
        phone: nullableText,
        notes: nullableText
      })
      .strict()
      .optional(),
    opportunityTitle: z.string().trim().min(1).max(240).optional(),
    targetDate: isoDate.nullable().optional(),
    marketNotes: nullableText
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.contactId != null && value.contact != null) {
      ctx.addIssue({
        code: "custom",
        path: ["contact"],
        message: "Choose an existing contact or provide a new contact, not both."
      });
    }
  });

export const bookingProspectContactSchema = z
  .object({
    contactId: nullableId,
    contact: z
      .object({
        fullName: z.string().trim().min(1).max(160),
        role: nullableText,
        email: z.string().trim().email().max(320),
        phone: nullableText,
        notes: nullableText
      })
      .strict()
      .optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.contactId == null) === (value.contact == null)) {
      ctx.addIssue({
        code: "custom",
        path: ["contact"],
        message: "Choose an existing contact or provide one new buyer/promoter."
      });
    }
  });

export const bookingTemplateVariables = [
  "artistName",
  "contactName",
  "prospectName",
  "market",
  "bookingPitch",
  "pressKitUrl",
  "openDates",
  "bandFacts",
  "liveVideoUrl"
] as const;

export type BookingTemplateVariable = (typeof bookingTemplateVariables)[number];
export type BookingTemplateValues = Record<BookingTemplateVariable, string>;

export const pitchTemplateKinds = ["pitch_first", "pitch_followup"] as const;
export type PitchTemplateKind = (typeof pitchTemplateKinds)[number];

export function isPitchTemplateKind(kind: string): kind is PitchTemplateKind {
  return kind === "pitch_first" || kind === "pitch_followup";
}

const firstPitchSubject = "Booking inquiry from {{artistName}}";
const followUpSubject = "Following up with {{artistName}}";

export const starterPitchTemplates = [
  {
    kind: "pitch_first",
    name: "First pitch",
    bodyTemplate: `Subject: ${firstPitchSubject}

Hi {{contactName}},

We're looking to play in {{market}}.

{{bookingPitch}}

{{bandFacts}}

Could we open a show you already have booked at {{prospectName}}?
{{openDates}}

{{pressKitUrl}}
{{liveVideoUrl}}

Thanks,
{{artistName}}`
  },
  {
    kind: "pitch_followup",
    name: "Follow-up pitch",
    bodyTemplate: `Subject: ${followUpSubject}

Hi {{contactName}},

I'm following up on our booking inquiry for {{prospectName}}. Are you considering acts for any upcoming dates?
{{openDates}}

Thanks,
{{artistName}}`
  }
] as const;

export function splitPitchTemplate(kind: PitchTemplateKind, template: string) {
  // Store the subject in the first line of DocumentTemplate.bodyTemplate.
  // Earlier body-only versions use the default subject for their kind.
  const header = /^Subject:[ \t]*([^\r\n]*)(?:\r?\n|$)/i.exec(template);
  return {
    subjectTemplate: header ? header[1]!.trim() : kind === "pitch_first" ? firstPitchSubject : followUpSubject,
    bodyTemplate: template.slice(header?.[0].length ?? 0).trim()
  };
}

const templateToken = /{{\s*([^{}]+?)\s*}}/g;

export function templateVariableErrors(template: string): string[] {
  const errors: string[] = [];
  for (const token of template.matchAll(templateToken)) {
    const variable = token[1]!.trim();
    if (!(bookingTemplateVariables as readonly string[]).includes(variable)) {
      errors.push(`Unknown template variable: ${variable}`);
    }
  }
  if (template.includes("{{") && !templateToken.test(template)) {
    errors.push("Template contains an unclosed variable.");
  }
  templateToken.lastIndex = 0;
  return errors;
}

export function renderBookingTemplate(
  template: string,
  values: BookingTemplateValues
): string {
  const errors = templateVariableErrors(template);
  if (errors.length > 0) {
    throw new Error(errors.join(" "));
  }
  return template.replace(templateToken, (_, raw: string) => {
    return values[raw.trim() as BookingTemplateVariable] ?? "";
  });
}

export function renderBookingPitchText(template: string, values: BookingTemplateValues): string {
  return tidyPitchText(renderBookingTemplate(template, values));
}

function tidyPitchText(text: string): string {
  return text
    .replaceAll(/[\u2013\u2014]/g, "-")
    .replaceAll(/[ \t]+(?=\r?$)/gm, "")
    .replaceAll(/(?:\r?\n){3,}/g, "\n\n")
    .trim();
}

const emptyPressKitLine = /^[ \t]*(?:Press kit|EPK):[ \t]*[.!?]?[ \t]*$/gim;

export function renderBookingPitch(
  { subjectTemplate, bodyTemplate }: { subjectTemplate: string; bodyTemplate: string },
  values: BookingTemplateValues,
  kind: PitchTemplateKind = "pitch_first"
) {
  if (kind !== "pitch_first") {
    return {
      subject: renderBookingPitchText(subjectTemplate, values),
      body: renderBookingPitchText(bodyTemplate, values)
    };
  }

  const pressKitUrl = sanitizeOperatorHref(values.pressKitUrl) ?? "";
  const pitchValues = { ...values, pressKitUrl };
  const subject = renderBookingPitchText(subjectTemplate, pitchValues);
  const body = renderBookingPitchText(bodyTemplate, pitchValues);
  if (!pressKitUrl) return { subject, body: tidyPitchText(body.replaceAll(emptyPressKitLine, "")) };
  if (!body) return { subject, body };

  const escapedUrl = pressKitUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Match the whole URL so a link to a different page on the same site stays intact.
  const linkStart = String.raw`(?<![^\s<>"'(\[:])`;
  const linkEnd = String.raw`(?=[.,;:!?]*(?:$|[\s<>"')\]}]))`;
  const linkOnlyLine = String.raw`^[ \t]*(?:(?:Press kit|EPK|Live video):[ \t]*)?${escapedUrl}[.!?]?[ \t]*$`;
  const inlineLink = linkStart + escapedUrl + linkEnd;
  const link = new RegExp(linkOnlyLine + "|" + inlineLink, "gm");
  let included = false;
  const keepFirst = (match: string) => {
    if (included) return "";
    included = true;
    return match;
  };
  const bodyOnce = tidyPitchText(body.replaceAll(link, keepFirst));
  const subjectWithoutLink = tidyPitchText(subject.replaceAll(link, ""));
  return {
    subject: subjectWithoutLink || (subject ? "Booking inquiry" : ""),
    body: included ? bodyOnce : body + "\n\nPress kit: " + pressKitUrl
  };
}

const openDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC", weekday: "short", month: "short", day: "numeric"
});

export function formatBookingOpenDate(date: string): string {
  return openDateFormatter.format(new Date(date));
}

const campaignFields = {
  name: z.string().trim().min(1).max(160),
  status: z.enum(bookingCampaignStatuses).optional(),
  dateWindowStart: isoDate.nullable().optional(),
  dateWindowEnd: isoDate.nullable().optional(),
  subjectTemplate: z.string().trim().min(1).max(240),
  bodyTemplate: z.string().trim().min(1).max(12_000),
  defaultFollowUpDays: z.int().min(1).max(90).optional(),
  deliveryMode: z.enum(bookingCampaignDeliveryModes).optional(),
  marketSprintId: nullableId
};

const sprintFields = {
  name: z.string().trim().min(1).max(160),
  city: z.string().trim().min(1).max(120),
  region: nullableText,
  country: nullableText,
  targetDateWindowStart: isoDate.nullable().optional(),
  targetDateWindowEnd: isoDate.nullable().optional(),
  targetQualifiedCount: nullablePositiveInt,
  targetOutreachCount: nullablePositiveInt,
  targetBookedCount: nullablePositiveInt,
  status: z.enum(bookingMarketSprintStatuses).optional()
};

function sprintWindowCheck(
  value: { targetDateWindowStart?: string | null | undefined; targetDateWindowEnd?: string | null | undefined },
  ctx: z.RefinementCtx
) {
  if (value.targetDateWindowStart && value.targetDateWindowEnd && new Date(value.targetDateWindowStart) > new Date(value.targetDateWindowEnd)) {
    ctx.addIssue({ code: "custom", path: ["targetDateWindowEnd"], message: "Sprint date window end must be on or after its start." });
  }
}

export const bookingMarketSprintCreateSchema = z.object(sprintFields).strict().superRefine(sprintWindowCheck);
export const bookingMarketSprintPatchSchema = z.object({
  name: sprintFields.name.optional(), city: sprintFields.city.optional(), region: nullableText,
  country: nullableText, targetDateWindowStart: isoDate.nullable().optional(),
  targetDateWindowEnd: isoDate.nullable().optional(), targetQualifiedCount: nullablePositiveInt,
  targetOutreachCount: nullablePositiveInt, targetBookedCount: nullablePositiveInt,
  status: z.enum(bookingMarketSprintStatuses).optional()
}).strict().superRefine(sprintWindowCheck);

function templateCheck(
  value: {
    subjectTemplate?: string | undefined;
    bodyTemplate?: string | undefined;
    dateWindowStart?: string | null | undefined;
    dateWindowEnd?: string | null | undefined;
  },
  ctx: z.RefinementCtx
) {
  for (const key of ["subjectTemplate", "bodyTemplate"] as const) {
    if (value[key] === undefined) continue;
    for (const message of templateVariableErrors(value[key]!)) {
      ctx.addIssue({ code: "custom", path: [key], message });
    }
  }
  if (
    value.dateWindowStart != null &&
    value.dateWindowEnd != null &&
    new Date(value.dateWindowStart) > new Date(value.dateWindowEnd)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["dateWindowEnd"],
      message: "Campaign date window end must be on or after its start."
    });
  }
}

export const bookingCampaignCreateSchema = z
  .object(campaignFields)
  .strict()
  .superRefine(templateCheck);

export const bookingCampaignPatchSchema = z
  .object({
    name: campaignFields.name.optional(),
    status: z.enum(bookingCampaignStatuses).optional(),
    dateWindowStart: isoDate.nullable().optional(),
    dateWindowEnd: isoDate.nullable().optional(),
    subjectTemplate: campaignFields.subjectTemplate.optional(),
    bodyTemplate: campaignFields.bodyTemplate.optional(),
    defaultFollowUpDays: z.int().min(1).max(90).optional(),
    deliveryMode: z.enum(bookingCampaignDeliveryModes).optional(),
    marketSprintId: nullableId
  })
  .strict()
  .superRefine(templateCheck);

export const bookingCampaignRecipientCreateSchema = z
  .object({
    prospectId: z.string().trim().min(1).max(128),
    contactId: nullableId,
    opportunityId: nullableId,
    followUpDueAt: isoDate.nullable().optional()
  })
  .strict();

export const pitchShowSchema = z.object({
  title: z.string().trim().min(1).max(300),
  date: z.iso.date(),
  time: z.iso.time({ precision: -1 }),
  timezone: z.string().trim().min(1).max(100),
  venueName: z.string().trim().min(1).max(300).optional(),
  city: z.string().trim().min(1).max(200).optional(),
  feeMinor: z.number().int().min(0).max(2_147_483_647).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  notes: z.string().trim().max(5000).optional(),
  acknowledgeConflicts: z.boolean().optional()
}).strict();

export type PitchShow = z.infer<typeof pitchShowSchema>;

export const bookingCampaignRecipientPatchSchema = z
  .object({
    contactId: nullableId,
    opportunityId: nullableId,
    outcomeNote: nullableText,
    outcomeKind: z.enum(bookingRecipientOutcomeKinds).nullable().optional(),
    followUpDueAt: isoDate.nullable().optional(),
    status: z.enum(["replied", "declined"]).optional()
  })
  .strict()
  .or(z.object({ status: z.literal("booked"), show: pitchShowSchema }).strict());

export const bookingCampaignPrepareApprovalSchema = z
  .object({
    recipientIds: z.array(z.string().trim().min(1).max(128)).min(1).max(25).optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.recipientIds &&
      new Set(value.recipientIds).size !== value.recipientIds.length
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["recipientIds"],
        message: "Each campaign recipient may appear only once."
      });
    }
  });

export type ArtistBookingProfileInput = z.infer<typeof artistBookingProfileSchema>;
export type BookingProspectCreateInput = z.infer<typeof bookingProspectCreateSchema>;
export type BookingProspectPatchInput = z.infer<typeof bookingProspectPatchSchema>;
export type BookingProspectDiscoverInput = z.infer<typeof bookingProspectDiscoverSchema>;
export type BookingProspectConversionInput = z.infer<typeof bookingProspectConversionSchema>;
export type BookingProspectContactInput = z.infer<typeof bookingProspectContactSchema>;
export type BookingCampaignCreateInput = z.infer<typeof bookingCampaignCreateSchema>;
export type BookingCampaignPatchInput = z.infer<typeof bookingCampaignPatchSchema>;
export type BookingMarketSprintCreateInput = z.infer<typeof bookingMarketSprintCreateSchema>;
export type BookingMarketSprintPatchInput = z.infer<typeof bookingMarketSprintPatchSchema>;
export type BookingCampaignRecipientCreateInput = z.infer<typeof bookingCampaignRecipientCreateSchema>;
export type BookingCampaignRecipientPatchInput = z.infer<typeof bookingCampaignRecipientPatchSchema>;
export type BookingCampaignPrepareApprovalInput = z.infer<typeof bookingCampaignPrepareApprovalSchema>;

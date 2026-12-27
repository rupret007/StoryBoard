import { z } from "zod";
import { nullableHttpsUrl, nullableSafeHttpUrl, safeHttpUrl } from "../operator-href";

const nullableId = z.string().trim().min(1).max(128).nullable().optional();
const nullableDate = z.string().datetime({ offset: true }).nullable().optional();
const money = z.number().int().nonnegative().nullable().optional();
function isIanaTimezone(value: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}
const eventTimezone = z.string().trim().min(1).max(80).refine(isIanaTimezone, "Use a valid IANA timezone such as America/Chicago").nullable().optional();
export const eventTypes = ["gig","rehearsal","studio","release","promotion","travel","meeting"] as const;
export const eventCreateSchema = z.object({ type: z.enum(eventTypes), status: z.enum(["draft","hold","confirmed","completed","cancelled"]).default("draft"), title: z.string().trim().min(1).max(240), acknowledgeConflicts: z.boolean().optional(), allowDuplicate: z.boolean().optional(), opportunityId: nullableId, venueId: nullableId, contactId: nullableId, projectId: nullableId, setlistId: nullableId, startsAt: nullableDate, endsAt: nullableDate, timezone: eventTimezone, locationName: z.string().trim().max(240).nullable().optional(), address: z.string().trim().max(500).nullable().optional(), loadInAt: nullableDate, soundcheckAt: nullableDate, doorsAt: nullableDate, setAt: nullableDate, curfewAt: nullableDate, travelNotes: z.string().trim().max(3000).nullable().optional(), hospitalityNotes: z.string().trim().max(3000).nullable().optional(), productionNotes: z.string().trim().max(3000).nullable().optional(), cancellationTerms: z.string().trim().max(3000).nullable().optional(), guaranteeMinor: money, depositMinor: money, depositDueAt: nullableDate, balanceDueAt: nullableDate, currency: z.string().trim().length(3).default("USD"), stagePlotUrl: nullableSafeHttpUrl, inputListUrl: nullableSafeHttpUrl, techRiderUrl: nullableSafeHttpUrl, hospitalityRiderUrl: nullableSafeHttpUrl, parkingNotes: z.string().trim().max(2000).nullable().optional(), guestListNotes: z.string().trim().max(2000).nullable().optional(), attendance: z.number().int().nonnegative().nullable().optional(), grossRevenueMinor: money, postShowNotes: z.string().trim().max(5000).nullable().optional(), relationshipOutcome: z.string().trim().max(1000).nullable().optional() }).strict();
export const eventLiveSetPositionSchema = z.object({ setlistItemId: z.string().trim().min(1).max(128).nullable() }).strict();
export const SHOW_STALE_WRITE_MESSAGE = "A bandmate changed this show. Your changes weren’t saved. Review the latest details before editing again.";
export const eventPatchSchema = eventCreateSchema.omit({
  attendance: true,
  grossRevenueMinor: true,
  postShowNotes: true,
  relationshipOutcome: true,
  allowDuplicate: true
}).partial().extend({
  // The factsVersion of the show the person was editing.
  expectedFactsVersion: z.string().min(1).max(64).optional(),
  // Pages opened before factsVersion existed still send this.
  expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
  status: z.enum(["draft","hold","confirmed","completed","cancelled"]).optional(),
  currency: z.string().trim().length(3).optional()
}).strict();
export const eventAfterShowPatchSchema = z.object({
  expectedUpdatedAt: z.string().datetime({ offset: true }),
  attendance: z.number().int().nonnegative().nullable(),
  grossRevenueMinor: z.number().int().nonnegative().nullable(),
  postShowNotes: z.string().trim().max(5000).nullable(),
  relationshipOutcome: z.string().trim().max(1000).nullable()
}).strict();
export const eventParticipantSchema = z.object({ bandMemberId: z.string().trim().min(1), response: z.enum(["unknown","available","tentative","unavailable"]).default("unknown"), assignment: z.string().trim().max(300).nullable().optional(), notes: z.string().trim().max(1000).nullable().optional() }).strict();
const eventScheduleFields = {
  title: z.string().trim().min(1).max(160),
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }).nullable().optional(),
  location: z.string().trim().max(240).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  sortOrder: z.number().int().min(0).max(999)
} as const;
function validateScheduleRange(value: { startsAt?: string | undefined; endsAt?: string | null | undefined }, context: z.RefinementCtx) {
  if (value.startsAt && value.endsAt && new Date(value.endsAt) <= new Date(value.startsAt)) context.addIssue({ code: "custom", path: ["endsAt"], message: "Schedule item end must be after its start" });
}
export const eventScheduleItemCreateSchema = z.object({ ...eventScheduleFields, sortOrder: eventScheduleFields.sortOrder.default(0) }).strict().superRefine(validateScheduleRange);
export const eventScheduleItemPatchSchema = z.object(eventScheduleFields).partial().strict().superRefine((value, context) => {
  if (!Object.keys(value).length) context.addIssue({ code: "custom", message: "At least one schedule change is required" });
  validateScheduleRange(value, context);
});
const songLyrics = z.string().max(20000).transform((value) => value.trim() ? value : null).nullable().optional();
export const songCreateSchema = z.object({ title: z.string().trim().min(1).max(240), durationSeconds: z.number().int().positive().max(7200).nullable().optional(), musicalKey: z.string().trim().max(30).nullable().optional(), bpm: z.number().int().min(20).max(400).nullable().optional(), leadVocalist: z.string().trim().max(160).nullable().optional(), genre: z.string().trim().max(100).nullable().optional(), notes: z.string().trim().max(2000).nullable().optional(), lyrics: songLyrics, lyricsUrl: nullableHttpsUrl, chartUrl: nullableSafeHttpUrl, active: z.boolean().default(true) }).strict();
export const songPatchSchema = songCreateSchema.partial().extend({ active: z.boolean().optional() }).strict();
const setlistItemSchema = z.object({ songId: z.string().trim().min(1).nullable().optional(), itemType: z.enum(["song","break","note"]).default("song"), label: z.string().trim().max(240).nullable().optional(), transitionNotes: z.string().trim().max(1000).nullable().optional() }).strict().superRefine((value, context) => {
  if (value.itemType === "song" && !value.songId && !value.label) context.addIssue({ code: "custom", path: ["songId"], message: "A setlist song needs a saved song or a label" });
  if (value.itemType !== "song" && value.songId) context.addIssue({ code: "custom", path: ["songId"], message: "Breaks and notes cannot link a song" });
  if (value.itemType !== "song" && !value.label) context.addIssue({ code: "custom", path: ["label"], message: "Breaks and notes need a label" });
});
const setlistFields = { name: z.string().trim().min(1).max(240), status: z.enum(["draft","active","archived"]), notes: z.string().trim().max(2000).nullable().optional(), items: z.array(setlistItemSchema).max(100) } as const;
export const setlistCreateSchema = z.object({ ...setlistFields, status: setlistFields.status.default("draft"), items: setlistFields.items.default([]) }).strict();
export const setlistPatchSchema = z.object(setlistFields).partial().extend({
  expectedUpdatedAt: z.string().datetime({ offset: true })
}).strict().superRefine((value, context) => {
  if (Object.keys(value).every((key) => key === "expectedUpdatedAt")) {
    context.addIssue({ code: "custom", message: "At least one setlist change is required" });
  }
});
export const projectCreateSchema = z.object({ type: z.enum(["release","content_campaign","tour","business"]), status: z.enum(["draft","active","completed","paused","cancelled"]).default("draft"), goalId: nullableId, name: z.string().trim().min(1).max(240), description: z.string().trim().max(3000).nullable().optional(), startsAt: nullableDate, dueAt: nullableDate, budgetMinor: money, currency: z.string().trim().length(3).default("USD"), successMetrics: z.array(z.string().trim().min(1).max(300)).max(20).default([]), assets: z.array(z.object({ label: z.string().max(200), url: safeHttpUrl }).strict()).max(50).default([]) }).strict();
export const projectPatchSchema = projectCreateSchema.partial().extend({
  status: z.enum(["draft","active","completed","paused","cancelled"]).optional(),
  currency: z.string().trim().length(3).optional(),
  successMetrics: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
  assets: z.array(z.object({ label: z.string().max(200), url: safeHttpUrl }).strict()).max(50).optional()
}).strict();
export const dealCreateSchema = z.object({ eventId: nullableId, opportunityId: nullableId, contactId: nullableId, status: z.enum(["draft","proposed","negotiating","accepted","declined","cancelled","completed"]).default("draft"), title: z.string().trim().min(1).max(240), offerAmountMinor: money, currency: z.string().trim().length(3).default("USD"), depositMinor: money, depositDueAt: nullableDate, balanceDueAt: nullableDate, performanceDate: nullableDate, terms: z.string().trim().max(10000).nullable().optional(), cancellationTerms: z.string().trim().max(5000).nullable().optional(), buyerName: z.string().trim().max(240).nullable().optional(), buyerEmail: z.string().email().nullable().optional(), expiresAt: nullableDate }).strict();
export const dealPatchSchema = dealCreateSchema.partial().extend({
  status: z.enum(["draft","proposed","negotiating","accepted","declined","cancelled","completed"]).optional(),
  currency: z.string().trim().length(3).optional()
}).strict();
export const invoiceCreateSchema = z.object({ dealOfferId: nullableId, eventId: nullableId, number: z.string().trim().min(1).max(80), recipientName: z.string().trim().min(1).max(240), recipientEmail: z.string().email().nullable().optional(), currency: z.string().trim().length(3).default("USD"), subtotalMinor: z.number().int().nonnegative(), taxMinor: z.number().int().nonnegative().default(0), dueAt: nullableDate, notes: z.string().trim().max(3000).nullable().optional() }).strict();
export const invoicePatchSchema = invoiceCreateSchema.partial().extend({
  currency: z.string().trim().length(3).optional(),
  taxMinor: z.number().int().nonnegative().optional(),
  status: z.enum(["draft","issued","partially_paid","paid","overdue","voided"]).optional()
}).strict();
export const paymentRecordSchema = z.object({ idempotencyKey: z.string().trim().min(1).max(200), amountMinor: z.number().int().positive(), currency: z.string().trim().length(3).default("USD"), method: z.string().trim().min(1).max(80), reference: z.string().trim().max(200).nullable().optional(), evidenceUrl: nullableSafeHttpUrl, receivedAt: z.string().datetime({ offset: true }) }).strict();
export const expenseCreateSchema = z.object({ eventId: nullableId, projectId: nullableId, category: z.string().trim().min(1).max(100), description: z.string().trim().min(1).max(500), amountMinor: z.number().int().positive(), currency: z.string().trim().length(3).default("USD"), incurredAt: z.string().datetime({ offset: true }), receiptUrl: nullableSafeHttpUrl }).strict().superRefine((value, ctx) => { if (!value.eventId && !value.projectId) ctx.addIssue({ code: "custom", path: ["eventId"], message: "An event or project is required." }); });
export const expensePatchSchema = z.object({ eventId: nullableId, projectId: nullableId, category: z.string().trim().min(1).max(100).optional(), description: z.string().trim().min(1).max(500).optional(), amountMinor: z.number().int().positive().optional(), currency: z.string().trim().length(3).optional(), incurredAt: z.string().datetime({ offset: true }).optional(), receiptUrl: nullableSafeHttpUrl }).strict();
export const settlementCreateSchema = z.object({ eventId: z.string().trim().min(1), currency: z.string().trim().length(3).default("USD"), grossMinor: z.number().int().nonnegative().default(0), notes: z.string().trim().max(3000).nullable().optional(), splits: z.array(z.object({ bandMemberId: z.string().trim().min(1), basisPoints: z.number().int().min(0).max(10000) }).strict()).max(50).default([]) }).strict().superRefine((value, ctx) => { if (value.splits.length && value.splits.reduce((sum, split) => sum + split.basisPoints, 0) !== 10000) ctx.addIssue({ code: "custom", path: ["splits"], message: "Member split basis points must total 10000." }); });
export const settlementPatchSchema = z.object({ grossMinor: z.number().int().nonnegative().optional(), notes: z.string().trim().max(3000).nullable().optional(), splits: z.array(z.object({ bandMemberId: z.string().trim().min(1), basisPoints: z.number().int().min(0).max(10000) }).strict()).max(50).optional() }).strict().superRefine((value, ctx) => { if (value.splits?.length && value.splits.reduce((sum, split) => sum + split.basisPoints, 0) !== 10000) ctx.addIssue({ code: "custom", path: ["splits"], message: "Member split basis points must total 10000." }); });

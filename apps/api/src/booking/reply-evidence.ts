import { LOGGED_REPLY_THREAD_PREFIX, isLoggedReplyThread, parseQuietNudgeSourceKey } from "@storyboard/shared";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { ApprovalRequest, Prisma } from "../generated/prisma/client";

type Db = Prisma.TransactionClient;
const hash = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const channel = z.enum(["email", "phone", "text", "other"]);
const report = z.object({
  channel, at: z.iso.datetime(), draft: z.string().nullable()
});
const record = z.object({
  revision: z.string(), binding: z.string(), reports: z.array(report).max(3)
});
export const reportInput = z.object({
  version: z.string().length(64), action: z.enum(["undo", "answer", "follow_up"]), channel: channel.optional()
}).strict().refine(value => (value.action === "undo") === !value.channel);

export function replyScope(artistId: string): Prisma.BookingReplyWhereInput {
  return {
    artistId,
    recipient: {
      campaign: { artistId }, prospect: { artistId },
      AND: [{ OR: [{ contactId: null }, { contact: { artistId } }] },
        { OR: [{ opportunityId: null }, { opportunity: { artistId } }] }]
    },
    AND: [{ OR: [{ opportunityId: null }, { opportunity: { artistId } }] },
      { OR: [{ deliveryId: null }, { delivery: { artistId } }] }]
  };
}

export const answerSelect = {
  id: true, artistId: true, opportunityId: true, deliveryId: true, recipientId: true,
  providerThreadId: true, providerMessageId: true, receivedAt: true, fromEmail: true,
  intent: true, createdAt: true, analysisMode: true, answerRecord: true, processingStatus: true, updatedAt: true,
  recipient: { select: {
    campaign: { select: { artistId: true } }, prospect: { select: { artistId: true, name: true } },
    contact: { select: { artistId: true, fullName: true, email: true } },
    opportunityId: true, contactId: true, prospectId: true
  } }
} as const;
type Reply = Prisma.BookingReplyGetPayload<{ select: typeof answerSelect }>;

export const replyOrder = [{ receivedAt: "desc" }, { createdAt: "desc" }, { id: "asc" }] satisfies Prisma.BookingReplyOrderByWithRelationInput[];
type Stamp = Pick<Reply, "receivedAt" | "createdAt" | "analysisMode" | "providerMessageId">;
const logged = (r: Stamp) => r.analysisMode === "logged" && r.providerMessageId.startsWith(LOGGED_REPLY_THREAD_PREFIX);

// Backdated entries share a noon timestamp. Only local records can use entry
// order to break a tie. A provider timestamp never implies a delivery order.
export function replyAfter(next: Stamp, prior: Stamp) {
  return next.receivedAt > prior.receivedAt || (next.receivedAt.getTime() === prior.receivedAt.getTime() &&
    logged(next) && logged(prior) && next.createdAt > prior.createdAt);
}

export function contactAddress(email: string | null | undefined) {
  return email?.trim().toLowerCase() || null;
}

function bindingOf(r: Reply) {
  const c = r.recipient;
  return hash([r.artistId, r.id, r.opportunityId, r.deliveryId, r.recipientId, r.providerThreadId,
    r.providerMessageId, r.receivedAt, r.fromEmail, c.opportunityId, c.contactId, c.prospectId, contactAddress(c.contact?.email)]);
}

export function reportsOf(r: Reply) {
  const parsed = record.safeParse(r.answerRecord);
  const stored = parsed.success ? parsed.data : null;
  const binding = bindingOf(r);
  const reports = stored?.reports ?? [];
  const invalid = (r.answerRecord != null && !stored) || (!!reports.length && stored?.binding !== binding);
  return { binding, reports, invalid, revision: stored?.revision ?? null };
}

const resultSchema = z.object({
  gmailMode: z.enum(["mock", "real"]),
  drafts: z.array(z.object({ draftId: z.string().trim().min(1), providerMode: z.string() })).length(1)
});
const envelope = z.object({
  bookingReplyId: z.string().optional(), quietReplyId: z.string().optional(),
  executionResult: z.unknown().optional()
});
type Legacy = { sourceKey: string | null; createdAt: Date; booking: string | null; to: string | null; thread: string | null; step: number };
type Draft = Pick<ApprovalRequest, "id" | "status" | "executionState" | "updatedAt" | "payload" | "opportunityId" | "executionAttemptedAt"> & { resolution?: string | null; earlier?: number; mismatch?: boolean };

export function draftState(row: Pick<Draft, "executionState" | "status" | "payload" | "resolution" | "executionAttemptedAt">) {
  if (row.status === "failed" || (row.status === "approved" && row.executionAttemptedAt)) {
    if (row.resolution === "no_external_effect_observed") return null;
    if (row.resolution === "external_effect_observed") return "saved";
    return "uncertain";
  }
  if (row.executionState === "unknown" || row.executionState === "attempted") return "uncertain";
  if (row.status === "executed" || row.executionState === "confirmed") {
    const result = resultSchema.safeParse(envelope.safeParse(row.payload).data?.executionResult);
    if (!result.success || result.data.gmailMode !== result.data.drafts[0]?.providerMode) return "uncertain";
    return result.data.gmailMode === "mock" ? "test" : "saved";
  }
  if (row.status === "pending" || row.status === "approved" || row.status === "proposed") return "waiting";
  return null;
}

const instructions = {
  automatic: "Automatic reply. No answer needed.",
  paused: "A newer automatic reply paused drafts and follow-ups. Check the original question.",
  waiting: "A draft is waiting in Approvals. Nothing has been sent by BandDuder.",
  saved: "Draft saved in Gmail. Check whether you sent it.",
  test: "Test draft. Nothing was sent.",
  uncertain: "Check the draft status before trying again.",
  newer: "There is a newer message. Check it before using any earlier draft.",
  changed: "The contact or booking changed. Check the answer record before following up.",
  answered: "Check the thread for new messages.",
  none: ""
};

function evidence(r: Reply, rows: Draft[], newer: boolean, tied: boolean, paused: boolean) {
  const stored = reportsOf(r);
  const last = stored.reports.at(-1);
  // Once answered, only a follow-up to this question can advance its reminder clock.
  const remaining = rows.filter(row => !stored.reports.some(item => item.draft === row.id) &&
    (Boolean(last) === (envelope.safeParse(row.payload).data?.quietReplyId === r.id)));
  const draft = remaining[0];
  const followUp = !!draft && envelope.safeParse(draft.payload).data?.quietReplyId === r.id;
  // Two older drafts can be reconciled sequentially, never through a single report.
  const pair = followUp && remaining.length === 2 && draft?.earlier === 1 && remaining[1]?.earlier === 2;
  const ambiguous = (remaining.length > 1 && !pair) || draft?.mismatch;
  const state = r.intent === "out_of_office" ? "automatic" : newer ? "newer" : stored.invalid ? "changed" : tied || ambiguous ? "uncertain"
    : draft ? draftState(draft) ?? "uncertain" : last ? "answered" : paused ? "paused" : "none";
  const version = hash([stored.binding, stored.revision, r.updatedAt, rows.map(a => [a.id, a.status, a.executionState, a.updatedAt, a.resolution])]);
  // A person can report an answer independently of multiple known drafts. Do not
  // infer which one was used, dismiss a pending approval or resolve unknown execution.
  const multiple = !last && remaining.length > 1;
  const knownDrafts = multiple && remaining.every(row => draftState(row) !== "uncertain") &&
    remaining.some(row => draftState(row) === "saved" || draftState(row) === "test");
  const canReport = state === "paused" || state === "none" || state === "saved" || state === "test" ||
    (state === "uncertain" && !tied && knownDrafts);
  const next = tied ? "Messages arrived at the same time. Check the conversation before acting."
    : multiple && canReport ? "Multiple drafts. Check the conversation and any pending approvals before reporting your answer."
    : state === "saved" && draft?.resolution === "external_effect_observed" ? "A member reported a draft. Check whether you sent it."
    : draft?.earlier && canReport ? `Follow-up draft ${draft.earlier}. ${instructions[state]}`
    : instructions[state];
  const view = {
    state, version, canUndo: Boolean(last && !newer && !tied),
    next: paused && state !== "paused" && !newer ? instructions.paused + " " + next : next,
    last: last ? { channel: last.channel, at: last.at } : null,
    followUps: Math.max(0, stored.reports.length - 1),
    report: canReport && !last && !followUp ? "answer" as const
      : canReport && !paused && last && followUp && stored.reports.length < 3 ? "follow_up" as const : null
  };
  return { view, stored, draftId: multiple ? null : draft?.id ?? null };
}

/** A legacy approval has no reply ID. Only reconcile against an already reported answer.
 * Only a manual report records a link. saveReport locks the row and rejects superseded or tied replies.
 */
function earlierDraft(row: Draft & Legacy, reply: Reply): Draft | null {
  if (row.createdAt < reply.receivedAt) return null;
  const thread = isLoggedReplyThread(reply.providerThreadId) ? null : reply.providerThreadId;
  const mismatch = row.booking !== reply.opportunityId || row.opportunityId !== reply.opportunityId ||
    row.createdAt.getTime() === reply.receivedAt.getTime() || !contactAddress(row.to) ||
    contactAddress(row.to) !== contactAddress(reply.recipient.contact?.email) || row.thread !== thread ||
    (row.step !== 1 && row.step !== 2);
  return { ...row, earlier: row.step, mismatch, payload: { ...(row.payload as object), quietReplyId: reply.id } };
}

/** Fetch only approvals linked to this page of this band's replies. Never expose a payload. */
export async function answerEvidence(db: Db, artistId: string, replies: Reply[]) {
  const byReply = new Map<string, Draft[]>();
  if (replies.length) {
    // A single array predicate avoids two JSON comparisons per visible message per approval.
    // For older drafts compare destination and thread in memory. No bodies or previews.
    const reported = new Map<string, Reply[]>();
    for (const reply of replies) {
      if (!reply.opportunityId || !reportsOf(reply).reports.length) continue;
      const group = reported.get(reply.opportunityId) ?? [];
      group.push(reply);
      reported.set(reply.opportunityId, group);
    }
    const ids = replies.map(r => r.id);
    const rows = await db.$queryRaw<(Draft & Legacy)[]>`
      SELECT id, status::text, "executionState"::text, "updatedAt", "opportunityId", "sourceKey", "createdAt",
        "executionAttemptedAt",
        (SELECT receipt.outcome::text FROM "ApprovalReconciliation" receipt
          WHERE receipt."artistId" = "ApprovalRequest"."artistId" AND receipt."approvalId" = "ApprovalRequest".id
            AND receipt."resolutionKey" = 'terminal') AS resolution,
        payload->>'quietNudgeFor' AS booking,
        CASE WHEN "sourceKey" LIKE 'quiet-nudge:%' AND NOT (payload ? 'quietReplyId') AND
          jsonb_typeof(payload->'drafts') = 'array' THEN
          CASE WHEN jsonb_array_length(payload->'drafts') = 1 THEN payload#>>'{drafts,0,message,to}' END
        END AS "to",
        CASE WHEN "sourceKey" LIKE 'quiet-nudge:%' AND NOT (payload ? 'quietReplyId')
          THEN payload#>>'{drafts,0,message,threadId}' END AS thread, payload->'step' AS step,
        jsonb_strip_nulls(jsonb_build_object(
          'bookingReplyId', payload->'bookingReplyId', 'quietReplyId', payload->'quietReplyId',
          'executionResult', jsonb_build_object(
            'gmailMode', payload#>'{executionResult,gmailMode}',
            'drafts', CASE WHEN jsonb_typeof(payload#>'{executionResult,drafts}') = 'array' THEN
              CASE WHEN jsonb_array_length(payload#>'{executionResult,drafts}') = 1 THEN
                jsonb_build_array(jsonb_build_object(
                  'draftId', payload#>'{executionResult,drafts,0,draftId}',
                  'providerMode', payload#>'{executionResult,drafts,0,providerMode}'))
              END
            END
          )
        )) AS payload
      FROM "ApprovalRequest"
      WHERE "artistId" = ${artistId} AND "actionType" = 'outbound_email_batch'
        AND (payload->>'bookingReplyId' = ANY(${ids}::text[]) OR payload->>'quietReplyId' = ANY(${ids}::text[])
          OR ("sourceKey" LIKE 'quiet-nudge:%' AND NOT (payload ? 'quietReplyId') AND
              "opportunityId" = ANY(${[...reported.keys()]}::text[])))
      ORDER BY "createdAt", id`;
    for (const row of rows) {
      const data = envelope.safeParse(row.payload).data;
      const id = data?.bookingReplyId ?? data?.quietReplyId;
      if (!draftState(row)) continue;
      const append = (key: string, item: Draft) => {
        const list = byReply.get(key) ?? [];
        list.push(item);
        byReply.set(key, list);
      };
      if (id) append(id, data?.quietReplyId && (row.step === 1 || row.step === 2)
        ? { ...row, earlier: row.step } : row);
      else {
        const nudge = parseQuietNudgeSourceKey(row.sourceKey);
        if (!nudge) continue;
        for (const reply of reported.get(nudge.opportunityId) ?? []) {
          const item = earlierDraft(row, reply);
          if (item) append(reply.id, item);
        }
      }
    }
  }
  const groups = new Map<string, Reply[]>();
  for (const r of replies) {
    for (const key of [JSON.stringify([r.recipientId, r.providerThreadId]), r.opportunityId]) {
      if (!key) continue;
      const group = groups.get(key) ?? [];
      group.push(r);
      groups.set(key, group);
    }
  }
  const superseded = new Set<string>();
  const tied = new Set<string>();
  const paused = new Set<string>();
  for (const entries of groups.values()) {
    if (entries.length < 2) continue;
    // An automatic notice pauses outbound work but cannot answer a human question.
    const group = entries.filter(r => r.intent !== "out_of_office");
    if (!group.length) continue;
    const notice = entries.filter(r => r.intent === "out_of_office")
      .reduce<Reply | null>((a, b) => !a || b.receivedAt > a.receivedAt ? b : a, null);
    if (notice) for (const r of group) if (notice.receivedAt >= r.receivedAt) paused.add(r.id);
    const newest = group.reduce((a, b) => replyAfter(b, a) ? b : a);
    const candidates = group.filter(r => !replyAfter(newest, r));
    for (const r of group) if (replyAfter(newest, r)) superseded.add(r.id);
    if (candidates.length > 1) for (const r of candidates) tied.add(r.id);
  }
  return new Map(replies.map(r => [r.id, evidence(r, byReply.get(r.id) ?? [],
    superseded.has(r.id), tied.has(r.id), paused.has(r.id))]));
}

export async function lockReply(tx: Db, artistId: string, id: string) {
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BookingReply" WHERE id = ${id} AND "artistId" = ${artistId} FOR UPDATE`;
  if (!locked.length || !await tx.bookingReply.findFirst({ where: { ...replyScope(artistId), id }, select: { id: true } })) {
    throw new NotFoundException("Booking reply not found");
  }
}

function assertScope(artistId: string, r: Reply) {
  if (r.artistId !== artistId || r.recipient.campaign.artistId !== artistId || r.recipient.prospect.artistId !== artistId ||
    (r.recipient.contact && r.recipient.contact.artistId !== artistId)) throw new NotFoundException("Booking reply not found");
}

export async function assertLatest(tx: Db, artistId: string, r: Reply, purpose: "draft" | "record" | "book" = "draft") {
  if (purpose !== "record" && r.intent === "out_of_office") throw new BadRequestException(instructions.automatic);
  const others = await tx.bookingReply.findMany({ where: {
    artistId, id: { not: r.id }, receivedAt: { gte: r.receivedAt },
    OR: [{ recipientId: r.recipientId, providerThreadId: r.providerThreadId },
      ...(r.opportunityId ? [{ opportunityId: r.opportunityId }] : [])]
  }, select: { intent: true, receivedAt: true, createdAt: true, providerMessageId: true, analysisMode: true } });
  let automatic = false;
  for (const other of others) {
    if (replyAfter(r, other)) continue;
    if (other.intent !== "out_of_office" || purpose === "draft") {
      throw new ConflictException("This conversation changed. Check the latest message.");
    }
    automatic = true;
  }
  return { automatic };
}

/** An approved reply must still belong to the original question before the provider claim. */
export async function assertReplyDraftCurrent(tx: Db, artistId: string, id: string,
  opportunityId: string | null, messages: { to: string; threadId?: string | undefined }[], coach: boolean) {
  await lockReply(tx, artistId, id);
  const r = await tx.bookingReply.findFirstOrThrow({ where: { id, artistId }, select: answerSelect });
  assertScope(artistId, r);
  // Match the offer coach's source precedence. Direct replies never inherit a booking.
  let currentBooking = r.opportunityId;
  if (coach && !currentBooking) {
    currentBooking = r.recipient.opportunityId;
    if (!currentBooking) {
      const prospect = await tx.bookingProspect.findFirst({
        where: { id: r.recipient.prospectId, artistId },
        select: { opportunity: { select: { id: true, artistId: true } } }
      });
      const linked = prospect?.opportunity;
      if (linked?.artistId === artistId) currentBooking = linked.id;
    }
  }
  await assertLatest(tx, artistId, { ...r, opportunityId: currentBooking });
  const thread = isLoggedReplyThread(r.providerThreadId) ? undefined : r.providerThreadId;
  if (messages.length !== 1 || messages[0]?.threadId !== thread || !contactAddress(messages[0]?.to) ||
      contactAddress(messages[0]?.to) !== contactAddress(r.recipient.contact?.email) ||
      currentBooking !== opportunityId || r.processingStatus === "archived") {
    throw new ConflictException("This conversation changed. Check the contact and thread before drafting.");
  }
}

export async function checkReplyDraft(tx: Db, artistId: string, reply: Reply) {
  assertScope(artistId, reply);
  await assertLatest(tx, artistId, reply);
  const status = (await answerEvidence(tx, artistId, [reply])).get(reply.id)!.view;
  if (status.state !== "none") throw new ConflictException(status.next);
}

export async function saveReport(tx: Db, artistId: string, id: string, input: z.infer<typeof reportInput>,
  actorLabel: string, operatorId: string, now = new Date()) {
  await lockReply(tx, artistId, id);
  const member = await tx.artistMembership.findUnique({ where: { operatorId_artistId: { operatorId, artistId } } });
  if (!member || member.role === "viewer") throw new ForbiddenException("Band access changed.");
  const r = await tx.bookingReply.findFirstOrThrow({ where: { artistId, id }, select: answerSelect });
  assertScope(artistId, r);
  const { view, stored, draftId } = (await answerEvidence(tx, artistId, [r])).get(id)!;
  const undo = input.action === "undo";
  const stale = () => new ConflictException("This conversation changed. Refresh the inbox and check it again.");
  if (input.version !== view.version || (undo ? !view.last : input.action !== view.report)) throw stale();
  await assertLatest(tx, artistId, r, undo || input.action === "answer" ? "record" : "draft");
  const reports = [...stored.reports];
  if (undo) reports.pop();
  else {
    if (r.receivedAt >= now || !input.channel) throw stale();
    reports.push({ at: now.toISOString(), channel: input.channel, draft: draftId });
  }
  const revision = randomUUID();
  const binding = undo && reports.length ? record.parse(r.answerRecord).binding : stored.binding;
  await tx.bookingReply.update({ where: { id, artistId }, data: { answerRecord: { revision, binding, reports } } });
  await tx.auditEvent.create({ data: { artistId, aggregateType: "BookingReply", aggregateId: id,
    action: undo ? "booking_reply.report_corrected" : "booking_reply.answer_reported",
    actorLabel, actorOperatorId: operatorId, metadata: { revision, prior: stored.revision, channel: input.channel ?? null, step: reports.length }
  } });
  return { recorded: reports.length > 0 };
}

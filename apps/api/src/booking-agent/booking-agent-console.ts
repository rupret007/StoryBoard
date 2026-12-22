import { isBookingOptedOut, type BookingAgentSettings } from "@storyboard/shared";
import { maskEmail } from "../audit/mask-email";
import type { BookingAgentAction, Prisma } from "../generated/prisma/client";
import { localDay } from "./first-pitch-history";
import { dueFollowUp, followUpHistory } from "./follow-ups";

const latestFirst = [{ createdAt: "desc" }, { id: "desc" }] satisfies Prisma.AuditEventOrderByWithRelationInput[];
const taskSource = "booking_agent_reply:";
const defined = (values: (string | null | undefined)[]) => values.filter((value): value is string => Boolean(value));
const redact = (text: string, owner: boolean) => owner ? text : maskEmail(text);
const object = (value: Prisma.JsonValue) => value && typeof value === "object" && !Array.isArray(value) ? value : {};

async function countDueFollowUps(db: Prisma.TransactionClient, artistId: string, settings: BookingAgentSettings, now: Date) {
  if (!settings.maxFollowUps) return 0;
  const [history, optOuts] = await Promise.all([
    followUpHistory(db, artistId), db.bookingOptOut.findMany({ where: { artistId } })
  ]);
  const byVenue = new Map<string, BookingAgentAction[]>();
  for (const row of history) {
    const group = byVenue.get(row.venueKey);
    if (group) group.push(row);
    else byVenue.set(row.venueKey, [row]);
  }
  let count = 0;
  for (const group of byVenue.values()) {
    const first = group.find((row) => row.kind === "first_pitch" && (row.status === "sent" || row.status === "drafted"));
    if (first && !isBookingOptedOut(first.targetEmail, optOuts) && await dueFollowUp(db, first, group, settings, now)) count++;
  }
  return count;
}

export async function consoleStatus(db: Prisma.TransactionClient, artistId: string, settings: BookingAgentSettings, now: Date) {
  const { timeZone, enabled, killSwitchEngaged, autonomyLevel, dailySendCap } = settings;
  const day = localDay(now, timeZone);
  const midnight = Date.parse(day + "T00:00:00Z");
  const range = { gte: new Date(midnight - 86_400_000), lt: new Date(midnight + 2 * 86_400_000) };
  const [actions, openEscalations, dueFollowUps] = await Promise.all([
    db.bookingAgentAction.findMany({
      where: { artistId, OR: [{ kind: "first_pitch", createdAt: range }, { updatedAt: range }] },
      select: { kind: true, status: true, createdAt: true, updatedAt: true }
    }),
    db.task.count({ where: { artistId, sourceKey: { startsWith: taskSource }, status: { not: "done" } } }),
    countDueFollowUps(db, artistId, settings, now)
  ]);
  const today = { pitched: 0, drafted: 0, approval_requested: 0, sent: 0, blocked: 0 };
  for (const { kind, status, createdAt, updatedAt } of actions) {
    if (kind === "first_pitch" && localDay(createdAt, timeZone) === day) today.pitched++;
    if (Object.hasOwn(today, status) && localDay(updatedAt, timeZone) === day) today[status as keyof typeof today]++;
  }
  return { settings: { enabled, killSwitchEngaged, autonomyLevel, timeZone, dailySendCap }, today, openEscalations, dueFollowUps };
}

export async function consoleActions(db: Prisma.TransactionClient, artistId: string, page: number, limit: number,
  owner: boolean, filters: Partial<Pick<BookingAgentAction, "kind" | "status">>) {
  const rows = await db.bookingAgentAction.findMany({
    where: { artistId, ...filters }, orderBy: latestFirst, skip: (page - 1) * limit, take: limit + 1,
    select: { id: true, kind: true, status: true, decision: true, reasons: true, subject: true, body: true,
      targetEmail: true, createdAt: true, prospectId: true, venueKey: true }
  });
  const actions = rows.slice(0, limit);
  const [prospects, venues] = await Promise.all([
    db.bookingProspect.findMany({ where: { artistId, id: { in: defined(actions.map((row) => row.prospectId)) } }, select: { id: true, name: true } }),
    db.venue.findMany({ where: { artistId, id: { in: actions.map((row) => row.venueKey) } }, select: { id: true, name: true } })
  ]);
  const names = new Map([...prospects, ...venues].map(({ id, name }) => [id, name]));
  return { page, limit, hasMore: rows.length > limit, actions: actions.map(({ subject, body, targetEmail, venueKey, prospectId, reasons, ...row }) => {
    const targetName = names.get(venueKey) ?? names.get(prospectId ?? "");
    return { ...row, subject: redact(subject, owner), body: redact(body, owner),
      reasons: Array.isArray(reasons) ? reasons.filter((code) => typeof code === "string") : [],
      targetEmail: owner ? targetEmail : targetEmail.includes("@") ? `•••@${targetEmail.split("@").at(-1)}` : "•••",
      targetName: targetName ? redact(targetName, owner) : null };
  }) };
}

export async function consoleReplies(db: Prisma.TransactionClient, artistId: string, page: number, limit: number,
  operatorId: string, owner: boolean) {
  if (!operatorId) return { page, limit, hasMore: false, replies: [] };
  const rows = await db.bookingAgentReply.findMany({
    // Keep a stale role from authorizing a private excerpt during the read.
    where: { artistId, artist: { memberships: { some: { operatorId, ...(owner && { role: "owner" as const }) } } } },
    orderBy: latestFirst, skip: (page - 1) * limit, take: limit + 1,
    select: { id: true, subject: true, snippet: owner, classification: true, status: true, escalationReason: true, receivedAt: true, createdAt: true,
      action: { select: { prospectId: true, recipientId: true } } }
  });
  const replies = rows.slice(0, limit);
  const [tasks, recipients, prospects] = await Promise.all([
    db.task.findMany({ where: { artistId, sourceKey: { in: replies.map(({ id }) => taskSource + id) } },
      select: { id: true, sourceKey: true, status: true } }),
    db.bookingCampaignRecipient.findMany({
      where: { id: { in: defined(replies.map((row) => row.action?.recipientId)) }, campaign: { artistId }, prospect: { artistId }, opportunity: { artistId } },
      select: { id: true, opportunityId: true }
    }),
    db.bookingProspect.findMany({
      where: { id: { in: defined(replies.map((row) => row.action?.prospectId)) }, artistId, opportunity: { artistId } },
      select: { id: true, opportunityId: true }
    })
  ]);
  return { page, limit, hasMore: rows.length > limit, replies: replies.map(({ action, subject, snippet, ...row }) => {
    const reviewExcerpt = owner && (row.escalationReason === "booking_owner_review" ||
      row.escalationReason === "conflicting_hold_replies" || row.escalationReason === "hold_thread_changed")
      ? snippet?.trim().slice(0, 1000) || null : null;
    const task = tasks.find(({ sourceKey }) => sourceKey === taskSource + row.id);
    const opportunityId = recipients.find(({ id }) => id === action?.recipientId)?.opportunityId ??
      prospects.find(({ id }) => id === action?.prospectId)?.opportunityId ?? null;
    return { ...row, reviewExcerpt, subject: redact(subject, owner), taskId: task?.id ?? null, taskDone: task?.status === "done", opportunityId };
  }) };
}

export async function consoleHolds(db: Prisma.TransactionClient, artistId: string, owner: boolean) {
  const holds = await db.bandEvent.findMany({
    where: { artistId, bookingAgentHoldReplyId: { not: null }, status: { in: ["hold", "confirmed", "completed", "cancelled"] } },
    select: { id: true, title: true, venueId: true, opportunityId: true, startsAt: true, timezone: true, status: true },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }]
  });
  const [venues, confirmations] = await Promise.all([
    db.venue.findMany({ where: { artistId, id: { in: defined(holds.map((row) => row.venueId)) } }, select: { id: true, name: true } }),
    db.auditEvent.findMany({ where: { artistId, aggregateType: "booking_agent", action: "show_confirmed",
      aggregateId: { in: defined(holds.map((row) => row.opportunityId)) } }, orderBy: latestFirst, select: { metadata: true } })
  ]);
  const evidenceByEvent = new Map<string, string>();
  for (const { metadata } of confirmations) {
    const { eventId, quotedLine } = object(metadata);
    if (typeof eventId === "string" && typeof quotedLine === "string" && !evidenceByEvent.has(eventId)) {
      evidenceByEvent.set(eventId, redact(quotedLine, owner));
    }
  }
  return holds.map(({ venueId, ...row }) => {
    return { ...row, title: redact(row.title, owner), venueName: redact(venues.find(({ id }) => id === venueId)?.name ?? row.title, owner),
      evidence: evidenceByEvent.get(row.id) ?? null };
  });
}

function redactMetadata(value: Prisma.JsonValue): Prisma.JsonValue {
  if (typeof value === "string") return maskEmail(value);
  if (Array.isArray(value)) return value.map(redactMetadata);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(
    ([key, child]) => [maskEmail(key), child === undefined ? null : redactMetadata(child)]));
  return value;
}

export async function consoleAudit(db: Prisma.TransactionClient, artistId: string, page: number, limit: number, owner: boolean, runs: boolean) {
  const rows = await db.auditEvent.findMany({
    where: { artistId, aggregateType: "booking_agent", ...(runs ? { action: "run_completed" } : {}) },
    orderBy: latestFirst, skip: (page - 1) * limit, take: limit + 1,
    select: { id: true, actorLabel: true, action: true, createdAt: true, metadata: true }
  });
  return { page, limit, hasMore: rows.length > limit, events: rows.slice(0, limit).map((row) => owner ? row : {
    ...row, actorLabel: row.actorLabel && maskEmail(row.actorLabel), metadata: redactMetadata(row.metadata)
  }) };
}

import { z } from "zod";
import { MANAGER_TODAY_KINDS, type ManagerTodayCandidate, type ManagerTodayKind } from "./manager-today";

/**
 * A person's say on a Today item: done (hide until it changes), snooze (hide
 * for a few days) or never suggest. Hidden items are always listed back with
 * an undo; nothing is dropped silently. Work in flight (failed sends, venue
 * and agent replies) can be snoozed but never muted.
 */
export const TODAY_FEEDBACK_STATES = ["done", "snoozed", "never"] as const;
export type TodayFeedbackState = (typeof TODAY_FEEDBACK_STATES)[number];
export const TODAY_DONE_HIDE_DAYS = 7;
export const TODAY_SNOOZE_MAX_DAYS = 7;
export const TODAY_NEVER_BLOCKED_KINDS: readonly ManagerTodayKind[] = ["reconcile_approvals", "venue_replies", "agent_replies"];

export const todayFeedbackSchema = z.object({
  key: z.string().trim().min(1).max(200),
  action: z.enum(["done", "snooze", "never"]),
  days: z.number().int().min(1).max(TODAY_SNOOZE_MAX_DAYS).optional()
}).strict().refine((value) => value.action === "snooze" || value.days === undefined, { message: "Only a snooze takes days." });
export const todayFeedbackUndoSchema = z.object({ key: z.string().trim().min(1).max(200) }).strict();

export type TodayFeedbackInput = z.infer<typeof todayFeedbackSchema>;

export type TodayFeedbackRecord = { itemKey: string; state: TodayFeedbackState; title: string; hideUntil: string | null };
export type TodayHiddenItem = { key: string; kind: ManagerTodayKind; title: string; state: TodayFeedbackState; until: string | null };

/** The kind a Today key belongs to (`kind` or `kind:recordId`), or null if unknown. */
export function todayKeyKind(key: string): ManagerTodayKind | null {
  const kind = key.split(":")[0];
  return (MANAGER_TODAY_KINDS as readonly string[]).includes(kind ?? "") ? (kind as ManagerTodayKind) : null;
}

export function todayCanMute(kind: ManagerTodayKind) {
  return !TODAY_NEVER_BLOCKED_KINDS.includes(kind);
}

/**
 * Split candidates into what Today shows and what a person hid. "Done" hides
 * an item only while its title is unchanged (new counts or names bring it
 * back) and for at most a week. "Never" is ignored for work in flight.
 */
export function applyTodayFeedback(candidates: readonly ManagerTodayCandidate[], records: readonly TodayFeedbackRecord[], now: Date) {
  const byKey = new Map(records.map((record) => [record.itemKey, record]));
  const visible: ManagerTodayCandidate[] = [];
  const hidden: TodayHiddenItem[] = [];
  for (const candidate of candidates) {
    const record = byKey.get(candidate.key);
    const until = record?.hideUntil ? Date.parse(record.hideUntil) : null;
    const active = record && (
      record.state === "never" ? todayCanMute(candidate.kind)
        : record.state === "snoozed" ? until !== null && until > now.getTime()
          : until !== null && until > now.getTime() && record.title === candidate.title
    );
    if (active && record) hidden.push({ key: candidate.key, kind: candidate.kind, title: candidate.title, state: record.state, until: record.state === "never" ? null : record.hideUntil });
    else visible.push(candidate);
  }
  hidden.sort((a, b) => a.title.localeCompare(b.title) || a.key.localeCompare(b.key));
  return { visible, hidden };
}

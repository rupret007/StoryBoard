import { z } from "zod";

/**
 * The manager "Today" list: a short, ranked list of the next things a person
 * should do for the band. Every item is either a link to the work or a
 * one-click "prepare" that only creates approvals. Nothing on this list sends.
 */
export const MANAGER_TODAY_LIMIT = 7;
export const MANAGER_TODAY_STALLED_DAYS = 14;
export const MANAGER_TODAY_HOLD_WINDOW_DAYS = 30;

export const MANAGER_TODAY_KINDS = [
  "reconcile_approvals",
  "venue_replies",
  "agent_replies",
  "approval_decisions",
  "ready_to_execute",
  "offer_waiting",
  "booking_next_action",
  "money_overdue",
  "settle_shows",
  "follow_ups_due",
  "advance_due",
  "hold_expiring",
  "promotion_due",
  "campaign_ready",
  "overdue_tasks",
  "stalled_conversations"
] as const;

export type ManagerTodayKind = (typeof MANAGER_TODAY_KINDS)[number];

/**
 * Base weight per kind. Higher shows first. Work already in flight or waiting on
 * a person outranks starting new work: a failed send to reconcile or a venue
 * that wrote back matters more than the next pitch.
 */
export const MANAGER_TODAY_WEIGHTS: Record<ManagerTodayKind, number> = {
  reconcile_approvals: 100,
  venue_replies: 95,
  agent_replies: 93,
  approval_decisions: 90,
  offer_waiting: 88,
  booking_next_action: 87,
  ready_to_execute: 86,
  money_overdue: 85,
  settle_shows: 84,
  advance_due: 82,
  follow_ups_due: 80,
  hold_expiring: 75,
  promotion_due: 74,
  campaign_ready: 70,
  overdue_tasks: 60,
  stalled_conversations: 50
};

export type ManagerTodayAction =
  | { type: "prepare_follow_ups"; label: string }
  | { type: "prepare_campaign"; campaignId: string; label: string };

export type ManagerTodayCandidate = {
  kind: ManagerTodayKind;
  /** Stable key so the same record never shows twice. */
  key: string;
  title: string;
  detail: string;
  href: string;
  count?: number;
  dueOn?: string;
  dueType?: "suggested" | "show_date";
  /** 0–9 tie-breaker inside a kind (for example days overdue, capped). */
  urgency?: number;
  action?: ManagerTodayAction;
};

export type ManagerTodayItem = ManagerTodayCandidate & { rank: number; score: number };

export type ManagerTodayList = {
  items: ManagerTodayItem[];
  /** Candidates left off because of the cap. Never silently dropped. */
  hiddenCount: number;
  limit: number;
};

function clampUrgency(value: number | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(9, Math.floor(value)));
}

type RankedCandidate = Pick<ManagerTodayItem, "score" | "dueOn" | "key"> & { rank?: number };

function compareToday(a: RankedCandidate, b: RankedCandidate) {
  const byScore = b.score - a.score;
  return (Number.isFinite(byScore) ? byScore : (a.rank ?? 0) - (b.rank ?? 0))
    || (a.dueOn ?? "9999-12-31").localeCompare(b.dueOn ?? "9999-12-31")
    || a.key.localeCompare(b.key);
}

/** Rank, de-duplicate and cap candidates. Deterministic for the same input. */
export function rankManagerToday(
  candidates: readonly ManagerTodayCandidate[],
  limit: number = MANAGER_TODAY_LIMIT
): ManagerTodayList {
  const cap = Math.max(1, Math.min(MANAGER_TODAY_LIMIT, Math.floor(limit)));
  const seen = new Set<string>();
  const scored = candidates
    .filter((candidate) => {
      if (seen.has(candidate.key)) return false;
      seen.add(candidate.key);
      return true;
    })
    .map((candidate) => ({
      ...candidate,
      score: MANAGER_TODAY_WEIGHTS[candidate.kind] + clampUrgency(candidate.urgency) / 10
    }))
    .sort(compareToday);
  const items = scored.slice(0, cap).map((item, index) => ({ ...item, rank: index + 1 }));
  return { items, hiddenCount: scored.length - items.length, limit: cap };
}

/** Merge the already-ranked band lists without collapsing matching keys from different bands. */
export function rankManagerTodayWorkspaces(workspaces: readonly (ManagerTodayList & { artistId: string })[]) {
  const candidates = workspaces.flatMap((workspace) =>
    workspace.items.map((item) => ({ ...item, artistId: workspace.artistId }))
  );
  candidates.sort((a, b) => compareToday(a, b) || a.artistId.localeCompare(b.artistId));
  return {
    items: candidates.slice(0, MANAGER_TODAY_LIMIT).map((item, index) => ({ ...item, rank: index + 1 })),
    hiddenCount: workspaces.reduce((total, workspace) => total + workspace.hiddenCount, 0) + Math.max(0, candidates.length - MANAGER_TODAY_LIMIT)
  };
}

export const managerTodayPrepareSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("prepare_follow_ups") }).strict(),
  z.object({ type: z.literal("prepare_campaign"), campaignId: z.string().trim().min(1).max(128) }).strict()
]);

export type ManagerTodayPrepareInput = z.infer<typeof managerTodayPrepareSchema>;

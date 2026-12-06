"use client";

import { operatorActionErrorMessage } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { ArrowRight, ListChecks } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

export type ManagerTodayAction =
  | { type: "prepare_follow_ups"; label: string }
  | { type: "prepare_campaign"; campaignId: string; label: string };

export type ManagerTodayItem = {
  kind: string;
  key: string;
  rank: number;
  title: string;
  detail: string;
  href: string;
  count?: number;
  action?: ManagerTodayAction;
};

export type ManagerTodayHidden = { key: string; kind: string; title: string; state: "done" | "snoozed" | "never"; until: string | null };

export type ManagerToday = {
  artistId: string;
  canPrepare: boolean;
  items: ManagerTodayItem[];
  hiddenCount: number;
  limit: number;
  generatedAt: string;
  /** Items a person marked done, snoozed or never-suggest. Always listed back with an undo. */
  hidden?: ManagerTodayHidden[];
};

/** Work in flight can be snoozed but never muted. Mirrors TODAY_NEVER_BLOCKED_KINDS in shared. */
export const TODAY_NEVER_BLOCKED = ["reconcile_approvals", "venue_replies", "agent_replies"];

const MARKS: Record<string, { action: "done" | "snooze" | "never"; days?: number; message: string }> = {
  done: { action: "done", message: "Marked done. It comes back if something new shows up." },
  snooze1: { action: "snooze", days: 1, message: "Snoozed for a day." },
  snooze3: { action: "snooze", days: 3, message: "Snoozed for 3 days." },
  never: { action: "never", message: "Won't suggest this again. Undo it under Hidden by you." }
};

function hiddenText(row: ManagerTodayHidden) {
  if (row.state === "never") return "Never suggested";
  if (row.state === "done") return "Marked done";
  return row.until ? `Snoozed until ${new Date(row.until).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "Snoozed";
}

/** Newest list wins, so a late page refresh never brings back an item you just hid. */
function newest(a: ManagerToday | null, b: ManagerToday | null) {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b.generatedAt) > Date.parse(a.generatedAt) ? b : a;
}

/**
 * The manager's short list for today. Links go to the work; "Prepare" only
 * creates approvals. Nothing here sends anything.
 */
export function TodayCard({ today: fromServer, loadError }: { today: ManagerToday | null; loadError: boolean }) {
  const router = useRouter();
  const [local, setLocal] = useState<ManagerToday | null>(null);
  const today = newest(fromServer, local);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approvalsLink, setApprovalsLink] = useState(false);

  async function prepare(item: ManagerTodayItem) {
    if (!today || !item.action) return;
    setBusyKey(item.key);
    setError(null);
    setMessage(null);
    const json = item.action.type === "prepare_campaign"
      ? { type: item.action.type, campaignId: item.action.campaignId }
      : { type: item.action.type };
    try {
      const result = await scopedApiFetch(today.artistId)<{ message: string }>("/manager/today/prepare", { method: "POST", json });
      setMessage(result.message);
      setApprovalsLink(true);
      router.refresh();
    } catch (cause) {
      setError(operatorActionErrorMessage(cause,
        "Could not check whether the request was prepared. Open Approvals to see if it is there before trying again.", [
          ["That campaign is no longer waiting to be prepared. Refresh Today.", "That campaign is no longer waiting to be prepared. Refresh Today to see what needs your attention."]
        ]));
    } finally {
      setBusyKey(null);
    }
  }

  async function feedback(path: string, json: object, done: string, key: string) {
    if (!today) return;
    setBusyKey(key);
    setError(null);
    setMessage(null);
    try {
      const result = await scopedApiFetch(today.artistId)<ManagerToday>(path, { method: "POST", json });
      setLocal(result);
      setMessage(done);
      setApprovalsLink(false);
    } catch (cause) {
      setError(operatorActionErrorMessage(cause,
        "Could not check whether your change was saved. Refresh Today before trying again.", [
          ["That item is no longer on Today. Refresh Today.", "That item is no longer on Today. Refresh the page to see the latest list."],
          ["Failed sends and replies always show on Today. Snooze it instead.", "Choose Snooze to hide a reply or failed send for a few days."]
        ]));
    } finally {
      setBusyKey(null);
    }
  }

  function mark(item: ManagerTodayItem, choice: string) {
    const picked = MARKS[choice];
    if (!picked) return;
    void feedback("/manager/today/feedback", { key: item.key, action: picked.action, ...(picked.days ? { days: picked.days } : {}) }, picked.message, item.key);
  }

  const hidden = today?.hidden ?? [];

  return (
    <SurfaceCard elevated>
      <section aria-labelledby="today-heading" data-testid="manager-today">
        <div className="flex items-center gap-2">
          <ListChecks className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <h2 id="today-heading" className="text-sm font-semibold text-[var(--text-primary)]">Today</h2>
        </div>
        {loadError || !today ? (
          <p role="alert" className="mt-3 text-sm text-amber-100">
            Today&apos;s list could not be loaded. Refresh to try again; a missing list is not a day off.
          </p>
        ) : today.items.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--text-secondary)]">Nothing needs you right now. New replies, offers and due follow-ups show up here.</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              Most important first. Prepare adds requests to Approvals, where you can review them.
            </p>
            <ol className="mt-4 space-y-3">
              {today.items.map((item) => (
                <li key={item.key} className="flex flex-col gap-2 rounded-lg border border-[var(--border-subtle)] p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[var(--text-primary)] wrap-anywhere">
                      <Badge variant="neutral">{item.rank}</Badge> {item.title}
                    </p>
                    <p className="mt-1 text-sm text-[var(--text-secondary)]">{item.detail}</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {item.action && today.canPrepare ? (
                      <button type="button" className="sb-btn-primary min-h-11" disabled={busyKey !== null} onClick={() => void prepare(item)}>
                        {busyKey === item.key ? "Preparing…" : item.action.label}
                      </button>
                    ) : null}
                    <Link href={item.href} className="sb-btn-secondary inline-flex min-h-11 items-center gap-2">
                      {item.kind === "hold_expiring" ? (today.canPrepare ? "Review and confirm show" : "View held booking") : "Open"}
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Link>
                    {today.canPrepare ? (
                      <select aria-label={`Mark: ${item.title}`} className="sb-input min-h-11" value="" disabled={busyKey !== null}
                        onChange={(event) => mark(item, event.target.value)}>
                        <option value="">Mark…</option>
                        <option value="done">Done</option>
                        <option value="snooze1">Snooze 1 day</option>
                        <option value="snooze3">Snooze 3 days</option>
                        {TODAY_NEVER_BLOCKED.includes(item.kind) ? null : <option value="never">Never suggest</option>}
                      </select>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
            {today.hiddenCount > 0 ? (
              <p className="mt-3 text-sm text-[var(--text-secondary)]">
                {today.hiddenCount} more {today.hiddenCount === 1 ? "thing is" : "things are"} waiting after these.
              </p>
            ) : null}
          </>
        )}
        {today && hidden.length > 0 ? (
          <details className="mt-3 text-sm text-[var(--text-secondary)]">
            <summary>Hidden by you ({hidden.length})</summary>
            <ul className="mt-2 space-y-2">
              {hidden.map((row) => (
                <li key={row.key} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="wrap-anywhere">{row.title}: {hiddenText(row)}</span>
                  {today.canPrepare ? (
                    <button type="button" className="sb-btn-secondary min-h-11" disabled={busyKey !== null}
                      onClick={() => void feedback("/manager/today/feedback/undo", { key: row.key }, "Back on Today.", row.key)}>
                      Undo
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {message ? <p role="status" className="mt-3 text-sm font-semibold">{message}{approvalsLink ? <> <Link href="/approvals" className="underline">Open Approvals</Link></> : null}</p> : null}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}

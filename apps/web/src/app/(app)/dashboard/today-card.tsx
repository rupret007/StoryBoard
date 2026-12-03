"use client";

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

export type ManagerToday = {
  artistId: string;
  canPrepare: boolean;
  items: ManagerTodayItem[];
  hiddenCount: number;
  limit: number;
  generatedAt: string;
};

/**
 * The manager's short list for today. Links go to the work; "Prepare" only
 * creates approvals. Nothing here sends anything.
 */
export function TodayCard({ today, loadError }: { today: ManagerToday | null; loadError: boolean }) {
  const router = useRouter();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
      router.refresh();
    } catch (cause) {
      const reason = cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" ? cause.message : "";
      setError(reason || "That could not be prepared. Nothing was sent. Try again.");
    } finally {
      setBusyKey(null);
    }
  }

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
              Most important first. Preparing only puts work in Approvals; nothing sends until you approve it.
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
                      Open
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Link>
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
        {message ? <p role="status" className="mt-3 text-sm font-semibold">{message} <Link href="/approvals" className="underline">Open Approvals</Link></p> : null}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}

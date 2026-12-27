"use client";

import {
  BAND_MEMBERS_HREF,
  operatorActionErrorMessage,
  rankManagerTodayWorkspaces,
  TODAY_NEVER_BLOCKED_KINDS,
  type ManagerTodayItem as RankedItem
} from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { ArrowRight, ListChecks } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { lineupStepForAccess } from "../operations/lineup-step";
import { BottomSheet } from "@/components/mobile/BottomSheet";
import { apiFetch, scopedApiFetch } from "@/lib/api";
import { track } from "@/lib/observability/analytics";
import { captureBandEvent } from "@/lib/observability/band-events";
import {
  commandDate,
  commandDateValue,
  countTodayHolds,
  HOME_COMMAND_ZONE,
  showDayDate,
  showDayKicker,
  soonestNextShow,
  todayKpis,
  type TodayNextShow
} from "@/lib/band-manager-view";
import {
  adoptStoredTodayMarks,
  clearSettledTodayNotice,
  clearTodayNotice,
  markTodayItem,
  newestTodayList,
  rememberTodayList,
  subscribeTodayMarks,
  TODAY_MARKS,
  todayMarkId,
  todayMarksServerSnapshot,
  todayMarksSnapshot,
  type TodayMarkChoice
} from "./today-marks";

export type { TodayNextShow };

export type ManagerTodayItem = RankedItem;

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
  /** `operatorId` lets an unfinished mark survive a reload for the person who made it. */
  scope?: { activeArtistId: string | null; bands: TodayBand[]; contextUnavailable: boolean; operatorId?: string | null };
};

export type TodayBand = {
  artistId: string;
  artistName: string;
  list: ManagerToday | null;
};

/** Work in flight can be snoozed but never muted. Mirrors TODAY_NEVER_BLOCKED_KINDS in shared. */
export const TODAY_NEVER_BLOCKED = TODAY_NEVER_BLOCKED_KINDS;

function hiddenText(row: ManagerTodayHidden) {
  if (row.state === "never") return "Never suggested";
  if (row.state === "done") return "Marked done";
  if (!row.until) return "Snoozed";
  const until = new Date(row.until).toLocaleDateString("en-US", {
    month: "short", day: "numeric", timeZone: HOME_COMMAND_ZONE
  });
  return `Snoozed until ${until}`;
}

const dueDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

function itemLinkLabel(item: ManagerTodayItem, canPrepare: boolean) {
  switch (item.kind) {
    case "hold_expiring": return canPrepare ? "Review and confirm show" : "View held booking";
    case "venue_replies": case "agent_replies": return "Open reply";
    case "approval_decisions": case "reconcile_approvals": case "ready_to_execute": return "Review approval";
    case "offer_waiting": return "Review offer";
    case "follow_ups_due": return "Open follow-ups";
    case "advance_due": return item.href === BAND_MEMBERS_HREF ? "Open Band profile" : "Open show";
    case "promotion_due": return "Open promotion kit";
    default: return "Open";
  }
}
const KIND_BADGE: Record<string, string> = {
  reconcile_approvals: "Check",
  venue_replies: "Reply",
  agent_replies: "Reply",
  approval_decisions: "Review",
  ready_to_execute: "Draft",
  offer_waiting: "Offer",
  booking_next_action: "Next",
  money_overdue: "Money",
  settle_shows: "Settle",
  follow_ups_due: "Follow up",
  advance_due: "Advance",
  hold_expiring: "Hold",
  promotion_due: "Promo",
  campaign_ready: "Pitch",
  overdue_tasks: "Task",
  stalled_conversations: "Stalled"
};

function cardAccent(kind: string) {
  if (kind === "hold_expiring" || kind === "money_overdue") return "border-l-[var(--warning)]";
  if (kind === "offer_waiting" || kind === "approval_decisions" || kind === "ready_to_execute") return "border-l-[var(--accent)]";
  return "border-l-[var(--border-strong)]";
}

export function TodayCard({ today: fromServer, loadError, nextShows = [] }: { today: ManagerToday | null; loadError: boolean; nextShows?: TodayNextShow[] }) {
  const router = useRouter();
  const marks = useSyncExternalStore(subscribeTodayMarks, todayMarksSnapshot, todayMarksServerSnapshot);
  const [filter, setFilter] = useState("");
  const [markSheet, setMarkSheet] = useState<{ artistId: string; item: ManagerTodayItem } | null>(null);
  const scope = fromServer?.scope;
  const activeArtistId = scope?.activeArtistId ?? fromServer?.artistId;
  const operatorId = scope?.operatorId ?? null;
  const bands = scope?.bands ?? (fromServer ? [{ artistId: fromServer.artistId, artistName: "", list: fromServer }] : []);
  const ready = bands.flatMap((band) => {
    if (!band.list) return [];
    return [{ ...band, list: newestTodayList(band.list, marks.lists[band.artistId] ?? null)! }];
  });
  const incomplete = bands.filter((band) => !band.list);
  const showing = filter && bands.some((band) => band.artistId === filter) ? filter : "";
  const filtered = showing ? ready.filter((band) => band.artistId === showing) : ready;
  const ranked = rankManagerTodayWorkspaces(filtered.map(({ list }) => list));
  const items = ranked.items.filter((item) => !marks.pending[todayMarkId(item.artistId, item.key)]);
  const { hiddenCount } = ranked;
  const bandById = new Map(ready.map((band) => [band.artistId, band]));
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approvalReview, setApprovalReview] = useState<{ artistId: string; href: string } | null>(null);
  const status = message ?? (marks.notice?.tone === "status" ? marks.notice.text : null);
  const failure = error ?? (marks.notice?.tone === "error" ? marks.notice.text : null);

  const restoreKey = JSON.stringify([
    operatorId,
    ready.map((band) => band.artistId),
    ready.filter((band) => band.list.canPrepare)
      .flatMap((band) => band.list.items.map((item) => [todayMarkId(band.artistId, item.key), item.title]))
  ]);
  useEffect(() => {
    const [operator, loaded, listed] = JSON.parse(restoreKey) as [string | null, string[], [string, string][]];
    adoptStoredTodayMarks({ operatorId: operator, listed: new Map(listed), loadedBands: new Set(loaded) });
  }, [restoreKey]);
  useEffect(() => clearSettledTodayNotice, []);
  useEffect(() => {
    if (activeArtistId) track("today_opened", { band_id: activeArtistId });
  }, [activeArtistId]);

  function startAction() {
    setError(null);
    setMessage(null);
    clearTodayNotice();
  }

  async function prepare(artistId: string, item: ManagerTodayItem) {
    if (!item.action) return;
    setBusyKey(`${artistId}:${item.key}`);
    startAction();
    const json = item.action.type === "prepare_campaign"
      ? { type: item.action.type, campaignId: item.action.campaignId }
      : { type: item.action.type };
    try {
      const result = await scopedApiFetch(artistId)<{ message: string; approvalIds?: string[] }>("/manager/today/prepare", { method: "POST", json });
      setMessage(result.message);
      const firstId = result.approvalIds?.[0];
      setApprovalReview(firstId ? { artistId, href: `/approvals#approval-${encodeURIComponent(firstId)}` } : null);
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

  async function undoHidden(artistId: string, key: string) {
    setBusyKey(`${artistId}:${key}`);
    startAction();
    try {
      const result = await scopedApiFetch(artistId)<ManagerToday>("/manager/today/feedback/undo", { method: "POST", json: { key } });
      rememberTodayList(artistId, result);
      setMessage("Back on Today.");
      setApprovalReview(null);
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

  function mark(artistId: string, item: ManagerTodayItem, choice: string) {
    if (!Object.hasOwn(TODAY_MARKS, choice)) return;
    startAction();
    setApprovalReview(null);
    markTodayItem({ operatorId, artistId, key: item.key, title: item.title, choice: choice as TodayMarkChoice });
  }

  function chooseMark(choice: string) {
    if (!markSheet) return;
    const { artistId, item } = markSheet;
    setMarkSheet(null);
    mark(artistId, item, choice);
  }

  const hidden = ready.flatMap((band) => (band.list.hidden ?? []).map((row) => ({ ...row, band })));
  const showBand = bands.length > 1;

  async function openBandLink(artistId: string, href: string) {
    setBusyKey(artistId);
    setError(null);
    clearTodayNotice();
    try {
      await apiFetch("/auth/session/artist", { method: "POST", json: { artistId } });
      captureBandEvent("band_switched", { surface: "workspace", action: "switch" });
      window.location.assign(href);
    } catch (cause) {
      setError(operatorActionErrorMessage(cause, "Could not open that band. Reload Today and try again."));
    } finally {
      setBusyKey(null);
    }
  }

  function workLink(artistId: string, href: string, label: string, withArrow = false, primary = false) {
    const className = `${primary ? "sb-btn-primary" : "sb-btn-secondary"} inline-flex min-h-11 w-full items-center justify-center gap-2 sm:w-auto`;
    const arrow = withArrow ? <ArrowRight className="h-4 w-4" aria-hidden="true" /> : null;
    return artistId === activeArtistId
      ? <Link href={href} className={className}>{label}{arrow}</Link>
      : <button type="button" disabled={busyKey !== null} className={className}
        onClick={() => void openBandLink(artistId, href)}>{label}{arrow}</button>;
  }

  const now = new Date();
  const holdCount = countTodayHolds(filtered.map((band) => ({ artistId: band.artistId, items: band.list.items })), showing);
  const upcomingPool = showing ? nextShows.filter((show) => show.artistId === showing) : nextShows;
  const kpis = todayKpis(items.length, holdCount, upcomingPool.length);
  const nextShow = soonestNextShow(nextShows, showing);
  const waitingTotal = items.length + hiddenCount;

  const nextShowHref = nextShow ? `/show-day?event=${encodeURIComponent(nextShow.id)}` : null;
  const nextShowWhenLabel = nextShow ? showDayDate(nextShow.startsAt, nextShow.timezone) : null;
  const nextShowKicker = nextShow ? showDayKicker(nextShow.startsAt, nextShow.timezone, now) : null;

  return (
    <SurfaceCard elevated padding="sm">
      <section aria-labelledby="today-heading" data-testid="manager-today" className="min-w-0">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <ListChecks className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <h2 id="today-heading" className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">Needs you</h2>
          </div>
          <time dateTime={commandDateValue(now)} className="shrink-0 whitespace-nowrap pt-1 text-sm text-[var(--text-muted)]">{commandDate(now)}</time>
        </div>
        {showBand ? (
          <div className="mt-3 min-w-0">
            <div role="group" aria-label="Filter Today by band" data-testid="today-band-pills" className="flex gap-2 overflow-x-auto pb-1">
              <button type="button" aria-pressed={showing === ""} className={`inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-sm font-medium ${showing === "" ? "bg-[var(--text-primary)] text-[var(--canvas)]" : "bg-[var(--surface-0)] text-[var(--text-secondary)]"}`}
                onClick={() => setFilter("")}>All bands</button>
              {bands.map((band) => (
                <button key={band.artistId} type="button" aria-pressed={showing === band.artistId}
                  className={`inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-sm font-medium ${showing === band.artistId ? "bg-[var(--text-primary)] text-[var(--canvas)]" : "bg-[var(--surface-0)] text-[var(--text-secondary)]"}`}
                  onClick={() => setFilter(band.artistId)}>{band.artistName}</button>
              ))}
            </div>
          </div>
        ) : null}
        {!loadError && ready.length > 0 ? (
          <div data-testid="today-kpis" className="mt-3 grid grid-cols-3 gap-2 sm:max-w-md">
            {kpis.map((kpi) => (
              <div key={kpi.id} data-kpi={kpi.id} className="min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface-0)] px-1.5 py-2.5 text-center">
                <p className={`text-2xl font-semibold tabular-nums leading-none ${kpi.id === "holds" && kpi.value > 0 ? "text-[var(--warning)]" : "text-[var(--text-primary)]"}`}>{kpi.value}</p>
                <p className="mt-1 whitespace-nowrap text-[11px] font-semibold text-[var(--text-muted)]">{kpi.label}</p>
              </div>
            ))}
          </div>
        ) : null}
        {scope?.contextUnavailable ? (
          <p role="alert" className="mt-3 text-sm text-amber-100">Band access could not be checked. Refresh to see work from all your bands.</p>
        ) : null}
        {ready.length > 0 && incomplete.length ? (
          <p role="alert" className="mt-3 text-sm text-amber-100 wrap-anywhere">
            Could not load Today for {incomplete.map((band) => band.artistName).join(", ")}. Refresh to try again.
          </p>
        ) : null}
        {loadError || ready.length === 0 ? (
          <p role="alert" className="mt-3 text-sm text-amber-100">
            Today&apos;s list could not be loaded. Refresh to try again; a missing list is not a day off.
          </p>
        ) : showing && filtered.length === 0 ? null : items.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--text-secondary)]">
            {incomplete.length || scope?.contextUnavailable
              ? "Nothing is due in the bands that loaded."
              : "Nothing needs you right now. New replies, offers and due follow-ups show up here."}
          </p>
        ) : (
          <>
            <div className="mt-4 flex items-baseline justify-between gap-3">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Needs your tap</h3>
              <p className="shrink-0 whitespace-nowrap text-[11px] font-semibold text-[var(--text-muted)]">{items.length} of {waitingTotal}</p>
            </div>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              Most important first. Prepare adds requests to Approvals, where you can review them.
            </p>
            <ol className="mt-3 space-y-3">
              {items.map((item) => {
                const band = bandById.get(item.artistId)!;
                const canPrepare = band.list.canPrepare;
                const key = `${item.artistId}:${item.key}`;
                const viewerStep = !canPrepare && item.href === BAND_MEMBERS_HREF
                  ? lineupStepForAccess(item.key.split(":").at(-1), "read_only")
                  : null;
                const action = item.action;
                const preparing = Boolean(action && canPrepare);
                return (
                  <li key={key} className={`min-w-0 rounded-xl border border-[var(--border)] border-l-4 bg-[var(--surface-0)] p-3 ${cardAccent(item.kind)}`}>
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 text-base font-semibold text-[var(--text-primary)] wrap-anywhere">{item.title}</p>
                      <Badge variant={item.kind === "hold_expiring" ? "warning" : "neutral"} className="shrink-0">{KIND_BADGE[item.kind] ?? "Open"}</Badge>
                    </div>
                    {showBand || item.dueOn ? <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-[var(--text-secondary)] wrap-anywhere">
                      {showBand ? <span className="font-semibold">{band.artistName}</span> : null}
                      {item.dueOn ? <span>{item.dueType === "suggested" ? "Suggested date" : item.dueType === "show_date" ? "Show date" : "Due"}{" "}
                        <time dateTime={item.dueOn}>{dueDate.format(new Date(`${item.dueOn}T00:00:00Z`))}</time>
                      </span> : null}
                    </p> : null}
                    <p className="mt-1 text-sm text-[var(--text-secondary)] wrap-anywhere">{viewerStep ?? item.detail}</p>
                    <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                      {preparing ? (
                        <button type="button" className="sb-btn-primary min-h-11 w-full sm:w-auto" disabled={busyKey !== null} onClick={() => void prepare(item.artistId, item)}>
                          {busyKey === key ? "Preparing…" : action?.label}
                        </button>
                      ) : null}
                      {workLink(item.artistId, item.href, itemLinkLabel(item, canPrepare), true, !preparing)}
                      {canPrepare ? (
                        <>
                          <button type="button" className="sb-btn-secondary min-h-11 w-full sm:hidden" disabled={busyKey !== null}
                            aria-label={`Mark: ${item.title}${showBand ? ` (${band.artistName})` : ""}`}
                            onClick={() => setMarkSheet({ artistId: item.artistId, item })}>Mark</button>
                          <select aria-label={`Mark: ${item.title}${showBand ? ` (${band.artistName})` : ""}`} className="sb-input min-h-11 w-full max-sm:hidden sm:w-auto" value="" disabled={busyKey !== null}
                            onChange={(event) => mark(item.artistId, item, event.target.value)}>
                            <option value="">Mark…</option>
                            <option value="done">Done</option>
                            <option value="snooze1">Snooze 1 day</option>
                            <option value="snooze3">Snooze 3 days</option>
                            {TODAY_NEVER_BLOCKED.includes(item.kind) ? null : <option value="never">Never suggest</option>}
                          </select>
                        </>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
            {hiddenCount > 0 ? (
              <p className="mt-3 text-sm text-[var(--text-secondary)]">
                {hiddenCount} more {hiddenCount === 1 ? "thing is" : "things are"} waiting after these.
              </p>
            ) : null}
          </>
        )}
        {nextShow && nextShowHref ? (
          <div className="mt-4" data-testid="today-next-show">
            {nextShow.artistId === activeArtistId ? (
              <Link href={nextShowHref} className="flex min-h-11 items-center justify-between gap-3 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-0)] px-4 py-3">
                <span className="min-w-0">
                  <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--accent)]">{nextShowKicker}</span>
                  <span className="mt-0.5 block font-semibold wrap-anywhere">{nextShow.title}</span>
                  <span className="mt-0.5 block text-xs text-[var(--text-secondary)] wrap-anywhere">{[nextShowWhenLabel, nextShow.locationName].filter(Boolean).join(" · ")}</span>
                </span>
                <ArrowRight className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
              </Link>
            ) : (
              <button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-0)] px-4 py-3 text-left" disabled={busyKey !== null}
                onClick={() => void openBandLink(nextShow.artistId, nextShowHref)}>
                <span className="min-w-0">
                  <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--accent)]">{nextShowKicker}</span>
                  <span className="mt-0.5 block font-semibold wrap-anywhere">{nextShow.artistName ? `${nextShow.artistName} · ` : ""}{nextShow.title}</span>
                  <span className="mt-0.5 block text-xs text-[var(--text-secondary)] wrap-anywhere">{[nextShowWhenLabel, nextShow.locationName].filter(Boolean).join(" · ")}</span>
                </span>
                <ArrowRight className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
              </button>
            )}
          </div>
        ) : null}
        {hidden.length > 0 ? (
          <details className="mt-3 text-sm text-[var(--text-secondary)]">
            <summary>Hidden by you ({hidden.length})</summary>
            <ul className="mt-2 space-y-2">
              {hidden.map((row) => (
                <li key={`${row.band.artistId}:${row.key}`} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="wrap-anywhere">{showBand ? `${row.band.artistName} · ` : ""}{row.title} · {hiddenText(row)}</span>
                  {row.band.list.canPrepare ? (
                    <button type="button" className="sb-btn-secondary min-h-11" disabled={busyKey !== null}
                      onClick={() => void undoHidden(row.band.artistId, row.key)}>
                      Undo
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {status ? <div className="mt-3 space-y-2">
          <p role="status" className="text-sm font-semibold">{status}</p>
          {approvalReview ? workLink(approvalReview.artistId, approvalReview.href, "Open prepared approval") : null}
        </div> : null}
        {failure ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{failure}</p> : null}
      </section>
      {markSheet ? (
        <BottomSheet
          open
          onOpenChange={(next) => { if (!next) setMarkSheet(null); }}
          title="Mark"
          description={`Choose what to do with "${markSheet.item.title}". Undo for 5 seconds. Nothing is sent.`}
        >
          <div className="grid gap-2">
            <button type="button" className="sb-btn-secondary min-h-11 w-full" disabled={busyKey !== null} onClick={() => chooseMark("done")}>Done</button>
            <button type="button" className="sb-btn-secondary min-h-11 w-full" disabled={busyKey !== null} onClick={() => chooseMark("snooze1")}>Snooze 1 day</button>
            <button type="button" className="sb-btn-secondary min-h-11 w-full" disabled={busyKey !== null} onClick={() => chooseMark("snooze3")}>Snooze 3 days</button>
            {TODAY_NEVER_BLOCKED.includes(markSheet.item.kind) ? null : (
              <button type="button" className="sb-btn-secondary min-h-11 w-full" disabled={busyKey !== null} onClick={() => chooseMark("never")}>Never suggest</button>
            )}
          </div>
        </BottomSheet>
      ) : null}
    </SurfaceCard>
  );
}

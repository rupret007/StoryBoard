"use client";

import { bookingStages, describeBookingTarget, describeTaskDueDate } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { ApiHttpError, apiFetch } from "@/lib/api";
import type { BookingOpportunity, Venue } from "@/lib/types";
import type { BookingDateConflicts } from "@/lib/booking-conflicts";
import { AskGrokBot } from "@/components/ask-grok-bot";
import { ProvenanceBadge } from "@/components/provenance-badge";
import { opportunityProvenance } from "@/lib/provenance";
import { bookingStatusLabel, dealNextStep } from "@/lib/booking-deal-copy";
import { bookingStageLabel } from "@/lib/booking-stage-labels";
import { BookedForm } from "./booked-form";
import { BookingConflictWarning, BookingDatePreview } from "./booking-conflict-warning";
import { BookingTargetEditor } from "./booking-target-editor";
import { BookingRecordFocus } from "./booking-record-focus";
import { BookingStageEditor } from "./booking-stage-editor";
import { DealCardActions } from "./deal-card-actions";

const STAGES = bookingStages;
const conflictBatchSize = 50;

const stageStyle: Record<string, "accent" | "violet" | "neutral" | "success" | "warning"> = {
  target: "neutral",
  outreach: "accent",
  conversation: "violet",
  nurture: "neutral",
  offer: "violet",
  hold: "warning",
  confirmed: "success",
  closed: "neutral"
};

export function BookingClient({
  initialOpportunities,
  focusedOpportunityId,
  venues,
  opportunityRisks = {},
  artistId,
  artistSlug = null,
  accessState,
  loadError,
  insightsLoadError = false
}: {
  initialOpportunities: BookingOpportunity[];
  focusedOpportunityId?: string | null;
  venues: Venue[];
  artistId: string | null;
  artistSlug?: string | null;
  accessState: "manage" | "read_only" | "unavailable";
  loadError: string;
  opportunityRisks?: Record<string, "low" | "med" | "high">;
  insightsLoadError?: boolean;
}) {
  const router = useRouter();
  const [opportunities, setOpportunities] = useState(initialOpportunities);
  const [notice, setNotice] = useState("");
  const canManage = accessState === "manage" && Boolean(artistId);
  useEffect(() => setOpportunities(initialOpportunities), [initialOpportunities]);
  const [title, setTitle] = useState("");
  const [venueId, setVenueId] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [checkBeforeRetry, setCheckBeforeRetry] = useState(false);
  const [error, setError] = useState("");
  const [chosenStage, setChosenStage] = useState<(typeof STAGES)[number] | null>(null);
  const [dateConflicts, setDateConflicts] = useState<Record<string, BookingDateConflicts>>({});

  // A second tap on the same deep link leaves the URL unchanged. Reveal its
  // stage before Next scrolls to the card, keeping unsaved reviews mounted.
  useEffect(() => {
    const link = document.getElementById("current-booking-action");
    if (!(link instanceof HTMLAnchorElement) || !link.hash) return;
    function revealBooking(event: MouseEvent) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      setChosenStage(null);
      if (focusedOpportunityId) {
        requestAnimationFrame(() => document.getElementById(`opportunity-${focusedOpportunityId}`)?.scrollIntoView({ block: "start" }));
      }
    }
    link.addEventListener("click", revealBooking);
    return () => link.removeEventListener("click", revealBooking);
  }, [initialOpportunities, focusedOpportunityId]);

  useEffect(() => {
    if (!artistId || loadError) return;
    const bandId = artistId;
    const request = new AbortController();
    const ids = opportunities.filter(({ targetDate }) => targetDate).map(({ id }) => id);
    async function loadConflicts() {
      for (let offset = 0; offset < ids.length && !request.signal.aborted; offset += conflictBatchSize) {
        const query = new URLSearchParams({ ids: ids.slice(offset, offset + conflictBatchSize).join(",") });
        try {
          const batch = await apiFetch<Record<string, BookingDateConflicts>>(`/booking/opportunities/conflicts?${query}`, {
            artistId: bandId, cache: "no-store", signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)])
          });
          if (!request.signal.aborted) setDateConflicts((current) => ({ ...current, ...batch }));
        } catch {
          // This advisory read does not prevent using the pipeline.
        }
      }
    }
    void loadConflicts();
    return () => request.abort();
  }, [artistId, loadError, opportunities]);


  const byStage = useMemo(() => {
    const m = {} as Record<(typeof STAGES)[number], BookingOpportunity[]>;
    for (const s of STAGES) {
      m[s] = [];
    }
    for (const o of opportunities) {
      const stage: (typeof STAGES)[number] = STAGES.includes(
        o.stage as (typeof STAGES)[number]
      )
        ? (o.stage as (typeof STAGES)[number])
        : "target";
      m[stage].push(o);
    }
    return m;
  }, [opportunities]);
  const visibleStage = chosenStage ?? STAGES.find((stage) => byStage[stage].some((row) => row.id === focusedOpportunityId)) ??
    STAGES.find((stage) => byStage[stage].length > 0) ?? "target";

  async function createOpp(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage || !artistId || busy || !title.trim()) return;
    setBusy(true);
    setError("");
    try {
      // The previous POST may have committed even if the phone lost its response.
      const current = checkBeforeRetry ? await apiFetch<BookingOpportunity[]>("/booking-opportunities", {
        artistId, cache: "no-store", signal: AbortSignal.timeout(15_000)
      }) : opportunities;
      if (checkBeforeRetry) {
        setOpportunities(current);
        setCheckBeforeRetry(false);
      }
      const duplicate = current.find((row) =>
        row.stage !== "closed" && (row.targetDate?.slice(0, 10) ?? "") === targetDate &&
        (row.venueId ?? "") === venueId && row.title.trim().toLowerCase() === title.trim().toLowerCase()
      );
      if (duplicate) {
        if (checkBeforeRetry) router.refresh();
        setChosenStage(duplicate.stage as (typeof STAGES)[number]);
        setError(`${duplicate.title} is already on the booking board${targetDate ? " for this date" : ""}. Check the existing booking below.`);
        return;
      }
      const created = await apiFetch<BookingOpportunity>("/booking-opportunities", {
        method: "POST",
        artistId,
        signal: AbortSignal.timeout(15_000),
        json: {
          title: title.trim(),
          venueId: venueId || undefined,
          targetDate: targetDate ? `${targetDate}T12:00:00.000Z` : undefined
        }
      });
      setOpportunities((rows) => [created, ...rows]);
      setTitle("");
      setVenueId("");
      setTargetDate("");
      setChosenStage("target");
      router.refresh();
    } catch (err) {
      if (err instanceof ApiHttpError && err.status < 500 && err.status !== 408) {
        setError(err.message);
      } else {
        setCheckBeforeRetry(true);
        setError("We couldn’t confirm the save. Tap Add booking again to check for a saved copy before retrying.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-w-0 space-y-8 [overflow-wrap:anywhere]">
      {notice ? <p role="status" className="text-sm text-emerald-200">{notice}</p> : null}
      {accessState !== "manage" ? <p role="status" className="text-sm text-[var(--text-muted)]">{accessState === "read_only" ? "You have read-only access. An owner or member can record booking changes." : "Booking access could not be verified. Reload before making changes."}</p> : null}
      {loadError ? <div role="alert" className="text-sm text-amber-200">{loadError} <button className="sb-btn-secondary" onClick={() => router.refresh()}>Reload pipeline</button></div> : null}
      {!loadError && insightsLoadError ? <p role="alert" className="text-sm text-amber-200">Opportunity risk badges could not be loaded. Missing badges are not the same as low risk. <button type="button" className="sb-btn-secondary" onClick={() => router.refresh()}>Reload risks</button></p> : null}
      {error ? (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">
          {error}
        </div>
      ) : null}
      {canManage ? <SurfaceCard>
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">New booking</h2>
        <form
          className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(ev) => void createOpp(ev)}
        >
          <label className="block flex-1">
            <span className="sb-label">Title</span>
            <input
              required
              className="sb-input mt-1.5"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Example Hall - fall window"
            />
          </label>
          <label className="block w-full sm:w-56">
            <span className="sb-label">Venue</span>
            <select
              className="sb-select mt-1.5"
              value={venueId}
              onChange={(e) => setVenueId(e.target.value)}
            >
              <option value="">Optional</option>
              {venues.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
            <a href="/venues" className="mt-2 inline-flex min-h-11 items-center text-sm text-[var(--accent)] underline">Venue not listed? Add venue</a>
          </label>
          <label className="block w-full sm:w-44">
            <span className="sb-label">Target date (optional)</span>
            <input
              type="date"
              className="sb-input mt-1.5"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="sb-btn-primary shrink-0"
          >
            <Plus className="h-4 w-4" />
            Add booking
          </button>
        </form>
        <BookingDatePreview artistId={artistId} date={targetDate} />
      </SurfaceCard> : null}

      {!loadError && opportunities.length > 0 && (
        <div>
          {focusedOpportunityId && <BookingRecordFocus key={focusedOpportunityId} prefix="opportunity-" />}
          <h2 className="mb-4 text-sm font-semibold text-[var(--text-primary)]">Pipeline</h2>
          <div>
            <div className="mb-4 sm:hidden">
              <label className="sb-label" htmlFor="booking-stage-view">View booking stage</label>
              <select
                id="booking-stage-view"
                className="sb-select mt-1.5 min-h-11 w-full"
                value={visibleStage}
                aria-describedby="booking-stage-count"
                onChange={(event) => setChosenStage(event.target.value as (typeof STAGES)[number])}
              >
                {STAGES.map((stage) => (
                  <option key={stage} value={stage}>{bookingStageLabel(stage)} ({byStage[stage].length})</option>
                ))}
              </select>
              <p id="booking-stage-count" className="mt-2 text-xs text-[var(--text-muted)]" role="status">
                {byStage[visibleStage].length} of {opportunities.length} bookings shown.
              </p>
            </div>
            <div className="flex min-w-0 gap-4 pb-2 sm:overflow-x-auto">
            {STAGES.map((stage) => (
              <div
                key={stage}
                data-testid={`booking-column-${stage}`}
                className={`${visibleStage === stage ? "flex" : "hidden sm:flex"} w-full min-w-0 shrink-0 flex-col gap-3 sm:w-[280px]`}
              >
                <div className="flex items-center justify-between px-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {bookingStageLabel(stage)}
                  </span>
                  <Badge variant={stageStyle[stage] ?? "neutral"}>
                    {byStage[stage]?.length ?? 0}
                  </Badge>
                </div>
                <div className="min-h-[120px] space-y-2 rounded-[var(--radius-xl)] border border-dashed border-[var(--border)] bg-[var(--surface-0)]/50 p-2">
                  {byStage[stage].length === 0 ? <p className="p-2 text-sm text-[var(--text-muted)]">Nothing in {bookingStageLabel(stage)}.<span className="sm:hidden"> Choose another stage to see this band's recorded deals.</span></p> : null}
                  {(byStage[stage] ?? []).map((o) => (
                    <OppCard
                      key={o.id}
                      opportunity={o}
                      {...(o.id in opportunityRisks
                        ? { risk: opportunityRisks[o.id]! }
                        : {})}
                      dateConflicts={dateConflicts[o.id]}
                      artistId={artistId}
                      artistSlug={artistSlug}
                      canManage={canManage}
                      reviewHold={o.stage === "hold" && o.id === focusedOpportunityId}
                      onSaved={(saved, notice) => {
                        setOpportunities((rows) => rows.map((row) => row.id === saved.id ? saved : row));
                        setChosenStage(saved.stage as (typeof STAGES)[number]);
                        setNotice(notice ?? `${saved.title}: recorded as ${bookingStageLabel(saved.stage)}.`);
                        router.refresh();
                      }}
                    />
                  ))}
                </div>
              </div>
            ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function OppCard({
  opportunity: o,
  risk,
  dateConflicts,
  artistId,
  artistSlug,
  canManage,
  reviewHold,
  onSaved
}: {
  opportunity: BookingOpportunity;
  risk?: "low" | "med" | "high";
  dateConflicts: BookingDateConflicts | undefined;
  artistId: string | null;
  artistSlug: string | null;
  canManage: boolean;
  reviewHold: boolean;
  onSaved: (saved: BookingOpportunity, notice?: string) => void;
}) {
  const target = describeBookingTarget({ targetDate: o.targetDate, stage: o.stage });
  const nextStep = dealNextStep(o.stage, canManage, o.campaignRecipients?.[0]);

  return (
    <SurfaceCard id={`opportunity-${o.id}`} padding="sm" className="border-[var(--border-strong)]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="font-medium leading-snug text-[var(--text-primary)]">
          {o.title}
        </h3>
        {risk && risk !== "low" ? (
          <Badge variant={risk === "high" ? "danger" : "warning"}>
            {risk} risk
          </Badge>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-[var(--text-muted)]">
        {o.venue ? `${o.venue.name} · ${o.venue.city}` : "No venue"} · Stage: {bookingStatusLabel(o)}
      </p>
      <ProvenanceBadge provenance={opportunityProvenance(o, artistSlug)} />
      <p
        className={`mt-1 text-xs ${
          target.timing === "past"
            ? "text-amber-300"
            : target.timing === "none"
              ? "text-[var(--text-muted)]"
              : "text-[var(--text-secondary)]"
        }`}
        data-testid={`booking-target-${o.id}`}
      >
        {target.label}
        {target.note ? ` - ${target.note}` : ""}
      </p>
      {dateConflicts && dateConflicts.date === o.targetDate?.slice(0, 10) ? <BookingConflictWarning data={dateConflicts} /> : null}
      {canManage && artistId ? <BookingTargetEditor opportunity={o} artistId={artistId}
        onSaved={(saved) => onSaved(saved, `${saved.title}: target date updated.`)} /> : null}
      {o.proposedFeeMinor != null ? (
        <p className="mt-1 text-xs text-[var(--text-secondary)]">
          Fee on record: {o.proposedCurrency ?? "USD"} {(o.proposedFeeMinor / 100).toFixed(2)}
        </p>
      ) : null}
      <p className="mt-2 text-xs text-[var(--text-secondary)]" data-testid={`booking-next-action-${o.id}`}>
        Next step: {nextStep}
      </p>
      <div className="mt-3 flex flex-col gap-2">
        {canManage && artistId && !["confirmed", "closed", "played", "declined"].includes(o.stage)
          ? <BookedForm key={reviewHold ? "review-hold" : "booking"} opportunity={o} artistId={artistId} onSaved={onSaved} defaultOpen={reviewHold} /> : null}
        {o.event && o.tasks?.length ? (
          <section aria-label="Show checklist" className="space-y-2 text-sm">
            <h4 className="font-medium">Show checklist</h4>
            <ul className="list-disc space-y-1 pl-4">
              {o.tasks.map((task) => <li key={task.id}>{task.title} · {describeTaskDueDate(task.dueAt)?.label}</li>)}
            </ul>
            <a className="sb-btn-secondary min-h-11" href={`/operations/events/${o.event.id}`}>Open show</a>
            <a className="sb-btn-secondary min-h-11" href="/tasks">Open tasks</a>
          </section>
        ) : null}
        <BookingStageEditor opportunity={o} artistId={artistId} canManage={canManage} onSaved={onSaved} dateConflicts={dateConflicts} />
        <DealCardActions opportunity={o} artistId={artistId} canManage={canManage} />
        <AskGrokBot
          artistId={artistId}
          defaultKind="negotiate"
          opportunityId={o.id}
          defaultSummary={`${o.title}${o.venue ? ` at ${o.venue.name}` : ""}: `}
          disabled={!canManage}
        />
      </div>
    </SurfaceCard>
  );
}

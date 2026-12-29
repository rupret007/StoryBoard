"use client";

import { Badge, SurfaceCard } from "@storyboard/ui";
import {
  catalogSourceLabel,
  formatRecordedShowTime,
  projectOpsShowControl,
  type OpsShowControl,
  type OpsShowControlEvent,
  type OpsShowControlInvoice,
  type OpsShowControlReadiness,
  type OpsShowControlSetlist,
  type OpsShowControlSettlement,
  type OpsWorkspaceFocus,
  type OpsWorkspaceTab
} from "@storyboard/shared";
import type { BookingOpportunity } from "@/lib/types";
import { bookingActionLink, dealNextStep, latestBookedShow, parkedBooking } from "@/lib/booking-deal-copy";
import { BookingStatus } from "../booking/booking-status";
import { lineupStepForAccess, type OperationsAccessState } from "./lineup-step";

type BadgeVariant = "neutral" | "warning" | "success" | "danger";

function eventStatusVariant(status: string | null): BadgeVariant {
  if (status === "confirmed") return "success";
  if (status === "hold") return "warning";
  return "neutral";
}

function readinessVariant(status: string | null): BadgeVariant {
  if (status === "ready") return "success";
  if (status === "attention") return "warning";
  if (status === "not_ready" || status === "blocked") return "danger";
  return "neutral";
}

function showStep(control: OpsShowControl, access: OperationsAccessState, settlementStatus: string | undefined) {
  const { nextAction: next, booking, show } = control;
  if (!next) {
    // The readiness request can succeed without a row for this particular gig.
    const incomplete = booking.availability === "unavailable" || show.readinessAvailability === "unavailable" || access === "unavailable";
    const description = incomplete ? "Refresh Shows to check what needs attention."
      : show.readinessAvailability === "empty" ? "No readiness check for this show yet."
      : show.readinessStatus === "ready" ? "Nothing needs attention."
      : "Check the schedule and lineup for this show.";
    return {
      label: "Open day-of view",
      description,
      href: `/operations/events/${show.eventId}`
    };
  }
  // Anything but a draft lands on this code, so only call it final when it was finalized.
  if (next.code === "after_show_recorded" && settlementStatus !== "finalized") {
    return {
      ...next,
      description: settlementStatus === "voided"
        ? "The settlement was voided. Check the show notes and what the show paid."
        : "Check the show notes and the settlement."
    };
  }
  // Keep the open pitch in view alongside an unfinished show's wrap-up.
  if (show.phase === "overdue" && booking.availability === "ok") {
    switch (next.code) {
      case "review_overdue_gig":
        return { ...next, description: "Add attendance, earnings and notes from the show." };
      case "after_show_settlement":
        return { ...next, description: "Check the show income and expenses." };
      case "finalize_settlement":
        return { ...next, description: "Check the expenses now. Finalizing the settlement locks them in." };
      case "after_show_recorded":
        return { ...next, description: "Check the show notes and the final settlement." };
    }
  }
  switch (next.code) {
    case "record_gig":
      return {
        ...next,
        description: access === "manage"
          ? "You can add a date even if it’s still on hold."
          : "An owner or member can add the next show."
      };
    case "refresh_ops":
      return { ...next, label: "Refresh Shows", description: "Refresh to check which show is next." };
    case "open_day_of":
      return { ...next, label: "Open day-of view", description: "Follow the setlist and schedule as you play." };
    case "setlist_missing":
      return access === "manage"
        ? { ...next, label: "Attach a setlist", description: "Choose a setlist and check how long it runs." }
        : { ...next, label: "Review show details", description: "An owner or member can attach a setlist." };
    case "review_overdue_gig":
      return {
        ...next,
        description: access === "manage"
          ? "Add attendance, money, lessons and how it went with the venue."
          : "An owner or member can add attendance, money, lessons and how it went with the venue."
      };
    case "after_show_settlement":
      return {
        ...next,
        description: access === "manage"
          ? "Next, draft the settlement. You check the numbers before it is final."
          : "An owner or member can draft the settlement next."
      };
    case "after_show_recorded":
      return {
        ...next,
        description: access === "manage"
          ? "The settlement is final. Mark the show completed when you are ready."
          : "The settlement is final. An owner or member can mark the show completed."
      };
    case "finalize_settlement":
      // A draft can belong to an older show than the one in the heading. Then keep its name.
      if (control.show.phase !== "overdue" || !next.href.includes(`event=${control.show.eventId}`)) {
        return { ...next, description: next.nextAction };
      }
      return {
        ...next,
        description: access === "manage"
          ? "Check the draft settlement, then finalize it. That locks this show’s expenses."
          : "An owner or member can check the draft settlement and finalize it."
      };
    default:
      return { ...next, label: next.focus === "details" ? "Review show details" : next.label, description: next.nextAction };
  }
}

function SetSummary({ set }: { set: OpsShowControl["set"] }) {
  if (set.availability === "empty") return null;
  if (set.availability === "unavailable") return <p>Couldn’t load the setlist.</p>;
  if (set.availability === "unassigned") return <p>No setlist assigned</p>;
  if (set.availability === "missing_record") return <p>Assigned setlist not found. Check the setlist for this show.</p>;
  return (
    <div className="[overflow-wrap:anywhere]">
      <h3 className="font-semibold text-[var(--text-primary)]">{set.name}</h3>
      <div className="mt-2 flex flex-wrap gap-2">
        <Badge variant="accent">{catalogSourceLabel(set.sourceKey)}</Badge>
        <Badge variant={set.timingStatus === "timed" ? "success" : set.timingStatus === "incomplete" ? "warning" : "neutral"}>
          {set.timingStatus === "timed" ? "timed" : set.timingStatus === "incomplete" ? "timing incomplete" : "no songs"}
        </Badge>
      </div>
      <p className="mt-2">{set.songCount} song{set.songCount === 1 ? "" : "s"} · {set.durationLabel}</p>
    </div>
  );
}

export function OperationsShowControl({
  hideWhenEmpty = false,
  eventsAvailable,
  readinessAvailable,
  setlistsAvailable,
  bookingsAvailable,
  events,
  readiness,
  setlists,
  bookings,
  invoices,
  settlements,
  accessState,
  onOpenWorkspace
}: {
  hideWhenEmpty?: boolean;
  eventsAvailable: boolean;
  readinessAvailable: boolean;
  setlistsAvailable: boolean;
  bookingsAvailable: boolean;
  events: OpsShowControlEvent[];
  readiness: OpsShowControlReadiness[];
  setlists: OpsShowControlSetlist[];
  bookings: BookingOpportunity[];
  invoices: OpsShowControlInvoice[];
  settlements: OpsShowControlSettlement[];
  accessState: OperationsAccessState;
  onOpenWorkspace: (tab: OpsWorkspaceTab, eventId?: string, focus?: OpsWorkspaceFocus) => void;
}) {
  const control = projectOpsShowControl({
    eventsAvailable,
    readinessAvailable,
    setlistsAvailable,
    bookingsAvailable,
    events,
    readiness,
    setlists,
    bookings,
    invoices,
    settlements
  });
  const { show, set, booking } = control;

  const settlementStatus = (events.find((event) => event.id === show.eventId)?.settlement
    ?? settlements.find((row) => row.event.id === show.eventId))?.status;

  const next = control.nextAction;
  const canManage = accessState === "manage";
  const lineupStep = lineupStepForAccess(next?.code, accessState);
  const workspaceTarget = next?.tab
    ? (() => {
        const params = new URL(next.href, "https://storyboard.local").searchParams;
        return {
          tab: next.tab,
          eventId: params.get("event") ?? undefined,
          focus: next.focus
        };
      })()
    : null;

  // A date-only booking is real, but it cannot be treated as a timed or live gig.
  const pendingTimes = new Set(events.filter((event) =>
    event.type === "gig" && event.status === "confirmed" && !event.startsAt
  ).map((event) => event.id));
  const booked = show.availability === "empty" && bookingsAvailable
    ? latestBookedShow(bookings.filter((row) => row.event && pendingTimes.has(row.event.id)))
    : undefined;
  if (hideWhenEmpty && !booked && show.availability === "empty" && set.availability === "empty" && booking.availability === "empty") return null;

  const missingStart = next?.code === "record_gig" ? booked?.event?.id : undefined;
  // Nothing is scheduled or open, so the empty prompt also names a room kept under Maybe later.
  const parked = bookingsAvailable && next?.code === "record_gig" && !missingStart ? parkedBooking(bookings) : undefined;
  const parkedLink = parked && bookingActionLink(parked, canManage);
  const opportunity = missingStart ? booked : bookings.find((row) => row.id === booking.opportunityId);
  const bookingAction = missingStart
    ? { href: `/operations/events/${encodeURIComponent(missingStart)}`, label: canManage ? "Add start time" : "View show", detail: "Start time not set." }
    : opportunity && next?.code === booking.code ? bookingActionLink(opportunity, canManage) : null;
  const step = bookingAction ? { ...bookingAction, description: bookingAction.detail } : showStep(control, accessState, settlementStatus);
  const bookingDetails = opportunity ? (
    <section aria-label="Booking" className="min-w-0 space-y-2 [overflow-wrap:anywhere] max-lg:not-first:border-t max-lg:not-first:border-[var(--border)] max-lg:not-first:pt-3">
      {bookingAction ? (
        <h2 id="ops-show-control-heading" className="text-xl font-semibold tracking-tight">{opportunity.title}</h2>
      ) : (
        <h3 className="text-lg font-semibold">{opportunity.title}</h3>
      )}
      <BookingStatus booking={opportunity} />
      {!bookingAction && <p className="text-sm">{dealNextStep(opportunity.stage, canManage, opportunity.campaignRecipients?.[0])}</p>}
    </section>
  ) : null;
  const showDetails = (
    <>
      {show.availability === "ok" && (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className={show.phase === "live" ? "sb-kicker" : "text-sm font-semibold"}>
            {show.phase === "live" ? "Live now" : show.phase === "overdue" ? "Still open" : "Next show"}
          </span>
          {show.status && <Badge variant={eventStatusVariant(show.status)}>{show.status}</Badge>}
        </div>
      )}
      {bookingAction ? (
        <h3 className="text-lg font-semibold">{show.title}</h3>
      ) : (
        <h2 id="ops-show-control-heading" className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">
          {show.availability === "empty" ? booked?.title ?? "No upcoming shows" : show.title}
        </h2>
      )}
      {show.availability === "ok" && (
        <>
          {show.location && show.location !== show.title ? <p className="mt-1">{show.location}</p> : null}
          <p className="mt-1 text-sm text-[var(--text-secondary)]">{formatRecordedShowTime(show.startsAt, show.timezone)}</p>
        </>
      )}
    </>
  );
  const description = lineupStep ?? step.description;
  const openStartTime = (eventId: string) => {
    onOpenWorkspace("events", eventId);
    window.requestAnimationFrame(() => {
      const input = document.getElementById(`event-${eventId}`)?.querySelector<HTMLInputElement>('input[type="datetime-local"]');
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: "center" });
    });
  };

  return (
    <section data-testid="ops-show-control" aria-labelledby="ops-show-control-heading">
      <SurfaceCard>
        <div data-testid="ops-show-control-action" className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 max-w-3xl [overflow-wrap:anywhere]">
            {bookingAction ? bookingDetails : showDetails}
            {description && <p id="ops-show-control-next-description" className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]"
              data-testid="ops-show-control-next">{description}</p>}
          </div>
          {next?.code === "record_gig" && !missingStart ? canManage && (
            <button
              type="button"
              data-testid="ops-show-control-primary"
              className="sb-btn-primary w-full shrink-0 sm:w-auto"
              aria-describedby="ops-show-control-next-description"
              onClick={() => {
                onOpenWorkspace("events");
                window.requestAnimationFrame(() => {
                  document.getElementById("ops-add-event")?.scrollIntoView({ block: "start" });
                  document.querySelector<HTMLElement>("#ops-add-event h2")?.focus({ preventScroll: true });
                });
              }}
            >
              Add an event
            </button>
          ) : lineupStep ? null : workspaceTarget && (!missingStart || canManage) ? (
            <button
              type="button"
              data-testid="ops-show-control-primary"
              className="sb-btn-primary w-full shrink-0 sm:w-auto"
              aria-describedby="ops-show-control-next-description"
              onClick={() => missingStart
                ? openStartTime(missingStart)
                : onOpenWorkspace(workspaceTarget.tab, workspaceTarget.eventId, workspaceTarget.focus)}
            >
              {step.label}
            </button>
          ) : (
            <a
              data-testid="ops-show-control-primary"
              className="sb-btn-primary w-full shrink-0 sm:w-auto"
              aria-describedby={description ? "ops-show-control-next-description" : undefined}
              href={step.href}
            >
              {step.label}
            </a>
          )}
        </div>

        <div data-testid="ops-show-control-posture" className="mt-3 grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
          {show.availability === "ok" ? (
            <>
              {bookingAction && <div className="[overflow-wrap:anywhere]">{showDetails}</div>}
              {show.phase === "overdue" ? (
                <p data-testid="ops-show-control-wrap-up" className="text-sm font-semibold">
                  {show.wrapUpRecorded ? "After-show facts are recorded" : "After-show wrap-up is ready"}
                </p>
              ) : show.readinessAvailability === "ok" ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm">Show readiness {show.readinessScore}/100</span>
                  <Badge variant={readinessVariant(show.readinessStatus)}>
                    {show.readinessStatus === "attention" ? "Needs attention" : (show.readinessStatus ?? "unknown").replaceAll("_", " ")}
                  </Badge>
                </div>
              ) : next ? (
                <p className="text-sm text-[var(--text-muted)]">
                  {show.readinessAvailability === "unavailable" ? "Couldn’t load show readiness." : "No readiness check on file."}
                </p>
              ) : null}
              {set.availability === "unassigned" && next?.code === "setlist_missing" ? null : (
                <div className="text-sm text-[var(--text-secondary)]"><SetSummary set={set} /></div>
              )}
            </>
          ) : null}
          {!bookingAction && bookingDetails}
          {parked && parkedLink && (
            <section aria-label="Booking" className="space-y-2 [overflow-wrap:anywhere] max-lg:border-t max-lg:border-[var(--border)] max-lg:pt-3">
              <h3 className="text-lg font-semibold">{parked.title}</h3>
              <BookingStatus booking={parked} />
              <a className="sb-btn-secondary min-h-11 w-full sm:w-auto" href={parkedLink.href}>{parkedLink.label}</a>
            </section>
          )}
          {booked && !missingStart && (
            <div className="space-y-1 [overflow-wrap:anywhere]">
              {bookingAction && <h3 className="font-semibold">{booked.title}</h3>}
              <BookingStatus booking={booked} />
              <p className="text-sm text-[var(--text-secondary)]">Start time not set.</p>
              {canManage && booked.event && (
                <button type="button" className="sb-btn-secondary min-h-11 w-full sm:w-auto" onClick={() => openStartTime(booked.event!.id)}>
                  Add start time
                </button>
              )}
            </div>
          )}
          {bookingAction && show.availability === "empty" && !booked && <p className="text-sm text-[var(--text-muted)]">No upcoming shows</p>}
          {booking.availability === "unavailable" && (
            <p className="text-sm text-[var(--text-muted)] lg:col-span-full">Couldn’t load bookings. Refresh Shows to try again.</p>
          )}
        </div>
      </SurfaceCard>
    </section>
  );
}

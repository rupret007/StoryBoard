"use client";

import { Badge, SurfaceCard } from "@storyboard/ui";
import {
  catalogSourceLabel,
  describeBookingTarget,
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
import { bookingStageLabel } from "@/lib/booking-stage-labels";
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

function showStep(control: OpsShowControl, access: OperationsAccessState): {
  label: string; description: string; href: string; showBooking?: boolean;
} {
  const { nextAction: next, booking } = control;
  if (!next) {
    return {
      label: "Open day-of view",
      description: "Check the schedule and lineup for this show.",
      href: `/operations/events/${control.show.eventId}`
    };
  }
  if (booking.availability === "ok" && next.code === booking.code) {
    const id = booking.opportunityId && encodeURIComponent(booking.opportunityId);
    const href = next.href === "/booking" && id ? `/booking?opportunity=${id}#opportunity-${id}` : next.href;
    return { ...next, href, description: booking.nextAction, showBooking: true };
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
  if (hideWhenEmpty && show.availability === "empty" && set.availability === "empty" && booking.availability === "empty") return null;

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

  const opportunity = bookings.find((row) => row.id === booking.opportunityId);
  const target = opportunity && describeBookingTarget({ targetDate: opportunity.targetDate, stage: opportunity.stage });
  const step = showStep(control, accessState);
  const bookingDetails = booking.availability === "ok" ? (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2">
        <p className="sb-kicker">Booking</p>
        <Badge variant={booking.stage === "hold" ? "warning" : "neutral"}>{bookingStageLabel(booking.stage)}</Badge>
        {booking.openCount > 1 ? <span className="text-xs text-[var(--text-muted)]">{booking.openCount} open</span> : null}
      </div>
      <h3 className="mt-2 text-lg font-semibold">{control.booking.title}</h3>
      {opportunity?.venue?.name && opportunity.venue.name !== booking.title ? <p>{opportunity.venue.name}</p> : null}
      {target && target.timing !== "none" ? <p className="text-sm text-[var(--text-secondary)]">{target.label}</p> : null}
    </div>
  ) : null;

  return (
    <section data-testid="ops-show-control" aria-labelledby="ops-show-control-heading">
      <SurfaceCard>
        <div data-testid="ops-show-control-action" className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 max-w-3xl [overflow-wrap:anywhere]">
            {show.availability === "ok" ? (
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold">
                  {show.phase === "live" ? "Live now" : show.phase === "overdue" ? "Still open" : "Next show"}
                </span>
                {show.status ? <Badge variant={eventStatusVariant(show.status)}>{show.status}</Badge> : null}
              </div>
            ) : null}
            <h2 id="ops-show-control-heading" className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">
              {show.availability === "empty" ? "No upcoming shows" : show.title}
            </h2>
            {show.availability === "ok" ? (
              <>
                {show.location && show.location !== show.title ? <p className="mt-1">{show.location}</p> : null}
                <p className="mt-1 text-sm text-[var(--text-secondary)]">{formatRecordedShowTime(show.startsAt, show.timezone)}</p>
              </>
            ) : null}
            {step.showBooking ? <div className="mt-3">{bookingDetails}</div> : null}
            <p id="ops-show-control-next-description" className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]"
              data-testid="ops-show-control-next">{lineupStep ?? step.description}</p>
          </div>
          {next?.code === "record_gig" ? canManage && (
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
          ) : lineupStep ? null : workspaceTarget ? (
            <button
              type="button"
              data-testid="ops-show-control-primary"
              className="sb-btn-primary w-full shrink-0 sm:w-auto"
              aria-describedby="ops-show-control-next-description"
              onClick={() => onOpenWorkspace(workspaceTarget.tab, workspaceTarget.eventId, workspaceTarget.focus)}
            >
              {step.label}
            </button>
          ) : (
            <a
              data-testid="ops-show-control-primary"
              className="sb-btn-primary w-full shrink-0 sm:w-auto"
              href={step.href}
              aria-describedby="ops-show-control-next-description"
            >
              {step.label}
            </a>
          )}
        </div>

        <div data-testid="ops-show-control-posture" className="mt-3 grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
          {show.availability === "ok" ? (
            <>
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
              ) : (
                <p className="text-sm text-[var(--text-muted)]">
                  {show.readinessAvailability === "unavailable" ? "Couldn’t load show readiness." : "No readiness check on file."}
                </p>
              )}
              {set.availability === "unassigned" && next?.code === "setlist_missing" ? null : (
                <div className="text-sm text-[var(--text-secondary)]"><SetSummary set={set} /></div>
              )}
            </>
          ) : null}
          {!step.showBooking && bookingDetails}
          {booking.availability === "unavailable" || (booking.availability === "empty" && show.availability === "empty") ? (
            <p className="text-xs text-[var(--text-muted)] lg:col-span-full">{booking.nextAction}</p>
          ) : null}
        </div>
      </SurfaceCard>
    </section>
  );
}

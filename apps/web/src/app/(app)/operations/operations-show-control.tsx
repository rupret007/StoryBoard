"use client";

import { Badge, SurfaceCard } from "@storyboard/ui";
import {
  catalogSourceLabel,
  formatRecordedShowTime,
  projectOpsShowControl,
  type OpsShowControl,
  type OpsShowControlBooking,
  type OpsShowControlEvent,
  type OpsShowControlInvoice,
  type OpsShowControlReadiness,
  type OpsShowControlSetlist,
  type OpsShowControlSettlement,
  type OpsWorkspaceFocus,
  type OpsWorkspaceTab
} from "@storyboard/shared";
import { CalendarDays, ListMusic } from "lucide-react";
import { bookingActionLink, dealNextStep } from "@/lib/booking-deal-copy";
import { BookingStatus } from "../booking/booking-status";
import { lineupStepForAccess, type OperationsAccessState } from "./lineup-step";

type BadgeVariant = "neutral" | "warning" | "success" | "danger" | "accent";

function eventStatusVariant(status: string | null): BadgeVariant {
  if (status === "confirmed") return "success";
  if (status === "hold") return "warning";
  return "neutral";
}

function phaseVariant(phase: OpsShowControl["show"]["phase"]): BadgeVariant {
  if (phase === "live") return "success";
  if (phase === "upcoming") return "accent";
  if (phase === "overdue") return "danger";
  return "neutral";
}

function readinessVariant(status: string | null): BadgeVariant {
  if (status === "ready") return "success";
  if (status === "attention") return "warning";
  if (status === "not_ready" || status === "blocked") return "danger";
  return "neutral";
}

function phaseLabel(phase: OpsShowControl["show"]["phase"]) {
  if (phase === "live") return "live now";
  if (phase === "upcoming") return "upcoming";
  if (phase === "overdue") return "still open";
  return "none recorded";
}

export function OperationsShowControl({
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
  eventsAvailable: boolean;
  readinessAvailable: boolean;
  setlistsAvailable: boolean;
  bookingsAvailable: boolean;
  events: OpsShowControlEvent[];
  readiness: OpsShowControlReadiness[];
  setlists: OpsShowControlSetlist[];
  bookings: OpsShowControlBooking[];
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
  const next = control.nextAction;
  const readinessMissing = control.show.readinessAvailability === "empty";
  const missingCheck = "No readiness check for this show yet.";
  const needsRefresh = !bookingsAvailable || !readinessAvailable || accessState === "unavailable";
  const summary = needsRefresh
    ? "Refresh Shows to check what needs attention."
    : readinessMissing
      ? missingCheck
      : control.show.readinessStatus === "ready" ? "Nothing needs attention." : "Check show details below.";
  const showTime = (
    <p className="mt-2 text-sm text-[var(--text-secondary)]">
      {formatRecordedShowTime(control.show.startsAt, control.show.timezone)}
    </p>
  );
  const canManage = accessState === "manage";
  const booking = bookings.find(({ id }) => id === control.booking.opportunityId);
  const bookingAction = booking && next?.code === control.booking.code ? bookingActionLink(booking, canManage) : null;
  const addEvent = next?.code === "record_gig";
  // A payment or settlement can belong to a different gig from the one on the calendar.
  const moneyStatus = next?.code === "record_payment" ? "Unpaid invoice"
    : next?.code === "create_settlement" || next?.code === "finalize_settlement" ? "Unfinished settlement" : null;
  const showLeads = !bookingAction && !moneyStatus && control.show.availability === "ok";
  const heading = bookingAction ? control.booking.title : addEvent ? "No upcoming shows" : moneyStatus ?? control.show.title;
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

  return (
    <section
      data-testid="ops-show-control"
      aria-labelledby="ops-show-control-heading"
      className="rounded-[var(--radius-xl)] border border-[var(--border-strong)] bg-[var(--surface-1)] p-5 shadow-[var(--shadow-sm)]"
    >
      <article
        data-testid={next ? "ops-show-control-action" : undefined}
        className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="min-w-0">
          {bookingAction && <p className="mb-2 text-sm font-medium text-[var(--text-muted)]">Booking</p>}
          <h2 id="ops-show-control-heading" tabIndex={-1} className="text-xl font-semibold [overflow-wrap:anywhere]">
            {heading}
          </h2>
          {showLeads && showTime}
          {!addEvent && (
            <p
              id="ops-show-control-next-description"
              className="mt-2 text-sm leading-relaxed [overflow-wrap:anywhere]"
              data-testid="ops-show-control-next"
            >
              {bookingAction && booking ? (
                <><BookingStatus booking={booking} />{bookingAction.detail}</>
              ) : next?.code === "refresh_ops" ? "Refresh Shows to try again." : lineupStep ?? next?.nextAction ?? summary}
            </p>
          )}
          {addEvent && accessState === "read_only" && (
            <p className="mt-2 text-sm text-[var(--text-secondary)]">An owner or member can add a show.</p>
          )}
        </div>
        {next && !lineupStep && !addEvent ? (
          workspaceTarget ? (
            <button
              type="button"
              data-testid="ops-show-control-primary"
              className="sb-btn-primary w-full shrink-0 justify-center sm:w-auto"
              aria-describedby="ops-show-control-next-description"
              onClick={() => onOpenWorkspace(workspaceTarget.tab, workspaceTarget.eventId, workspaceTarget.focus)}
            >
              {next.label}
            </button>
          ) : (
            <a
              data-testid="ops-show-control-primary"
              className="sb-btn-primary w-full shrink-0 justify-center sm:w-auto"
              href={bookingAction?.href ?? next.href}
              aria-describedby="ops-show-control-next-description"
            >
              {bookingAction?.label ?? next.label}
            </a>
          )
        ) : canManage && addEvent ? (
          <button
            type="button"
            data-testid="ops-show-control-primary"
            className="sb-btn-primary w-full shrink-0 justify-center sm:w-auto"
            onClick={() => {
              onOpenWorkspace("events");
              window.requestAnimationFrame(() => {
                const form = document.getElementById("ops-add-event");
                form?.scrollIntoView({ block: "start" });
                form?.querySelector("input")?.focus({ preventScroll: true });
              });
            }}
          >
            Add an event
          </button>
        ) : null}
      </article>

      <div data-testid="ops-show-control-posture" className="mt-3 grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
        {control.show.availability === "empty" && !addEvent && (
          <p className="text-sm text-[var(--text-secondary)] lg:col-span-3">{control.show.title}.</p>
        )}
        {control.show.availability === "ok" && <SurfaceCard padding="sm" className="flex flex-col">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Show</p>
            <CalendarDays className="h-4 w-4 text-[var(--accent)]" aria-hidden />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Badge variant={phaseVariant(control.show.phase)}>{phaseLabel(control.show.phase)}</Badge>
            {control.show.status ? <Badge variant={eventStatusVariant(control.show.status)}>{control.show.status}</Badge> : null}
          </div>
          {!showLeads && (
            <>
              <h3 className="mt-3 text-lg font-semibold [overflow-wrap:anywhere]">{control.show.title}</h3>
              {showTime}
            </>
          )}
          <p className="mt-1 text-sm text-[var(--text-muted)] [overflow-wrap:anywhere]">{control.show.location ?? "Location not recorded"}</p>
          {control.show.phase === "overdue" ? (
            <div data-testid="ops-show-control-wrap-up" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
              <p className="text-sm font-semibold text-amber-100">{control.show.wrapUpRecorded ? "After-show facts are recorded" : "After-show wrap-up is ready"}</p>
              <p className="mt-1 text-xs leading-relaxed text-amber-100/80">
                {control.show.wrapUpRecorded
                  ? "Attendance, money, lessons, or the relationship outcome is already saved. Next is a draft settlement when you are ready. BandDuder will not invent net or close the gig."
                  : "Record attendance, gross revenue, lessons, and the buyer or venue relationship outcome. Pre-show gaps stay visible in the record, but they no longer hide this follow-through."}
              </p>
            </div>
          ) : control.show.readinessAvailability === "ok" ? (
            <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={readinessVariant(control.show.readinessStatus)}>
                  {(control.show.readinessStatus ?? "unknown").replaceAll("_", " ")}
                </Badge>
                <span className="text-sm font-semibold">{control.show.readinessScore}/100</span>
                <span className="text-xs text-[var(--text-muted)]">{control.show.confidenceLabel} record confidence</span>
              </div>
              {control.show.readinessHeadline ? (
                <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">{control.show.readinessHeadline}</p>
              ) : null}
            </div>
          ) : needsRefresh || next ? (
            <p className="mt-3 text-sm text-[var(--text-muted)]">
              {readinessMissing ? missingCheck : "Readiness data unavailable."}
            </p>
          ) : null}
        </SurfaceCard>}

        {control.show.availability === "ok" && <SurfaceCard padding="sm" className="flex flex-col">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Set</p>
            <ListMusic className="h-4 w-4 text-[var(--accent)]" aria-hidden />
          </div>
          {control.set.availability === "unavailable" ? (
            <>
              <h3 className="mt-3 text-lg font-semibold [overflow-wrap:anywhere]">Set data unavailable</h3>
              <p className="mt-2 text-sm text-[var(--text-secondary)]">
                This show has a setlist ID, but BandDuder could not verify the running order. It will not substitute another set.
              </p>
            </>
          ) : control.set.availability === "unassigned" ? (
            <>
              <h3 className="mt-3 text-lg font-semibold [overflow-wrap:anywhere]">No setlist assigned</h3>
              <p className="mt-2 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">
                {control.show.title} has no recorded set. Attach an existing imported or manually maintained set below. BandDuder will not invent a running order.
              </p>
            </>
          ) : control.set.availability === "missing_record" ? (
            <>
              <h3 className="mt-3 text-lg font-semibold [overflow-wrap:anywhere]">Assigned set not found</h3>
              <p className="mt-2 text-sm text-[var(--text-secondary)]">
                The show points to a setlist that was not returned. Review the assignment instead of substituting another set.
              </p>
            </>
          ) : (
            <>
              <h3 className="mt-3 text-lg font-semibold [overflow-wrap:anywhere]">{control.set.name}</h3>
              <div className="mt-2 flex flex-wrap gap-2">
                <Badge variant="accent">{catalogSourceLabel(control.set.sourceKey)}</Badge>
                <Badge variant={control.set.timingStatus === "timed" ? "success" : control.set.timingStatus === "incomplete" ? "warning" : "neutral"}>
                  {control.set.timingStatus === "timed" ? "timed" : control.set.timingStatus === "incomplete" ? "timing incomplete" : "no songs"}
                </Badge>
              </div>
              <p className="mt-3 text-sm text-[var(--text-secondary)]">{control.set.durationLabel}</p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                {control.set.songCount} recorded song{control.set.songCount === 1 ? "" : "s"}
              </p>
            </>
          )}
        </SurfaceCard>}

        {!bookingAction && <SurfaceCard padding="sm" className={control.show.availability === "ok" ? "" : "lg:col-span-3"}>
          <p className="text-sm font-medium text-[var(--text-muted)]">Booking</p>
          {control.booking.availability === "unavailable" ? (
            <p className="mt-2 text-sm">Bookings couldn&apos;t be loaded. Refresh Shows to try again.</p>
          ) : booking ? (
            <>
              <h3 className="mt-2 text-lg font-semibold [overflow-wrap:anywhere]">{control.booking.title}</h3>
              <div className="mt-2"><BookingStatus booking={booking} /></div>
              <p className="mt-3 text-sm">{dealNextStep(booking.stage, canManage)}</p>
            </>
          ) : (
            <p className="mt-2 text-sm">No open bookings.</p>
          )}
        </SurfaceCard>}
      </div>
    </section>
  );
}

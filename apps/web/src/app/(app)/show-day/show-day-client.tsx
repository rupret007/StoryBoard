"use client";

import { Badge } from "@storyboard/ui";
import { useState } from "react";
import { ShowDayLiveTools } from "@/components/show-day-live-tools";
import type { SettlementPanel, ShowDayLineupPerson, ShowDayNote, ShowDayTimelineSlot } from "@/lib/band-manager-view";
import type { ShowCalendarEvent } from "@/lib/show-calendar-ics";

export type ShowDayModel = {
  eventId: string;
  title: string;
  statusLabel: string;
  statusTone: "success" | "warning" | "neutral" | "danger";
  kicker: string;
  subtitle: string;
  zoneNote: string | null;
  timeline: ShowDayTimelineSlot[];
  participants?: ShowDayLineupPerson[];
  notes: ShowDayNote[];
  advanceLabel: string;
  advanceHref: string;
  settlement: SettlementPanel;
  fullRecordHref: string;
  /** Assigned set list. Missing means the show still needs one before Stage mode. */
  stageHref?: string | null;
  /** Where to attach a set list when Stage mode has nothing to open. */
  attachHref?: string;
  /** Plain-text sheet for the band group text. Copy only. */
  showSheet?: string;
  /** Recorded show fields for a local calendar file and a map link. No origin. */
  calendar?: ShowCalendarEvent | null;
};

/** One show-day screen: recorded run of show, then the saved settlement. Nothing here sends or finalizes. */
export function ShowDayClient({ model }: { model: ShowDayModel }) {
  const [mode, setMode] = useState<"run" | "settlement">("run");
  const settlement = model.settlement;
  return (
    <div className="show-day-packet min-w-0 space-y-4" data-testid="show-day-mode">
      <header className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="sb-kicker">{model.kicker}</p>
          <Badge variant={model.statusTone}>{model.statusLabel}</Badge>
          <button type="button" className="sb-btn-ghost ml-auto print:hidden" onClick={() => window.print()}>Print show packet</button>
        </div>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight wrap-anywhere">{model.title}</h1>
        {model.subtitle ? <p className="mt-1 text-sm text-[var(--text-secondary)] wrap-anywhere">{model.subtitle}</p> : null}
      </header>
      <ShowDayLiveTools stageHref={model.stageHref ?? null} attachHref={model.attachHref ?? model.fullRecordHref} sheet={model.showSheet ?? ""} calendar={model.calendar ?? null} />
      <div role="tablist" aria-label="Show day" data-testid="show-day-toggle" className="flex gap-2 lg:hidden">
        <button type="button" role="tab" id="show-day-tab-run" aria-selected={mode === "run"} aria-controls="show-day-panel-run"
          className={`inline-flex min-h-11 flex-1 items-center justify-center rounded-full px-3 text-sm font-semibold ${mode === "run" ? "bg-[var(--text-primary)] text-[var(--canvas)]" : "bg-[var(--surface-2)] text-[var(--text-secondary)]"}`}
          onClick={() => setMode("run")}>Run of show</button>
        <button type="button" role="tab" id="show-day-tab-settlement" aria-selected={mode === "settlement"} aria-controls="show-day-panel-settlement"
          className={`inline-flex min-h-11 flex-1 items-center justify-center rounded-full px-3 text-sm font-semibold ${mode === "settlement" ? "bg-[var(--text-primary)] text-[var(--canvas)]" : "bg-[var(--surface-2)] text-[var(--text-secondary)]"}`}
          onClick={() => setMode("settlement")}>Settlement</button>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <section id="show-day-panel-run" role="tabpanel" aria-labelledby="show-day-tab-run" className={mode === "run" ? "min-w-0 space-y-4" : "hidden min-w-0 space-y-4 lg:block"}>
          <div>
            <h2 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Run of show</h2>
            <ol className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-5" data-testid="show-day-timeline">
              {model.timeline.map((slot) => (
                <li key={slot.key} className={`min-w-0 rounded-xl border px-2 py-2 text-center ${slot.key === "set" ? "border-[var(--accent)] bg-[var(--accent-muted)]" : "border-[var(--border)] bg-[var(--surface-0)]"}`}>
                  <p className="text-[11px] font-semibold uppercase leading-tight text-[var(--text-muted)] [overflow-wrap:anywhere]">{slot.label}</p>
                  <p className="mt-1 text-sm font-semibold leading-tight tabular-nums [overflow-wrap:anywhere]">{slot.time}</p>
                </li>
              ))}
            </ol>
            {model.zoneNote ? <p className="mt-2 text-xs text-[var(--text-muted)]">{model.zoneNote}</p> : null}
          </div>
          <div>
            <h2 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Who&apos;s coming</h2>
            {(model.participants ?? []).length ? (
              <ul className="mt-2 divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface-0)]" data-testid="show-day-lineup">
                {(model.participants ?? []).map((person) => (
                  <li key={person.id} className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <p className="font-semibold wrap-anywhere">{person.name}</p>
                      <p className="text-[var(--text-secondary)] wrap-anywhere">{person.role}</p>
                    </div>
                    <p className="text-[var(--text-secondary)]">{person.availability}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="mt-2 space-y-2">
                <p className="text-sm text-[var(--text-secondary)]">No lineup is recorded for this show.</p>
                <a className="sb-btn-secondary inline-flex min-h-11 w-full items-center justify-center sm:w-auto" href={model.fullRecordHref}>Add who&apos;s coming</a>
              </div>
            )}
          </div>
          <div>
            <h2 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Contacts and gear</h2>
            {model.notes.length ? (
              <ul className="mt-2 divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface-0)]">
                {model.notes.map((note) => (
                  <li key={`${note.label}:${note.title}`} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3 px-3 py-3 text-sm">
                    <p className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">{note.label}</p>
                    <div className="min-w-0">
                      {note.href ? <a className="font-semibold underline wrap-anywhere" href={note.href}>{note.title}</a> : <p className="font-semibold wrap-anywhere">{note.title}</p>}
                      <p className="text-[var(--text-secondary)] wrap-anywhere">{note.detail}</p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-2 text-sm text-[var(--text-secondary)]">No contacts or gear notes are recorded.</p>}
            <p className="mt-3 text-sm text-[var(--text-secondary)]">{model.advanceLabel}</p>
            <a className="sb-btn-secondary mt-2 w-full sm:w-auto" href={model.advanceHref}>Open advance sheet</a>
          </div>
        </section>
        <section id="show-day-panel-settlement" role="tabpanel" aria-labelledby="show-day-tab-settlement" data-testid="show-day-settlement" className={mode === "settlement" ? "min-w-0" : "hidden min-w-0 lg:block"}>
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Settlement</h2>
            <p className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">{settlement.status}</p>
          </div>
          {settlement.currencyReviewMessage ? <p className="mt-3 text-sm text-[var(--text-secondary)]">{settlement.currencyReviewMessage}</p> : null}
          {settlement.empty ? <p className="mt-3 text-sm text-[var(--text-secondary)]">{settlement.empty}</p> : (
            <dl className="mt-2 divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface-0)] px-3">
              {settlement.lines.map((line) => (
                <div key={line.label} className={`flex items-baseline justify-between gap-3 py-2 text-sm ${line.label === "Net" ? "font-semibold" : ""}`}>
                  <dt className={line.label === "Net" ? "" : "text-[var(--text-secondary)]"}>{line.label}</dt>
                  <dd className={`shrink-0 tabular-nums ${line.tone === "positive" ? "text-[var(--success)]" : line.tone === "negative" ? "text-[var(--danger)]" : ""}`}>{line.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {settlement.splits.length ? (
            <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface-0)] px-3 py-3">
              {settlement.even ? <p className="flex justify-between gap-3 text-sm"><span className="text-[var(--text-secondary)]">Even split</span><span className="shrink-0 font-semibold tabular-nums">{settlement.even}</span></p> : <p className="text-sm font-semibold">Member split</p>}
              <ul className="mt-2 space-y-1 text-sm" aria-label="Member shares">
                {settlement.splits.map((split) => (
                  <li key={split.id} className="flex justify-between gap-3">
                    <span className="min-w-0 wrap-anywhere">{split.label}</span>
                    <span className="shrink-0 tabular-nums">{split.amount}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="mt-3 text-xs text-[var(--text-muted)]">Review and save on the settlement sheet. Nothing is paid or sent from this screen.</p>
          <a className="sb-btn-primary mt-3 w-full" href={settlement.href}>Open settlement sheet</a>
        </section>
      </div>
      <a className="inline-flex min-h-11 items-center text-sm underline" href={model.fullRecordHref}>Full show record</a>
    </div>
  );
}

"use client";

import Link from "next/link";
import { useState } from "react";
import { showSheetForClipboard } from "@/lib/band-manager-view";
import { buildShowCalendarIcs, buildVenueDirectionsUrl, showCalendarFilename, type ShowCalendarEvent } from "@/lib/show-calendar-ics";

/**
 * Thumb-sized jumps from Show Day into live lyrics and the private calendar feed,
 * plus a copy-only show sheet, a calendar file, and a map link. Nothing here sends a message.
 */
export function ShowDayLiveTools({
  stageHref,
  attachHref,
  sheet = "",
  calendar = null
}: {
  stageHref: string | null;
  /** Null when another card on the page already offers "Attach a setlist". */
  attachHref: string | null;
  sheet?: string;
  calendar?: ShowCalendarEvent | null;
}) {
  const setlistHref = stageHref ?? attachHref;
  const stageLabel = stageHref ? "Open Stage mode" : "Attach a setlist for Stage mode";
  const stageClass = stageHref ? "sb-btn-primary min-h-11 w-full" : "sb-btn-secondary min-h-11 w-full";
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const [calendarError, setCalendarError] = useState(false);
  const [copiedText, setCopiedText] = useState("");

  function browserOrigin() {
    if (typeof window === "undefined") return "";
    const origin = window.location?.origin;
    return typeof origin === "string" ? origin : "";
  }

  async function copySheet() {
    const text = showSheetForClipboard(sheet, stageHref, browserOrigin());
    setCopiedText(text);
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      setCopyState("manual");
    }
  }

  function downloadCalendar() {
    if (!calendar) return;
    setCalendarError(false);
    let url: string | undefined;
    let link: HTMLAnchorElement | undefined;
    try {
      const body = buildShowCalendarIcs({ ...calendar, appOrigin: browserOrigin() }, new Date());
      if (!body) {
        setCalendarError(true);
        return;
      }
      const fileUrl = URL.createObjectURL(new Blob([body], { type: "text/calendar;charset=utf-8" }));
      url = fileUrl;
      link = document.createElement("a");
      link.href = fileUrl;
      link.download = showCalendarFilename(calendar);
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      // iOS Safari reads the blob after click returns. Revoking here cancels the download.
      window.setTimeout(() => URL.revokeObjectURL(fileUrl), 1000);
    } catch {
      if (url) URL.revokeObjectURL(url);
      setCalendarError(true);
    } finally {
      link?.remove();
    }
  }

  const downloadable = Boolean(calendar && buildShowCalendarIcs({ ...calendar, appOrigin: browserOrigin() }));
  const directions = calendar ? buildVenueDirectionsUrl(calendar) : null;
  const idle = downloadable || directions
    ? "Add to Calendar saves a file on this device. Directions opens a map when a venue is recorded. Nothing is sent."
    : "These only open pages in BandDuder, or copy text onto this device. Nothing is sent.";

  return (
    <div data-testid="show-day-live-tools" className="min-w-0 space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        {setlistHref ? <Link className={stageClass} href={setlistHref} onNavigate={(event) => {
          // The offline reader handles document navigations, never RSC fetches.
          if (stageHref && !navigator.onLine) {
            event.preventDefault();
            window.location.assign(stageHref);
          }
        }}>{stageLabel}</Link> : null}
        <Link className="sb-btn-secondary min-h-11 w-full" href="/calendar#subscribe-calendar">Subscribe to calendar (.ics)</Link>
      </div>
      <div className={`grid min-w-0 gap-2 ${downloadable ? "grid-cols-2" : "grid-cols-1"}`}>
        <button type="button" className="sb-btn-secondary min-h-[44px] w-full min-w-0 whitespace-normal text-center" data-testid="copy-show-sheet" onClick={() => copySheet()}>Copy show sheet</button>
        {downloadable ? (
          <button type="button" className="sb-btn-secondary min-h-[44px] w-full min-w-0 whitespace-normal text-center" data-testid="add-to-calendar" onClick={() => downloadCalendar()}>Add to Calendar</button>
        ) : null}
      </div>
      {calendarError ? (
        <p role="alert" className="text-sm text-amber-100">Could not download the calendar file. Try again or use Subscribe to calendar above.</p>
      ) : null}
      {directions ? (
        <a className="sb-btn-secondary min-h-[44px] w-full min-w-0" data-testid="show-directions" href={directions} target="_blank" rel="noopener noreferrer">Directions</a>
      ) : null}
      <p role="status" className="text-xs text-[var(--text-secondary)]">
        {copyState === "copied" ? "Show sheet copied. Nothing was sent." : copyState === "manual" ? "Select and copy the show sheet. Nothing was sent." : idle}
      </p>
      {copyState === "manual" ? (
        <textarea aria-label="Show sheet text" className="sb-input box-border min-h-[44px] w-full min-w-0 max-w-full" readOnly value={copiedText} rows={8} />
      ) : null}
    </div>
  );
}

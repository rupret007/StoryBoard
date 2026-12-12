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
  attachHref: string;
  sheet?: string;
  calendar?: ShowCalendarEvent | null;
}) {
  const stageLabel = stageHref ? "Open Stage mode" : "Attach a setlist for Stage mode";
  const stageClass = stageHref ? "sb-btn-primary min-h-11 w-full" : "sb-btn-secondary min-h-11 w-full";
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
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
    if (!calendar || typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
    const body = buildShowCalendarIcs({ ...calendar, appOrigin: browserOrigin() }, new Date());
    if (!body) return;
    const blob = new Blob([body], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = showCalendarFilename(calendar);
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
      // iOS Safari reads the blob after click returns. Revoking here cancels the download.
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      URL.revokeObjectURL(url);
    }
  }

  const downloadable = Boolean(calendar && buildShowCalendarIcs({ ...calendar, appOrigin: browserOrigin() }));
  const directions = calendar ? buildVenueDirectionsUrl(calendar) : null;
  const idle = downloadable || directions
    ? "Add to Calendar saves a file on this device. Directions opens a map when a venue is recorded. Nothing is sent."
    : "These only open pages in StoryBoard, or copy text onto this device. Nothing is sent.";

  return (
    <div data-testid="show-day-live-tools" className="min-w-0 space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <Link className={stageClass} href={stageHref ?? attachHref}>{stageLabel}</Link>
        <Link className="sb-btn-secondary min-h-11 w-full" href="/calendar#subscribe-calendar">Subscribe to calendar (.ics)</Link>
      </div>
      <div className={`grid min-w-0 gap-2 ${downloadable ? "grid-cols-2" : "grid-cols-1"}`}>
        <button type="button" className="sb-btn-secondary min-h-[44px] w-full min-w-0 whitespace-normal text-center" data-testid="copy-show-sheet" onClick={() => copySheet()}>Copy show sheet</button>
        {downloadable ? (
          <button type="button" className="sb-btn-secondary min-h-[44px] w-full min-w-0 whitespace-normal text-center" data-testid="add-to-calendar" onClick={() => downloadCalendar()}>Add to Calendar</button>
        ) : null}
      </div>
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

"use client";

import Link from "next/link";
import { useState } from "react";
import { showSheetForClipboard } from "@/lib/band-manager-view";

/**
 * Thumb-sized jumps from Show Day into live lyrics and the private calendar feed,
 * plus a copy-only show sheet for the band group text. Nothing here sends a message.
 */
export function ShowDayLiveTools({
  stageHref,
  attachHref,
  sheet = ""
}: {
  stageHref: string | null;
  attachHref: string;
  sheet?: string;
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

  return (
    <div data-testid="show-day-live-tools" className="min-w-0 space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <Link className={stageClass} href={stageHref ?? attachHref}>{stageLabel}</Link>
        <Link className="sb-btn-secondary min-h-11 w-full" href="/calendar#subscribe-calendar">Subscribe to calendar (.ics)</Link>
      </div>
      <button type="button" className="sb-btn-secondary min-h-[44px] w-full" data-testid="copy-show-sheet" onClick={() => copySheet()}>Copy show sheet</button>
      <p role="status" className="text-xs text-[var(--text-secondary)]">
        {copyState === "copied" ? "Show sheet copied. Nothing was sent." : copyState === "manual" ? "Select and copy the show sheet. Nothing was sent." : "These only open pages in StoryBoard, or copy text onto this device. Nothing is sent."}
      </p>
      {copyState === "manual" ? (
        <textarea aria-label="Show sheet text" className="sb-input box-border min-h-[44px] w-full min-w-0 max-w-full" readOnly value={copiedText} rows={8} />
      ) : null}
    </div>
  );
}

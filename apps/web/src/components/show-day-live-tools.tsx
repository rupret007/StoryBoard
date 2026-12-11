"use client";

import { useState } from "react";
import { BottomSheet } from "@/components/mobile/BottomSheet";

/** Thumb-sized jumps from Show Day into live lyrics and the private calendar feed. */
export function ShowDayLiveTools({
  stageHref,
  attachHref
}: {
  stageHref: string | null;
  attachHref: string;
}) {
  const [open, setOpen] = useState(false);
  const calendarHref = "/calendar#subscribe-calendar";
  const stageLabel = stageHref ? "Open Stage mode" : "Attach a setlist for Stage mode";
  const stageClass = stageHref ? "sb-btn-primary min-h-11 w-full" : "sb-btn-secondary min-h-11 w-full";
  const stageLink = stageHref ?? attachHref;

  return (
    <div data-testid="show-day-live-tools" className="min-w-0 space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <a className={stageClass} href={stageLink}>{stageLabel}</a>
        <a className="sb-btn-secondary min-h-11 w-full" href={calendarHref}>Subscribe to calendar (.ics)</a>
      </div>
      <button type="button" className="sb-btn-secondary min-h-11 w-full lg:hidden" onClick={() => setOpen(true)}>
        Show actions
      </button>
      <BottomSheet
        open={open}
        onOpenChange={setOpen}
        title="Show actions"
        description="Open Stage mode for this set list, or subscribe this phone to the band calendar. Nothing is sent."
      >
        <div className="grid gap-2">
          <a className={stageClass} href={stageLink} onClick={() => setOpen(false)}>{stageLabel}</a>
          <a className="sb-btn-secondary min-h-11 w-full" href={calendarHref} onClick={() => setOpen(false)}>Subscribe to calendar (.ics)</a>
        </div>
      </BottomSheet>
    </div>
  );
}

"use client";

import { useEffect } from "react";

/** Run with the list after it renders, even when the tab streamed in after the page shell. */
export function BookingRecordFocus({ prefix }: { prefix: "opportunity-" | "prospect-" | "campaign-" | "reply-" }) {
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!id.startsWith(prefix)) return;
    const record = document.getElementById(id);
    if (!record) return;
    record.tabIndex = -1;
    record.focus({ preventScroll: true });
    record.scrollIntoView({ block: "start" });
  }, [prefix]);
  return null;
}

"use client";

import { useState } from "react";
import { apiFetch } from "@/lib/api";
import { captureBandEvent } from "@/lib/observability/band-events";

export type FeedStatus = { active: boolean; createdAt: string | null; lastUsedAt: string | null };
const inactive: FeedStatus = { active: false, createdAt: null, lastUsedAt: null };
// Shown in the viewer's own time zone; the server render may differ, so <time> opts out of hydration warnings.
const formatTime = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function CalendarFeedCard({ artistId, initialStatus }: { artistId: string; initialStatus: FeedStatus | null }) {
  const [status, setStatus] = useState(initialStatus);
  const [url, setUrl] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  async function change(method: "POST" | "DELETE") {
    if (pending) return;
    if (status?.active && !window.confirm(method === "POST"
      ? "Replace your private link? The previous link will stop working."
      : "Turn off your private link? Calendar apps using it will lose access.")) return;
    setPending(true);
    setMessage("");
    setUrl("");
    try {
      if (method === "DELETE") {
        await apiFetch("/calendar-feed", { method, artistId });
        setStatus(inactive);
      } else {
        const result = await apiFetch<{ url: string }>("/calendar-feed", { method, artistId });
        setUrl(result.url);
        setStatus({ ...inactive, active: true });
        const current = await apiFetch<FeedStatus>("/calendar-feed", { artistId, cache: "no-store" });
        setStatus(current);
        if (!current.active) setUrl("");
      }
    } catch {
      setMessage("Could not verify your private link. Reload the calendar to check its status.");
    } finally {
      setPending(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      captureBandEvent("calendar_ics_copied", { surface: "calendar", action: "copy" });
      setMessage("Private link copied.");
    } catch {
      setMessage("Select the private calendar link and copy it manually.");
    }
  }

  return (
    <section id="subscribe-calendar" aria-labelledby="calendar-feed-heading" className="min-w-0 space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-4">
      <h2 id="calendar-feed-heading" className="font-semibold">Subscribe to Calendar (.ics)</h2>
      {status === null ? <p role="alert" className="text-sm">Could not load your private link status. Reload the calendar to try again.</p>
        : status.active ? (
          <>
            <p className="break-words text-sm text-[var(--text-secondary)]">
              {status.createdAt ? <>Created <time dateTime={status.createdAt} suppressHydrationWarning>{formatTime(status.createdAt)}</time>. </> : null}
              {status.lastUsedAt ? <>Last used <time dateTime={status.lastUsedAt} suppressHydrationWarning>{formatTime(status.lastUsedAt)}</time>.</> : "Last used: Never."}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="sb-btn-ghost min-h-11" disabled={pending} onClick={() => change("POST")}>Replace link</button>
              <button type="button" className="sb-btn-ghost min-h-11" disabled={pending} onClick={() => change("DELETE")}>Turn off</button>
            </div>
          </>
        ) : <>
          <p className="text-sm text-[var(--text-secondary)]">Subscribe once on iPhone or Google Calendar. Holds show as tentative and confirmed shows stay confirmed, including load-in, doors, set time, curfew, and the venue address when those are recorded. The link is private to you and this band, read-only, and you can turn it off anytime.</p>
          <button type="button" className="sb-btn-ghost min-h-11" disabled={pending} onClick={() => change("POST")}>Create private link</button>
        </>}
      {url ? (
        <div className="min-w-0 space-y-2 text-sm">
          <label htmlFor="private-calendar-link" className="block font-medium">Private calendar link</label>
          <div className="flex min-w-0 gap-2">
            <input id="private-calendar-link" type="text" readOnly value={url} className="sb-input min-w-0 flex-1" />
            <button type="button" className="sb-btn-ghost min-h-11 shrink-0" onClick={copy}>Copy</button>
          </div>
          <p>Anyone with this link can see your band&apos;s show times and places. Don&apos;t share it. Copy it now. StoryBoard stores only a hash, so this link cannot be shown again. Deal terms, promoter contacts, and internal notes are left out. Rehearsals and other non-show events list only a saved venue&apos;s name and city, never a typed address. You can turn it off anytime.</p>
          <p>iPhone: Settings &gt; Calendar &gt; Accounts &gt; Add Subscribed Calendar</p>
          <p>Google Calendar: Other calendars &gt; From URL</p>
        </div>
      ) : null}
      {message ? <p role="status" className="text-sm">{message}</p> : null}
    </section>
  );
}

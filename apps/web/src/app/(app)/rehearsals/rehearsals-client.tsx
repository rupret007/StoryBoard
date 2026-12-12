"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { dateTimeLocalToIso, formatRecordedShowTime, instantToDateTimeLocal } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { apiFetch } from "@/lib/api";
import { buildRehearsalCalendarIcs, canBuildRehearsalCalendarIcs, formatRehearsalCopyText, rehearsalCalendarFilename, rehearsalDirectionsUrl, rehearsalStillListed } from "@/lib/rehearsal-tools";
import { rehearsalEndsAt, rehearsalQueryRange, rsvpSummary, type Rehearsal, type RehearsalConflict, type RehearsalSuggestion } from "@/lib/rehearsals";
import { ConflictWarning } from "../operations/conflict-warning";
import { FindRehearsalTime } from "./rehearsal-suggestions";

const subscribe = () => () => {};
const fieldClass = "sb-input mt-1 min-w-0 max-w-full";
const wrap = "[overflow-wrap:anywhere]";
const standardDurations = [1, 1.5, 2, 3, 4];

export function RehearsalsClient({ artistId, canManage }: { artistId: string; canManage: boolean }) {
  const browserZone = useSyncExternalStore(subscribe, () => Intl.DateTimeFormat().resolvedOptions().timeZone, () => "");
  const [zoneInput, setZone] = useState<string | null>(null);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [duration, setDuration] = useState(2);
  const [rows, setRows] = useState<Rehearsal[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [preview, setPreview] = useState<{ key: string; conflicts?: RehearsalConflict[] }>();
  const [saved, setSaved] = useState<{ title: string; conflicts: RehearsalConflict[] }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copy, setCopy] = useState<{ id: string; mode: "copied" | "manual"; text: string } | null>(null);
  const artistRef = useRef(artistId);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  artistRef.current = artistId;
  const timezone = (zoneInput ?? browserZone).trim();
  const start = date && time && timezone ? dateTimeLocalToIso(`${date}T${time}`, timezone) : null;
  const startsAt = start?.ok ? start.value : "";
  const endsAt = startsAt ? rehearsalEndsAt(startsAt, duration) : "";
  const slotKey = JSON.stringify([startsAt, endsAt, timezone]);

  function clearCopyTimer() {
    if (copyTimer.current != null) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (copyTimer.current != null) {
        clearTimeout(copyTimer.current);
        copyTimer.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setCopy(null);
    if (copyTimer.current != null) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
  }, [artistId]);

  useEffect(() => {
    if (!browserZone) return;
    const controller = new AbortController();
    const { from, to } = rehearsalQueryRange(new Date(), browserZone, 91);
    void apiFetch<Rehearsal[]>(`/rehearsals?from=${from}&to=${to}`, { artistId, signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        const now = Date.now();
        setRows(result.filter((row) => rehearsalStillListed(row, now)));
        setLoadError(false);
      })
      .catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [artistId, browserZone, revision]);

  useEffect(() => {
    if (!startsAt || !canManage) return;
    const controller = new AbortController();
    void apiFetch<RehearsalConflict[]>("/rehearsals/preview", {
      method: "POST", artistId, signal: controller.signal, json: { startsAt, endsAt, timezone }
    }).then((conflicts) => {
      if (!controller.signal.aborted) setPreview({ key: slotKey, conflicts });
    }).catch(() => {
      if (!controller.signal.aborted) setPreview({ key: slotKey });
    });
    return () => controller.abort();
  }, [artistId, canManage, startsAt, endsAt, timezone, slotKey, revision]);

  async function schedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!startsAt) return;
    const form = event.currentTarget;
    const { locationName, notes } = Object.fromEntries(new FormData(form));
    setBusy(true);
    setError("");
    setSaved(undefined);
    try {
      const result = await apiFetch<{ event: { title: string }; conflicts: RehearsalConflict[] }>("/rehearsals", {
        method: "POST", artistId, json: { startsAt, endsAt, timezone, locationName, notes }
      });
      setSaved({ title: result.event.title, conflicts: result.conflicts });
      form.reset();
      setDate("");
      setTime("");
      setRevision((value) => value + 1);
    } catch (err) { setError(err instanceof Error ? err.message : "Rehearsal could not be saved."); }
    finally { setBusy(false); }
  }

  function downloadRehearsalCalendar(row: Rehearsal) {
    if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
    const body = buildRehearsalCalendarIcs(row, new Date());
    if (!body) return;
    const blob = new Blob([body], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = rehearsalCalendarFilename(row);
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

  async function copyDetails(row: Rehearsal) {
    clearCopyTimer();
    const text = formatRehearsalCopyText(row);
    const requestedArtist = artistRef.current;
    try {
      await navigator.clipboard.writeText(text);
      if (!mounted.current || artistRef.current !== requestedArtist) return;
      setCopy({ id: row.id, mode: "copied", text });
      copyTimer.current = setTimeout(() => {
        copyTimer.current = null;
        if (mounted.current) setCopy((current) => current?.id === row.id && current.mode === "copied" ? null : current);
      }, 2500);
    } catch {
      if (!mounted.current || artistRef.current !== requestedArtist) return;
      setCopy({ id: row.id, mode: "manual", text });
    }
  }

  async function respond(row: Rehearsal, response: "available" | "unavailable") {
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/events/${encodeURIComponent(row.id)}/my-availability`, {
        method: "POST", artistId, json: { bandMemberId: row.myMemberId, response }
      });
      setRevision((value) => value + 1);
    } catch (err) { setError(err instanceof Error ? err.message : "RSVP could not be saved."); }
    finally { setBusy(false); }
  }

  const currentPreview = preview?.key === slotKey ? preview : undefined;
  function pickSuggestion(slot: RehearsalSuggestion) {
    const local = instantToDateTimeLocal(slot.startsAt, slot.timezone);
    if (!local.ok) return;
    setDate(slot.date);
    setTime(local.value.slice(11));
    setDuration((Date.parse(slot.endsAt) - Date.parse(slot.startsAt)) / 3_600_000);
  }

  return <>
    {timezone ? <FindRehearsalTime key={`${timezone}:${revision}`} artistId={artistId} timezone={timezone}
      onPick={canManage ? pickSuggestion : null} saving={busy} /> : null}
    {canManage ? <SurfaceCard>
      <h2 className="font-semibold">Schedule a rehearsal</h2>
      <form onSubmit={schedule} className="mt-3">
        <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="min-w-0"><span className="sb-label">Date</span><input className={fieldClass} type="date" value={date} onChange={(event) => setDate(event.target.value)} required /></label>
          <label className="min-w-0"><span className="sb-label">Time</span><input className={fieldClass} type="time" value={time} onChange={(event) => setTime(event.target.value)} required /></label>
          <div className="min-w-0"><label className="sb-label" htmlFor="rehearsal-duration">Duration</label>
            <select id="rehearsal-duration" className="sb-select mt-1" value={duration} onChange={(event) => setDuration(Number(event.target.value))}>
              {standardDurations.map((hours) => <option key={hours} value={hours}>{hours} {hours === 1 ? "hour" : "hours"}</option>)}
              {!standardDurations.includes(duration) ? <option value={duration}>{Math.round(duration * 60)} minutes</option> : null}
            </select>
          </div>
          <label><span className="sb-label">Timezone</span><input className={fieldClass} value={zoneInput ?? browserZone} maxLength={80} onChange={(event) => setZone(event.target.value)} required /></label>
          <label className="sm:col-span-2"><span className="sb-label">Location (optional)</span><input className={fieldClass} name="locationName" maxLength={240} /></label>
          <label className="sm:col-span-2"><span className="sb-label">Notes (optional)</span><textarea className={fieldClass} name="notes" maxLength={3000} /></label>
          <button className="sb-btn-primary min-h-11 justify-self-start" disabled={!startsAt}>Save rehearsal</button>
        </fieldset>
        {start && !start.ok ? <p role="alert" className="mt-2 text-sm">{start.message}</p> : null}
        {currentPreview && !currentPreview.conflicts ? <p role="status" className="mt-2 text-sm">Could not check this time for conflicts.</p> : null}
        <ConflictWarning conflicts={currentPreview?.conflicts} />
      </form>
      {saved ? <><p role="status" className="mt-3 text-sm">{saved.title} scheduled.</p><ConflictWarning conflicts={saved.conflicts} /></> : null}
    </SurfaceCard> : null}
    {error ? <p role="alert" className={`text-sm text-red-300 ${wrap}`}>{error}</p> : null}
    <section aria-labelledby="upcoming-rehearsals" className="space-y-3">
      <h2 id="upcoming-rehearsals" className="font-semibold">Upcoming rehearsals</h2>
      {loadError ? <p role="alert" className="text-sm">Upcoming rehearsals could not be loaded. <button type="button" className="underline" onClick={() => setRevision((value) => value + 1)}>Try again</button></p> : null}
      {!loadError && rows === null ? <p role="status" className="text-sm">Loading rehearsals…</p> : null}
      {!loadError && rows?.length === 0 ? <p className="text-sm">{canManage ? "No rehearsals scheduled. Pick a time above — StoryBoard will flag anyone who's away." : "No rehearsals scheduled."}</p> : null}
      {rows?.map((row) => {
        const directions = rehearsalDirectionsUrl(row.locationName);
        const calendarReady = canBuildRehearsalCalendarIcs(row);
        return <article key={row.id} className={`min-w-0 ${wrap}`}><SurfaceCard>
        <h3 className="font-medium"><Link className="inline-flex min-h-11 items-center underline [overflow-wrap:anywhere]" href={`/operations/events/${encodeURIComponent(row.id)}`}>{row.title}</Link></h3>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">{formatRecordedShowTime(row.startsAt, row.timezone)}</p>
        {row.locationName ? <p className="text-sm">{row.locationName}</p> : null}
        <p className="mt-2 text-sm">{rsvpSummary(row.rsvp)}{row.availableMembers.length ? ` · ${row.availableMembers.join(", ")}` : ""}</p>
        <ConflictWarning conflicts={row.conflicts} compact />
        {canManage && row.myMemberId ? <div role="group" aria-label="My RSVP" className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={`${row.myResponse === "available" ? "sb-btn-primary" : "sb-btn-secondary"} min-h-11`} disabled={busy} aria-pressed={row.myResponse === "available"} onClick={() => void respond(row, "available")}>Yes</button>
          <button type="button" className={`${row.myResponse === "unavailable" ? "sb-btn-primary" : "sb-btn-secondary"} min-h-11`} disabled={busy} aria-pressed={row.myResponse === "unavailable"} onClick={() => void respond(row, "unavailable")}>No</button>
        </div> : null}
        <div role="group" aria-label="Rehearsal actions" className="mt-2 flex min-w-0 flex-wrap gap-2" data-testid={`rehearsal-actions-${row.id}`}>
          {calendarReady ? <button type="button" className="sb-btn-secondary min-h-11 max-w-full min-w-0 whitespace-normal" data-testid={`add-rehearsal-calendar-${row.id}`} onClick={() => downloadRehearsalCalendar(row)}>Add to Calendar</button> : null}
          <button type="button" className="sb-btn-secondary min-h-11 max-w-full min-w-0 whitespace-normal" data-testid={`copy-rehearsal-${row.id}`} onClick={() => void copyDetails(row)}>Copy details</button>
          {copy?.id === row.id && copy.mode === "copied" ? <span role="status" data-testid={`copy-rehearsal-status-${row.id}`} className="inline-flex min-h-11 items-center rounded-full border border-[var(--border)] bg-[var(--surface-subtle)] px-3 text-sm font-medium text-[var(--text-secondary)]">Copied</span> : null}
          {directions ? <a className="sb-btn-secondary min-h-11 max-w-full min-w-0 whitespace-normal" data-testid={`rehearsal-directions-${row.id}`} href={directions} target="_blank" rel="noopener noreferrer">Directions</a> : null}
        </div>
        {copy?.id === row.id && copy.mode === "manual" ? <div className="mt-2 min-w-0 max-w-full" data-testid={`copy-rehearsal-fallback-wrap-${row.id}`}>
          <p role="status" className="text-xs text-[var(--text-muted)]">Select and copy the rehearsal details. Nothing was sent.</p>
          <textarea aria-label="Rehearsal details" data-testid={`copy-rehearsal-fallback-${row.id}`} className="sb-input box-border mt-1.5 min-h-11 w-full min-w-0 max-w-full" readOnly value={copy.text} rows={6} />
          <button type="button" className="sb-btn-secondary mt-2 min-h-11 max-w-full whitespace-normal" data-testid={`copy-rehearsal-dismiss-${row.id}`} onClick={() => { clearCopyTimer(); setCopy((current) => current?.id === row.id ? null : current); }}>Dismiss</button>
        </div> : null}
      </SurfaceCard></article>;
      })}
    </section>
  </>;
}

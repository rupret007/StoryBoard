"use client";

import { SurfaceCard } from "@storyboard/ui";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { scopedApiFetch, type ApiFetchInit } from "@/lib/api";
import { parseFanLines } from "./parse-fan-lines";

type Fan = {
  id: string; email: string; name: string | null; city: string | null; source: string;
  event: { title: string } | null; createdAt: string; unsubscribedAt: string | null;
};
type FanPage = { fans: Fan[]; nextCursor: string | null };
export type FanCounts = { subscribed: number; unsubscribed: number };
type ImportResult = { created: number; skippedDuplicates: number; invalid: { row: number; reason: string }[] };

const sources = ["show", "website", "social", "import", "other"];

export function FansClient({ artistId, canManage, shows, initialEventId }: {
  artistId: string; canManage: boolean; shows: { id: string; title: string }[] | null; initialEventId: string;
}) {
  const fetchForBand = useMemo(() => scopedApiFetch(artistId), [artistId]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("subscribed");
  const [eventId, setEventId] = useState(initialEventId);
  const [cursor, setCursor] = useState("");
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<{ key: string; data: FanPage | null }>();
  const [counts, setCounts] = useState<{ key: string; data: FanCounts | null }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);

  const showQuery = new URLSearchParams(eventId ? { eventId } : {}).toString();
  const exportQuery = new URLSearchParams({ artistId, status, ...(eventId ? { eventId } : {}) });
  const listQuery = new URLSearchParams({ status, ...(q ? { q } : {}), ...(eventId ? { eventId } : {}), ...(cursor ? { cursor } : {}) }).toString();
  const listKey = `${revision}:${listQuery}`;
  const countsKey = `${revision}:${showQuery}`;

  useEffect(() => {
    const controller = new AbortController();
    fetchForBand<FanPage>(`/fans?${listQuery}`, { signal: controller.signal }).then(
      (data) => { if (!controller.signal.aborted) setPage({ key: listKey, data }); },
      () => { if (!controller.signal.aborted) setPage({ key: listKey, data: null }); }
    );
    return () => controller.abort();
  }, [fetchForBand, listQuery, listKey]);

  useEffect(() => {
    const controller = new AbortController();
    fetchForBand<FanCounts>(`/fans/summary?${showQuery}`, { signal: controller.signal }).then(
      (data) => { if (!controller.signal.aborted) setCounts({ key: countsKey, data }); },
      () => { if (!controller.signal.aborted) setCounts({ key: countsKey, data: null }); }
    );
    return () => controller.abort();
  }, [fetchForBand, showQuery, countsKey]);

  async function mutate<T>(path: string, init: ApiFetchInit, onSuccess?: (data: T) => void) {
    setBusy(true);
    setError("");
    try {
      const data = await fetchForBand<T>(path, init);
      onSuccess?.(data);
      setCursor("");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save fan changes.");
    } finally {
      setBusy(false);
    }
  }

  function addFan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void mutate("/fans", { method: "POST", json: {
      email: fields.get("email"), name: fields.get("name") || undefined, city: fields.get("city") || undefined,
      source: fields.get("source"), eventId: eventId || undefined, consent: fields.has("consent")
    } }, () => form.reset());
  }

  function importFans(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const { rows, lineNumbers } = parseFanLines(String(fields.get("rows")));
    setResult(null);
    if (rows.length < 1 || rows.length > 500) {
      setError("Paste between 1 and 500 rows.");
      return;
    }
    void mutate<ImportResult>("/fans/import", { method: "POST", json: {
      rows, source: eventId ? "show" : "import", eventId: eventId || undefined, consent: fields.has("consent")
    } }, (data) => {
      setResult({ ...data, invalid: data.invalid.map((item) => ({ ...item, row: lineNumbers[item.row - 1] ?? item.row })) });
      if (!data.invalid.length) form.reset();
    });
  }

  const current = page?.key === listKey ? page.data : undefined;
  const totals = counts?.key === countsKey ? counts.data : undefined;
  return <div className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center gap-3">
      <p role="status">{totals ? `${totals.subscribed} subscribed · ${totals.unsubscribed} unsubscribed` : totals === null ? "Fan counts unavailable." : "Loading fan counts…"}</p>
      <a className="sb-btn-secondary" href={`/fans/export.csv?${exportQuery}`}>Download CSV</a>
    </div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <label>Search fans<input className="sb-input" type="search" maxLength={254} onChange={(e) => { setQ(e.target.value.trim()); setCursor(""); }} /></label>
      <div><label htmlFor="fan-status">Status</label><select id="fan-status" className="sb-input" value={status} onChange={(e) => { setStatus(e.target.value); setCursor(""); }}>
        <option value="subscribed">Subscribed</option><option value="unsubscribed">Unsubscribed</option><option value="all">All</option>
      </select></div>
      <div className="min-w-0"><label htmlFor="fan-show">Show</label><select id="fan-show" className="sb-input" value={eventId} onChange={(e) => { setEventId(e.target.value); setCursor(""); }}>
        <option value="">All shows</option>
        {eventId && !shows?.some((show) => show.id === eventId) ? <option value={eventId}>Linked show</option> : null}
        {shows?.map((show) => <option key={show.id} value={show.id}>{show.title}</option>)}
      </select>{shows === null ? <p className="text-sm">Show choices could not be loaded.</p> : null}</div>
    </div>
    {error ? <p role="alert">{error}</p> : null}
    {canManage ? <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <SurfaceCard>
        <h2 className="font-semibold">Add fan</h2>
        {eventId ? <p className="text-sm">New fans will be linked to the selected show.</p> : null}
        <form onSubmit={addFan} className="mt-2 space-y-2">
          <label className="block">Email<input className="sb-input" name="email" type="email" required maxLength={254} /></label>
          <label className="block">Name<input className="sb-input" name="name" maxLength={120} /></label>
          <label className="block">City<input className="sb-input" name="city" maxLength={80} /></label>
          <div><label htmlFor="fan-source">Source</label><select key={eventId} id="fan-source" name="source" className="sb-input" defaultValue={eventId ? "show" : "other"}>
            {sources.map((source) => <option key={source} value={source}>{source.charAt(0).toUpperCase() + source.slice(1)}</option>)}
          </select></div>
          <label htmlFor="fan-add-consent" className="flex min-h-11 cursor-pointer items-center gap-2">
            <input id="fan-add-consent" type="checkbox" name="consent" className="shrink-0" required />
            This fan asked to hear from the band
          </label>
          <button className="sb-btn-primary" disabled={busy}>Add fan</button>
        </form>
      </SurfaceCard>
      <SurfaceCard>
        <h2 className="font-semibold">Paste list</h2>
        <form onSubmit={importFans} className="mt-2 space-y-2">
          <label className="block">One fan per line (email, name, city)<textarea name="rows" className="sb-input" rows={5} required /></label>
          <label htmlFor="fan-import-consent" className="flex min-h-11 cursor-pointer items-center gap-2">
            <input id="fan-import-consent" type="checkbox" name="consent" className="shrink-0" required />
            Everyone on this list asked to hear from the band
          </label>
          <button className="sb-btn-primary" disabled={busy}>Import fans</button>
        </form>
        {result ? <div role="status" className="mt-2 text-sm">
          <p>{result.created} added · {result.skippedDuplicates} duplicates skipped · {result.invalid.length} invalid</p>
          {result.invalid.length ? <ul>{result.invalid.map(({ row, reason }) => <li key={row}>Line {row} · {reason}</li>)}</ul> : null}
        </div> : null}
      </SurfaceCard>
    </div> : null}
    {current === undefined ? <p role="status">Loading fans…</p> : current === null ? <p role="alert">
      Fans could not be loaded. <button className="sb-btn-secondary" onClick={() => { setCursor(""); setRevision((value) => value + 1); }}>Retry</button>
    </p> : current.fans.length ? <div className="min-w-0 max-w-full overflow-x-auto" role="region" aria-label="Fan list" tabIndex={0}>
      <table className="w-full text-left text-sm [&_td]:p-2 [&_th]:p-2">
        <thead><tr>{["Email", "Name", "City", "Source / show", "Added", "Status", ...(canManage ? ["Actions"] : [])].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{current.fans.map((fan) => <tr className="border-t border-[var(--border)]" key={fan.id}>
          <td className="break-all">{fan.email}</td><td>{fan.name}</td><td>{fan.city}</td>
          <td>{fan.source}{fan.event ? ` · ${fan.event.title}` : ""}</td>
          <td>{new Date(fan.createdAt).toLocaleDateString()}</td><td>{fan.unsubscribedAt ? "Unsubscribed" : "Subscribed"}</td>
          {canManage ? <td className="space-y-1">
            <button className="sb-btn-secondary" disabled={busy} onClick={() => void mutate(`/fans/${fan.id}`, { method: "PATCH", json: { unsubscribed: !fan.unsubscribedAt } })}>
              {fan.unsubscribedAt ? "Resubscribe" : "Unsubscribe"}
            </button>
            <button className="sb-btn-secondary" disabled={busy} onClick={() => {
              if (window.confirm("Permanently delete this fan?")) void mutate(`/fans/${fan.id}`, { method: "DELETE" });
            }}>Delete</button>
          </td> : null}
        </tr>)}</tbody>
      </table>
    </div> : <p>{!q && !eventId && totals?.subscribed === 0 && totals.unsubscribed === 0
      ? "No fans yet. Add the emails you collect at shows." : "No fans match these filters."}</p>}
    {cursor ? <button className="sb-btn-secondary" onClick={() => setCursor("")}>First page</button> : null}
    {current?.nextCursor ? <button className="sb-btn-secondary" onClick={() => setCursor(current.nextCursor!)}>Next page</button> : null}
  </div>;
}

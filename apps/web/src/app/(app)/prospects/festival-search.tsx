"use client";

import type { FestivalSearchResult } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";

export function FestivalSearch({artistId,canManage}:{artistId:string;canManage:boolean}) {
  const query = useSearchParams().get("festivalRadius");
  const initial = Number(query);
  return <SearchForm key={artistId + ":" + query} artistId={artistId} canManage={canManage}
    initial={Number.isInteger(initial) && initial >= 1 && initial <= 500 ? initial : 200} />;
}

function SearchForm({artistId,canManage,initial}:{artistId:string;canManage:boolean;initial:number}) {
  const [result,setResult] = useState<FestivalSearchResult | null>(null);
  const [venues,setVenues] = useState<FestivalSearchResult["venues"]>([]);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  return <SurfaceCard id="festivals" className="min-w-0 scroll-mt-1 space-y-3 [overflow-wrap:anywhere]">
    <h2 className="font-semibold">Festival research</h2>
    <p className="text-sm text-[var(--text-muted)]">Straight-line miles from a mapped venue. No applications or messages.</p>
    <form onChange={()=>{setResult(null);setError("");}} onSubmit={async event=>{
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      setBusy(true);
      setError("");
      setResult(null);
      try {
        const response = await scopedApiFetch(artistId)<FestivalSearchResult>("/festival-discovery",{
          method:"POST",json:{radius:Number(data.get("radius")),consent:canManage && data.has("consent"),
            confirmedVenueId:data.get("venue") || undefined}
        });
        setResult(response);
        setVenues(response.venues);
      } catch (cause) {
        setError(cause instanceof ApiHttpError && [401,403].includes(cause.status)
          ? "Festival research access denied. Check your band membership."
          : "Festival research unavailable. Check your starting point and try again.");
      } finally { setBusy(false); }
    }}>
      <fieldset disabled={busy} className="min-w-0 space-y-2">
        <label className="block text-sm">Festival radius in miles
          <input className="sb-input min-h-11" type="number" name="radius" min="1" max="500" required defaultValue={initial} />
        </label>
        {venues.length > 0 && <label className="block text-sm">Confirm starting point
          <select name="venue" className="sb-input min-h-11 max-w-full">
            <option value="">Band home market</option>
            {venues.map(v=><option value={v.id} key={v.id}>{v.label}</option>)}
          </select>
        </label>}
        {canManage && <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" name="consent" className="size-5 shrink-0" />
          Share start coordinates and radius with Ticketmaster (Pro)
        </label>}
        <button className="sb-btn-primary min-h-11" type="submit">{busy ? "Searching…" : "Find festivals"}</button>
      </fieldset>
    </form>
    {error && <p role="alert">{error}</p>}
    <p role="status" className="text-sm">{busy ? "Checking festivals…" : result &&
      `${result.partial ? "Partial results. " : ""}${result.notice} ${result.nearby.length} within ${result.radius} miles of ${result.origin}. ${result.unknown.length} with unknown distance.`}</p>
    {result && <>
      {!result.nearby.length && <p>No verified distances in range. Refine the radius or starting point.</p>}
      <Rows rows={result.nearby} />
      {result.unknown.length > 0 && <><h3 className="font-semibold">Distance unknown</h3><Rows rows={result.unknown} /></>}
    </>}
  </SurfaceCard>;
}

function Rows({rows}:{rows:FestivalSearchResult["nearby"]}) {
  return rows.map((row,index)=><article key={index} className="space-y-1 border-t border-[var(--border)] pt-3 text-sm">
    <h4 className="font-semibold">{row.name} · {row.city} {row.region} {row.miles !== null && `· ${row.miles.toFixed(1)} mi`}</h4>
    <p>{row.fit}</p><p>{row.status}</p>
    {row.sources.map((source,i)=><div key={i} className="text-[var(--text-muted)]">
      {source.source} · <span className="inline-block">{source.checked ? `Checked ${source.checked}` : "Check date unknown"}</span>
      {source.year && ` · Season ${source.year}`}{source.formYear && ` · Form ${source.formYear}`}
      {source.deadline && <span className="inline-block"> · Deadline {source.deadline}</span>}
      {source.url && <a className="flex min-h-11 scroll-mb-24 items-center text-[var(--accent)] underline" target="_blank" rel="noopener noreferrer" href={source.url}>Evidence · {new URL(source.url).hostname}</a>}
    </div>)}
  </article>);
}

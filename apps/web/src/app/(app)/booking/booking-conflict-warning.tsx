"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { bookingConflictSummary, type BookingDateConflicts } from "@/lib/booking-conflicts";
import { conflictWarningStyle } from "../operations/conflict-warning";

export function useBookingConflictLookup(artistId: string | null, path: string | null, delay = 0) {
  const [result, setResult] = useState<{ artistId: string; path: string; data: BookingDateConflicts }>();
  useEffect(() => {
    if (!artistId || !path) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
      void apiFetch<BookingDateConflicts>(path, { artistId, signal, cache: "no-store" })
        .then((data) => {
          if (!signal.aborted) setResult({ artistId, path, data });
        }).catch(() => {});
    }, delay);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [artistId, path, delay]);
  return result?.artistId === artistId && result.path === path ? result.data : undefined;
}

export function BookingConflictWarning({ data }: { data: BookingDateConflicts }) {
  const summary = data && bookingConflictSummary(data);
  if (!summary) return null;
  return <div role="status" className={`mt-2 min-w-0 px-2 pt-2 text-xs [overflow-wrap:anywhere] ${conflictWarningStyle}`}>
    <p className="font-medium">{summary.heading}</p>
    <ul className="flex flex-wrap items-center gap-x-1">
      {data.conflicts.map(({ kind, label, href }, index) => (
        <li key={`${kind}:${href}:${index}`} className="flex min-w-0 max-w-full items-center gap-1">
          {index > 0 ? <span aria-hidden="true">·</span> : null}
          <a href={href} className="flex min-h-11 min-w-11 items-center px-1 underline">{label}</a>
        </li>
      ))}
    </ul>
  </div>;
}

export function BookingDatePreview({ artistId, date, opportunityId }: {
  artistId: string | null;
  date: string;
  opportunityId?: string;
}) {
  const params = new URLSearchParams({ date });
  if (opportunityId) params.set("excludeOpportunityId", opportunityId);
  const data = useBookingConflictLookup(artistId, date ? `/booking/opportunities/conflicts-preview?${params}` : null, 300);
  return data?.date === date ? <BookingConflictWarning data={data} /> : null;
}

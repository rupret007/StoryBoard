"use client";

import { useEffect, useState, useCallback } from "react";
import { apiFetch } from "@/lib/api";
import { CohortForm } from "./cohort-form";

type WaitlistSignup = {
  id: string;
  email: string;
  bandName: string | null;
  bandType: string | null;
  biggestPain: string | null;
  booksShows: string | null;
  paysForTools: string | null;
  interviewOptIn: boolean;
  source: string | null;
  status: string;
  createdAt: string;
};

type WaitlistData = {
  totals: {
    total: number;
    byBandType: Record<string, number>;
    byBiggestPain: Record<string, number>;
    bySource: Record<string, number>;
    interviewOptIns: number;
  };
  signups: WaitlistSignup[];
};

export default function AdminWaitlistPage() {
  const [data, setData] = useState<WaitlistData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await apiFetch<WaitlistData>("/admin/waitlist");
      setData(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load waitlist");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (error) {
    return (
      <div className="px-4 py-8">
        <h1 className="text-3xl font-semibold tracking-tight">Waitlist</h1>
        <p className="mt-4 text-sm text-[var(--danger)]">{error}</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="px-4 py-8">
        <h1 className="text-3xl font-semibold tracking-tight">Waitlist</h1>
        <p className="mt-4 text-sm text-[var(--text-muted)]">Loading...</p>
      </div>
    );
  }

  return (
    <div className="px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Waitlist</h1>
        <a
          href={`${process.env.NEXT_PUBLIC_API_URL || "/api"}/admin/waitlist.csv`}
          className="sb-btn-secondary text-sm"
        >
          Download CSV
        </a>
      </div>

      <CohortForm signups={data.signups} />

      <div className="mt-8 grid gap-4 sm:grid-cols-3">
        <StatCard label="Total signups" value={data.totals.total} />
        <BreakdownCard title="By band type" data={data.totals.byBandType} />
        <BreakdownCard title="By biggest pain" data={data.totals.byBiggestPain} />
      </div>

      {Object.keys(data.totals.bySource).length > 0 && (
        <div className="mt-4">
          <BreakdownCard title="By source" data={data.totals.bySource} />
        </div>
      )}

      <div className="mt-8 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-xs text-[var(--text-muted)]">
              <th className="pb-2 pr-4">Email</th>
              <th className="pb-2 pr-4">Band</th>
              <th className="pb-2 pr-4">Type</th>
              <th className="pb-2 pr-4">Pain</th>
              <th className="pb-2 pr-4">Books</th>
              <th className="pb-2 pr-4">Pays</th>
              <th className="pb-2 pr-4">Interview</th>
              <th className="pb-2 pr-4">Source</th>
              <th className="pb-2">Date</th>
            </tr>
          </thead>
          <tbody>
            {data.signups.map((s) => (
              <tr key={s.id} className="border-b border-[var(--border)]">
                <td className="py-2 pr-4 text-[var(--text-primary)]">{s.email}</td>
                <td className="py-2 pr-4">{s.bandName ?? ""}</td>
                <td className="py-2 pr-4">{s.bandType ?? ""}</td>
                <td className="py-2 pr-4">{s.biggestPain ?? ""}</td>
                <td className="py-2 pr-4">{s.booksShows ?? ""}</td>
                <td className="py-2 pr-4">{s.paysForTools ?? ""}</td>
                <td className="py-2 pr-4">{s.interviewOptIn ? "Yes" : ""}</td>
                <td className="py-2 pr-4">{s.source ?? ""}</td>
                <td className="py-2">{new Date(s.createdAt).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-5">
      <p className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">{label}</p>
      <p className="mt-1 text-3xl font-semibold tabular-nums tracking-tight">{value}</p>
    </div>
  );
}

function BreakdownCard({ title, data }: { title: string; data: Record<string, number> }) {
  const entries = Object.entries(data).sort(([, a], [, b]) => b - a);
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-5">
      <p className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">{title}</p>
      <dl className="mt-2 space-y-1">
        {entries.map(([key, count]) => (
          <div key={key} className="flex justify-between gap-2 wrap-anywhere text-sm">
            <dt className="text-[var(--text-secondary)]">{key || "(none)"}</dt>
            <dd className="tabular-nums text-[var(--text-primary)]">{count}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

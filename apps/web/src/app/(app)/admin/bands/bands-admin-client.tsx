"use client";

import { useState } from "react";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { apiFetch } from "@/lib/api";

export type AdminBandRow = {
  id: string;
  slug: string;
  name: string;
  plan: string;
  usage: { aiCalls: number; inputTokens: number; outputTokens: number };
  failedJobsCount: number | null;
  connectionHealth: { status: string; connections: number; unhealthy: number };
  aiDisabled: boolean;
  jobsPaused: boolean;
  integrationsPaused: boolean;
  killSwitchReason: string | null;
  killSwitchUpdatedAt: string | null;
};

type SwitchKey = "aiDisabled" | "jobsPaused" | "integrationsPaused";

const SWITCHES: Array<{ key: SwitchKey; label: string }> = [
  { key: "aiDisabled", label: "AI" },
  { key: "jobsPaused", label: "Jobs" },
  { key: "integrationsPaused", label: "Integrations" }
];

export function BandsAdminClient({ initial }: { initial: AdminBandRow[] }) {
  const [bands, setBands] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  async function toggle(band: AdminBandRow, key: SwitchKey) {
    setPendingId(band.id);
    setError(null);
    try {
      const updated = await apiFetch<Pick<AdminBandRow, SwitchKey | "killSwitchReason" | "killSwitchUpdatedAt" | "plan">>(
        `/admin/bands/${encodeURIComponent(band.id)}/kill-switches`,
        { method: "PATCH", json: { [key]: !band[key] } }
      );
      setBands((rows) => rows.map((row) => row.id === band.id ? { ...row, ...updated } : row));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the kill switch.");
    } finally {
      setPendingId(null);
    }
  }

  return (
    <div className="space-y-4">
      {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
      {bands.length === 0 ? (
        <SurfaceCard>
          <p className="text-sm text-[var(--text-muted)]">No bands are recorded.</p>
        </SurfaceCard>
      ) : bands.map((band) => (
        <SurfaceCard key={band.id}>
          <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-[var(--text-primary)] [overflow-wrap:anywhere]">{band.name}</h2>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                {band.slug} · {band.plan}
              </p>
            </div>
            <Badge variant={band.connectionHealth.status === "healthy" ? "success" : band.connectionHealth.status === "none" ? "neutral" : "warning"}>
              {band.connectionHealth.status}
            </Badge>
          </div>
          <ul className="mt-4 grid gap-2 text-sm text-[var(--text-secondary)] sm:grid-cols-3">
            <li>AI calls this month: <span className="tabular-nums text-[var(--text-primary)]">{band.usage.aiCalls}</span></li>
            <li>Failed jobs: <span className="tabular-nums text-[var(--text-primary)]">{band.failedJobsCount ?? "Unavailable"}</span></li>
            <li>Connections: <span className="tabular-nums text-[var(--text-primary)]">{band.connectionHealth.connections}</span></li>
          </ul>
          <div className="mt-4 flex flex-wrap gap-2">
            {SWITCHES.map(({ key, label }) => {
              const on = band[key];
              return (
                <button
                  key={key}
                  type="button"
                  className={on ? "sb-btn-primary" : "sb-btn-secondary"}
                  disabled={pendingId === band.id}
                  onClick={() => void toggle(band, key)}
                >
                  {label} {on ? "paused" : "open"}
                </button>
              );
            })}
          </div>
          {band.killSwitchReason ? (
            <p className="mt-3 text-xs text-[var(--text-muted)]">Reason recorded for operators.</p>
          ) : null}
        </SurfaceCard>
      ))}
    </div>
  );
}

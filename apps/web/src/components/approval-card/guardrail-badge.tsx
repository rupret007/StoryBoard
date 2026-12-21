"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { GuardrailReport } from "@storyboard/shared";
import { scopedApiFetch } from "@/lib/api";

export const GuardrailBand = createContext<string | null>(null);
type Saved = Pick<GuardrailReport, "verdict" | "findings"> & { id: string; artistId: string; approvalId: string };

export function GuardrailBadge({ id }: { id: string }) {
  const artistId = useContext(GuardrailBand);
  const [report, setReport] = useState<Saved | null>();
  useEffect(() => {
    let current = true;
    scopedApiFetch(artistId)<Saved>(`/approvals/${encodeURIComponent(id)}/guardrails`, { cache: "no-store" })
      .then(row => {
        if (current) setReport(row.id && row.artistId === artistId && row.approvalId === id ? row : null);
      })
      .catch(() => { if (current) setReport(null); });
    return () => { current = false; };
  }, [artistId, id]);
  if (report === null) return <p role="status">We couldn’t check this email. Reload to try again.</p>;
  if (!report || report.artistId !== artistId || report.approvalId !== id) return <p role="status">Checking this email…</p>;
  const blocked = report.verdict === "block";
  const count = report.findings.filter(f => f.severity === "block").length;
  const tone = blocked ? "text-[var(--danger)]" : report.verdict === "warn" ? "text-[var(--warning)]" : "text-[var(--success)]";
  return (
    <section aria-label="Email checks" className="space-y-2 wrap-anywhere rounded-[var(--radius-lg)] border border-[var(--border)] p-4 text-sm">
      <p className={`font-semibold ${tone}`}>{blocked ? `Blocked · ${count} ${count === 1 ? "thing" : "things"} to fix`
        : report.verdict === "warn" ? "Warnings · Check before approving" : "Guardrails pass"}</p>
      {report.findings.length > 0 && <ol className="list-decimal space-y-2 pl-5">
        {report.findings.map((item, i) => <li key={`${item.code}-${i}`}>
          <strong>{item.severity === "warn" ? "Warning · " : ""}{item.title}</strong>
          <p className="text-[var(--text-secondary)]">{item.detail}</p>
        </li>)}
      </ol>}
      {blocked && <p>Nothing was sent.</p>}
    </section>
  );
}

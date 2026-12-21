"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { ApprovalCard, GuardrailReport } from "@storyboard/shared";
import { scopedApiFetch } from "@/lib/api";

export const GuardrailBand = createContext<string | null>(null);
export const GuardrailResult = createContext<((id: string, revision: number, blocked: boolean) => void) | undefined>(undefined);
type Saved = Pick<GuardrailReport, "verdict" | "findings"> & { revision: number; id: string; artistId: string; approvalId: string };

type Binding = Pick<ApprovalCard, "revision" | "contentHash" | "status">;
export function GuardrailBadge({ id, binding }: { id: string; binding?: Binding | undefined }) {
  const artistId = useContext(GuardrailBand);
  const publish = useContext(GuardrailResult);
  const [report, setReport] = useState<Saved | null>();
  const { revision, contentHash, status } = binding ?? {};
  useEffect(() => {
    let current = true;
    const api = scopedApiFetch(artistId);
    const path = "/approvals/" + encodeURIComponent(id);
    async function read(): Promise<Saved> {
      if (!contentHash) return api<Saved>(path + "/guardrails", { cache: "no-store" });
      const card = await api<ApprovalCard>(path + "/card", { cache: "no-store" });
      if (card.revision !== revision || card.contentHash !== contentHash || card.status !== status) throw new Error();
      return { ...card.report, approvalId: card.approvalId, artistId: card.artistId, revision: card.revision, id: card.approvalId };
    }
    read().then(row => {
      if (!current) return;
      if (!row.id || row.artistId !== artistId || row.approvalId !== id || !["pass", "block", "warn"].includes(row.verdict))
        throw new Error();
      setReport(row);
      publish?.(id, row.revision, row.verdict === "block");
    }).catch(() => {
      if (current) {
        setReport(null);
        if (revision) publish?.(id, revision, true);
      }
    });
    return () => { current = false; };
  }, [artistId, id, publish, revision, contentHash, status]);
  if (report === null) return <p role="status">Could not verify this revision. Reload before approving.</p>;
  if (!report || report.artistId !== artistId || report.approvalId !== id) return <p role="status">Checking this email…</p>;
  return <GuardrailFindings report={report} />;
}

export function GuardrailFindings({ report }: { report?: Pick<GuardrailReport, "verdict" | "findings"> }) {
  if (!report || !["block", "pass", "warn"].includes(report.verdict)) return <p role="status">Checks unavailable. Refresh before approving.</p>;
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
      {blocked && <p>Fix the blocked checks before approving. Nothing was sent.</p>}
    </section>
  );
}

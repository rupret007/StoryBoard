"use client";

import { operatorActionErrorMessage } from "@storyboard/shared";
import Link from "next/link";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

type DraftResult = { approvalId: string; created: boolean; href: string; actionType: string; message: string };

/**
 * Owner-only: prepare the weekly report as a pending email draft in Approvals.
 * Nothing is sent from this button.
 */
export function WeeklyReportEmail({ artistId }: { artistId: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [href, setHref] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function prepare() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await scopedApiFetch(artistId)<DraftResult>("/manager/today/digest/email-draft", {
        method: "POST",
        json: { scope: "band" }
      });
      if (result.actionType !== "outbound_email_batch") {
        setError("The draft was not created as an email draft. Open Approvals and check before trying again.");
        return;
      }
      setMessage(result.message);
      setHref(result.href);
    } catch (cause) {
      setError(operatorActionErrorMessage(cause, "Could not check whether the report draft was prepared. Open Approvals before trying again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2" data-testid="weekly-report-email">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <button type="button" className="sb-btn-primary min-h-11" disabled={busy} onClick={() => void prepare()}>
          {busy ? "Preparing draft…" : "Email me this report (draft)"}
        </button>
      </div>
      <p className="text-sm text-[var(--text-secondary)]">Creates a pending approval addressed to you. Review it in Approvals; nothing is sent.</p>
      {message ? (
        <p className="text-sm text-[var(--text-primary)]">
          {message} {href ? <Link href={href} className="underline">Open Approvals</Link> : null}
        </p>
      ) : null}
      {error ? <p role="alert" className="text-sm text-amber-100">{error}</p> : null}
    </div>
  );
}

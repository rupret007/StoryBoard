"use client";

import { SurfaceCard } from "@storyboard/ui";
import { useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";

type IssuedCohort = {
  name: string;
  codes: { code: string; waitlistSignupId: string | null }[];
  expiresAt: string;
  maxUses: number;
};

export function CohortForm({ signups }: { signups: { id: string; email: string }[] }) {
  const [issued, setIssued] = useState<IssuedCohort | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [bound, setBound] = useState(signups.length > 0);

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const waitlistSignupIds = data.getAll("signup");
    if (bound && (waitlistSignupIds.length < 1 || waitlistSignupIds.length > 100)) {
      setError("Choose between 1 and 100 waitlist addresses.");
      return;
    }
    setError("");
    setBusy(true);
    try {
      setIssued(await apiFetch<IssuedCohort>("/admin/waitlist/cohorts", {
        method: "POST",
        json: {
          name: data.get("name"), expiresInDays: Number(data.get("days")),
          ...(bound ? { waitlistSignupIds } : { count: Number(data.get("count")), maxUses: Number(data.get("uses")) })
        }
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not issue codes.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard className="mt-8 min-w-0">
      {issued ? (
        <div className="space-y-3 text-sm">
          <h2 className="wrap-anywhere text-lg font-semibold">{issued.name}</h2>
          <p role="status">Copy these codes now. You can’t retrieve them later. Nothing was sent.</p>
          <p className="text-[var(--text-secondary)]">
            {issued.maxUses} {issued.maxUses === 1 ? "use" : "uses"} per code. Expires {new Date(issued.expiresAt).toLocaleString()}.
          </p>
          <ul className="space-y-3">
            {issued.codes.map(({ code, waitlistSignupId }, index) => (
              <li key={index} className="wrap-anywhere">
                {waitlistSignupId && <p>{signups.find((row) => row.id === waitlistSignupId)?.email}</p>}
                <code className="block select-all rounded-lg bg-[var(--surface-0)] p-3">{code}</code>
              </li>
            ))}
          </ul>
          <button className="sb-btn-secondary" onClick={() => setIssued(null)}>Hide codes and finish</button>
        </div>
      ) : (
        <form onSubmit={issue} className="space-y-4 text-sm">
          <h2 className="text-lg font-semibold">Create cohort and issue codes</h2>
          <p className="text-[var(--text-secondary)]">
            In allowlist mode, a code lets someone start a new band. Share codes privately. Nothing is emailed.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <label>Cohort name<input className="sb-input mt-1" name="name" required maxLength={100} /></label>
            <label>Expires in days<input className="sb-input mt-1" name="days" type="number" required min={1} max={90} defaultValue={14} /></label>
          </div>
          <label className="block">Who can use the codes?
            <select className="sb-select mt-1" value={bound ? "bound" : "general"} onChange={(e) => setBound(e.target.value === "bound")}>
              <option value="bound" disabled={!signups.length}>Selected waitlist addresses</option>
              <option value="general">Anyone with a code</option>
            </select>
          </label>
          {bound ? (
            <fieldset>
              <legend>Choose up to 100 addresses for one single-use code each.</legend>
              <div className="mt-2 max-h-56 overflow-y-auto rounded-lg bg-[var(--surface-0)] px-3">
                {signups.map(({ id, email }) => (
                  <label key={id} className="flex min-h-11 items-center gap-3 wrap-anywhere">
                    <input type="checkbox" name="signup" value={id} className="size-5 shrink-0" />
                    {email}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <label>Number of codes<input className="sb-input mt-1" name="count" type="number" required min={1} max={100} defaultValue={1} /></label>
              <label>Uses per code<input className="sb-input mt-1" name="uses" type="number" required min={1} max={100} defaultValue={1} /></label>
            </div>
          )}
          {error && <p role="alert" className="text-[var(--danger)]">{error}</p>}
          <button type="submit" className="sb-btn-primary" disabled={busy}>{busy ? "Issuing…" : "Create cohort and issue codes"}</button>
        </form>
      )}
    </SurfaceCard>
  );
}

"use client";

import { useEffect, useState } from "react";
import { operatorActionErrorMessage, type VenueTarget, type VenueTargetList } from "@storyboard/shared";
import { scopedApiFetch } from "@/lib/api";

export type VenueTargetsResponse = VenueTargetList & {
  today: string;
  truncated: boolean;
  rules: { configured: boolean; approved: boolean; maxDriveMinutes: number | null; regions: string[] };
};

const venueHref = (venueId: string) => `/venues?venue=${encodeURIComponent(venueId)}`;

/** How the six-factor fit score was worked out: each known factor's points and reason. */
function fitDetail(target: VenueTarget) {
  const fit = target.fit;
  if (!fit) return null;
  const used = fit.factors.filter((factor) => factor.known);
  const missing = fit.factors.filter((factor) => !factor.known);
  return (
    <p className="text-xs text-slate-400">
      {fit.summary}
      {used.length ? `: ${used.map((factor) => `${factor.reason} (${factor.points}/${factor.max})`).join("; ")}` : ""}
      {missing.length ? `. Not known: ${missing.map((factor) => factor.reason.toLowerCase()).join("; ")}` : ""}.
    </p>
  );
}

function targetRow(target: VenueTarget, rank: number) {
  return (
    <li key={target.venueId} className="space-y-1 rounded-lg border border-white/10 p-3">
      <p className="text-sm font-medium">
        {rank}. <a className="inline-block min-h-11 max-w-full py-2 underline [overflow-wrap:anywhere]" href={venueHref(target.venueId)}>{target.name}</a> · {target.city}
      </p>
      <p className="text-xs text-slate-300">{target.reasons.join(" · ")}</p>
      {fitDetail(target)}
      {target.ruleWarnings.map((warning) => <p key={warning} className="text-xs text-amber-200">Rule check: {warning}</p>)}
    </li>
  );
}

/**
 * "Pitch these 10" and the call / web-form lane. A ranked, explained list;
 * the only action makes a task for a person. Nothing here contacts anyone.
 */
export function VenueTargetsCard({ artistId, canManage }: { artistId: string | null; canManage: boolean }) {
  const [data, setData] = useState<VenueTargetsResponse | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [tasked, setTasked] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!artistId) return;
    let live = true;
    scopedApiFetch(artistId)<VenueTargetsResponse>("/venue-targets")
      .then((loaded) => { if (live) { setData(loaded); setLoadError(""); } })
      .catch((cause: unknown) => {
        if (live) setLoadError(operatorActionErrorMessage(cause, "Could not load suggested venues. Reload the page to try again."));
      });
    return () => { live = false; };
  }, [artistId]);

  async function makeTask(venueId: string) {
    if (!artistId || busy) return;
    setBusy(venueId);
    setError("");
    try {
      const result = await scopedApiFetch(artistId)<{ created: boolean; title: string }>(
        `/venue-targets/${encodeURIComponent(venueId)}/contact-task`, { method: "POST" });
      setTasked((current) => ({ ...current, [venueId]: result.created ? "Task added. Nothing was sent." : "Already on your tasks. Nothing was sent." }));
    } catch (cause) {
      setError(operatorActionErrorMessage(cause,
        "Could not check whether the task was added. Open Tasks and check for it before trying again.", [
          ["Venue not found", "Reload the page and choose a venue from the updated list."],
          [/ is marked do not contact\. Nothing was created\.$/, "This venue is marked do not contact. Nothing was created. Choose another venue."],
          [/ has a booking email\. Pitch it from the list instead\.$/, "This venue now has a booking email. Reload the page to find it in the email list."]
        ]));
    } finally {
      setBusy("");
    }
  }

  if (!artistId) return null;
  if (loadError) return <section className="sb-card p-4"><p role="alert" className="text-sm text-rose-200">{loadError}</p></section>;
  if (!data) return <section className="sb-card p-4"><p className="text-sm text-slate-300">Loading who to pitch next…</p></section>;

  return (
    <section className="sb-card space-y-4 p-4" aria-label="Pitch these 10">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">Pitch these 10</h2>
        <p className="text-sm text-slate-300">
          Ranked by fit, how warm the room is, and when you last talked. Do-not-contact venues and anyone contacted in the last 30 days are left out. Nothing is sent from this list.
        </p>
        {!data.rules.configured
          ? <p className="text-xs text-slate-400">Ask a band owner to add rules in Band to check drive time and regions.</p>
          : !data.rules.approved ? <p className="text-xs text-amber-200">These suggestions use draft rules. Ask a band owner to review them in Band.</p> : null}
      </div>
      {data.pitch.length
        ? <ol className="space-y-2">{data.pitch.map((target, index) => targetRow(target, index + 1))}</ol>
        : <p className="text-sm text-slate-300">No venues with a booking email to pitch right now.</p>}

      <div className="space-y-2">
        <h3 className="text-base font-semibold">No email: call or web form</h3>
        <p className="text-xs text-slate-400">These venues have no booking email. A person calls or fills the form; StoryBoard only adds a task.</p>
        {data.callLane.length ? (
          <ul className="space-y-2">
            {data.callLane.map((target) => (
              <li key={target.venueId} className="space-y-1 rounded-lg border border-white/10 p-3">
                <p className="text-sm font-medium">
                  <a className="inline-block min-h-11 max-w-full py-2 underline [overflow-wrap:anywhere]" href={venueHref(target.venueId)}>{target.name}</a> · {target.contactPath === "web_form" ? "Web form" : "Call"}
                </p>
                <p className="text-xs text-slate-300">{target.reasons.join(" · ")}</p>
                {fitDetail(target)}
                {target.ruleWarnings.map((warning) => <p key={warning} className="text-xs text-amber-200">Rule check: {warning}</p>)}
                {tasked[target.venueId]
                  ? <p className="text-xs text-emerald-200">{tasked[target.venueId]}</p>
                  : canManage
                    ? <button type="button" className="sb-btn-secondary min-h-11" disabled={Boolean(busy)} onClick={() => void makeTask(target.venueId)}>
                        {busy === target.venueId ? "Adding…" : "Add a task"}
                      </button>
                    : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-slate-300">Every venue on the list has a booking email.</p>}
      </div>
      {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}

      {data.excluded.length ? (
        <details className="text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center">Left out ({data.excluded.length})</summary>
          <ul className="mt-2 space-y-1">
            {data.excluded.map((row) => <li key={row.venueId} className="text-xs text-slate-300">{row.name}: {row.reason}</li>)}
          </ul>
        </details>
      ) : null}
      {data.truncated ? <p className="text-xs text-slate-400">Only the first 1,000 venues were ranked.</p> : null}
    </section>
  );
}

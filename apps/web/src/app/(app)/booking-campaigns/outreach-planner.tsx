"use client";

import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Copy } from "lucide-react";
import { describeTaskDueDate, outreachProfileLink, outreachStages, type OutreachWorkspace } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { scopedApiFetch } from "@/lib/api";

type Draft = { subject: string; body: string };
type Lead = OutreachWorkspace["plan"]["wave1"][number];

const kinds = { venue: "Venue", promoter: "Promoter", band: "Band" };
const eventKinds = { festival: "Festival", corporate_event: "Corporate event", private_event: "Private event" };
const summaryClass = "min-h-11 cursor-pointer content-center py-2 font-semibold";

const existingDrafts = new Set(["drafted", "starter_drafted", "nudge_drafted"]);

function isNewPitch(row: Lead) {
  return row.stage === "queued" && !existingDrafts.has(row.status ?? "") && row.status !== "approval_requested";
}

function statusLabel(row: Lead) {
  if (row.stage === "queued") {
    if (existingDrafts.has(row.status ?? "")) return "Draft created";
    if (row.status === "approval_requested") return "Waiting for approval";
  }
  return outreachStages[row.stage];
}

/** Keep the user's place in the wave. Opening a profile never calls the draft endpoint. */
function leadProfile(row: Lead, genres: string[] = []) {
  const saved = row.sample ? null : outreachProfileLink(row.savedLink);
  const source = !saved && !row.sample && row.kind === "band" ? row.possibleSource : null;
  const href = saved ?? outreachProfileLink(source?.url);
  const { genreFit, roomFit, contactQuality, swapPotential } = row.breakdown;
  const isRoom = row.kind === "venue" && !row.venueStaff && !row.eventKind;
  const label = row.eventKind ? eventKinds[row.eventKind] : row.venueStaff ? "Venue staff" : kinds[row.kind];
  const sharedGenre = row.genres?.find(g => genres.some(tag => tag.trim().toLowerCase() === g.trim().toLowerCase()));
  // Show one useful distinction without mixing candidate research into saved facts.
  const clue = row.sample ? null :
    row.providerThreadId ? "Gmail conversation" :
    sharedGenre ? "Shared genre · " + sharedGenre :
    isRoom && row.capacity != null ? "Capacity " + row.capacity :
    row.networkHistory?.[0] ?? row.genres?.[0] ?? (source && href ? "Possible match" :
      saved ? "Link saved" : row.hasEmail ? "Email on file" : row.hasContact ? "Contact on file" : "No contact on file");
  const factors: [number, string][] = [
    [genreFit, genreFit === 30 ? "Matching genre tag" : genreFit === 10 ? "Genre unknown" : "No matching genre tag"],
    [roomFit, roomFit === 15 ? (isRoom ? "Capacity or target unknown" : "Room size not set (default)") : roomFit === 30 ? "Room size fits" : "Outside target size"],
    [contactQuality, row.hasEmail ? "Email on file" : row.hasContact ? "Contact on file" : "No contact on file"],
    [swapPotential, row.showSwap ? "Show trade request on file" : swapPotential === 20 ? "Your show swap preference" : swapPotential ? "Band lead, no trade confirmed" : "No show swap signal"]
  ];
  return (
    <details className="min-w-0 [overflow-wrap:anywhere]" data-testid="outreach-profile">
      <summary
        className="min-h-11 cursor-pointer content-center py-2 font-semibold text-[var(--accent)]"
      >
        <span className="sr-only">Profile for </span>
        <strong className="font-semibold">{row.name}</strong>
        {row.sample && <span className="ml-2 text-xs text-[var(--warning)]">Sample data</span>}
        <span className="mt-1 block text-sm font-normal text-[var(--text-secondary)]">
          {[label, row.city || "Location unknown", clue].filter(Boolean).join(" \u00b7 ")}
        </span>
      </summary>
      <div className="mb-2 space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-3 text-sm">
        {source && href && (
          <div>
            <p className="font-semibold">Possible match · {source.style}</p>
            <p className="text-xs text-[var(--text-secondary)]">Same name and city. Check the artist before pitching. Page checked {source.checked}.</p>
          </div>
        )}
        {href ? (
          <a
            className="inline-flex min-h-11 max-w-full items-center text-[var(--accent)] underline"
            href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
          >
            <span>{saved ? "Saved link" : "Artist page"} · {new URL(href).hostname} <span aria-hidden>↗</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </span>
          </a>
        ) : (
          <p>
            No verified public link available.{" "}
            {!row.sample && (row.kind === "band" ? "Check the artist and city before pitching." :
              isRoom ? "Check the room's booking instructions." : "Check who handles booking.")}
          </p>
        )}
        {Boolean(row.genres?.length) && <p>Saved genres · {row.genres?.join(", ")}</p>}
        {isRoom && <p>Capacity · {row.capacity ?? "Unknown"}</p>}
        {Boolean(row.networkHistory?.length) && (
          <div className="space-y-1 border-t border-[var(--border)] pt-2">
            <p className="font-semibold">From your network</p>
            {row.networkHistory?.map((line, index) => <p key={index}>{line}</p>)}
          </div>
        )}
        <div className="space-y-1 border-t border-[var(--border)] pt-2 text-xs text-[var(--text-secondary)]">
          <details data-testid="profile-ranking" className="text-sm">
            <summary className="min-h-11 cursor-pointer content-center font-semibold text-[var(--text-primary)]">Why this rank · {row.score}/100</summary>
            <dl className="space-y-2 pb-3">
              {factors.map(([points, label]) => (
                <div key={label} className="flex justify-between gap-3">
                  <dt>{label}</dt>
                  <dd className="shrink-0 tabular-nums text-[var(--text-primary)]">{points} pts</dd>
                </div>
              ))}
            </dl>
            <p className="border-t border-[var(--border)] pt-2">Missing details earn partial credit. The score does not predict interest or availability.</p>
          </details>
        </div>
      </div>
    </details>
  );
}

export function OutreachPlanner({
  workspace,
  artistId,
  canManage,
  listedProspects = [],
  children
}: {
  workspace: OutreachWorkspace | null;
  artistId: string;
  canManage: boolean;
  listedProspects?: string[];
  children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [recipient, setRecipient] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  if (!workspace) return (
    <div className="space-y-5">
      <p role="alert" className="text-sm text-[var(--warning)]">
        Pitch suggestions could not be loaded. Refresh the page to check your conversations and drafts.
      </p>
      {children}
    </div>
  );

  const { profile, plan } = workspace;
  // Waves rank by fit. A reply or a due date needs attention regardless of rank.
  const leads = [...plan.wave1, ...plan.wave2];
  const listed = new Set(listedProspects);
  const conversations = leads.filter((row) =>
    row.stage === "replied_warm" || (row.stage === "follow_up_due" && (row.replyIntent || !listed.has(row.id)))
  );
  const hasBandReplies = conversations.some((row) => row.kind === "band");
  const hasBookingReplies = conversations.some((row) => row.kind !== "band");
  const ready = plan.wave1.filter(isNewPitch);
  const later = plan.wave2.filter(isNewPitch);
  const waiting = leads.filter((row) => row.stage === "sent" || (row.stage === "queued" && !isNewPitch(row)));
  const history = [...plan.excluded, ...leads.filter((row) => row.stage === "passed" || row.stage === "booked")];
  const next = new Intl.DateTimeFormat("en-US", {
    timeZone: plan.timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short"
  }).format(new Date(plan.wave2At));

  async function preview(row: Lead) {
    if (busy || !canManage || !isNewPitch(row)) return;
    setBusy(true);
    setRecipient(row.name);
    setDraft(null);
    setMessage("Preparing your draft...");
    dialog.current?.showModal();
    try {
      setDraft(
        await scopedApiFetch(artistId)<Draft>("/booking-outreach/pitch-draft", {
          method: "POST",
          json: { targetId: row.id }
        })
      );
      setMessage("");
    } catch {
      setMessage("Could not prepare this draft. Refresh the page to check the latest conversation.");
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string, part: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(part + " copied. Nothing was sent.");
    } catch {
      setMessage("Select the text and copy it manually.");
    }
  }

  function list(rows: Lead[], primary = false) {
    return (
      <ul className="divide-y divide-[var(--border-strong)]">
        {rows.map((row, index) => {
          const pitch = isNewPitch(row);
          const due = describeTaskDueDate(row.followUpDueAt);
          const closed = ["excluded", "passed", "booked"].includes(row.stage);
          return (
            <li key={row.id} className="flex min-w-0 flex-col gap-3 py-4 last:pb-1 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1">
                {leadProfile(row, profile.genres ?? [])}
                {!pitch && <Badge variant={row.stage === "follow_up_due" ? "warning" : "neutral"}>{statusLabel(row)}</Badge>}
                {row.replySummary && <p>{row.replySummary}</p>}
                {row.reason && <p className="text-[var(--text-secondary)]">{row.reason}</p>}
                {!closed && due && (
                  <p className="text-[var(--text-secondary)]">
                    Follow-up {due.label}{due.timing === "past" ? " (overdue)" : due.timing === "today" ? " (today)" : ""}
                  </p>
                )}
              </div>
              {pitch && canManage && (
                <button
                  type="button"
                  className={primary && index === 0 ? "sb-btn-primary shrink-0" : "sb-btn-secondary shrink-0"}
                  aria-label={`Review pitch draft for ${row.name}`}
                  disabled={busy}
                  onClick={() => void preview(row)}
                >
                  Review pitch draft
                </button>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <section className="min-w-0 space-y-5 text-sm [overflow-wrap:anywhere]" aria-labelledby="pitch-plan">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="pitch-plan" className="text-2xl font-semibold tracking-tight">Do now</h2>
        <Link className="sb-btn-secondary" href="/band#booking-profile">Booking profile</Link>
      </div>
      {conversations.length > 0 && (
        <SurfaceCard>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-semibold">Replies and follow-ups ({conversations.length})</h3>
            <div className="flex flex-wrap gap-2">
              {hasBookingReplies && <Link className="sb-btn-primary" href="/booking-inbox">Open booking inbox</Link>}
              {hasBandReplies && <Link className={hasBookingReplies ? "sb-btn-secondary" : "sb-btn-primary"} href="/network">Open Network</Link>}
            </div>
          </div>
          {list(conversations.slice(0, 3))}
          {conversations.length > 3 && (
            <details className="mt-3 border-t border-[var(--border)]">
              <summary className={summaryClass}>More conversations ({conversations.length - 3})</summary>
              {list(conversations.slice(3))}
            </details>
          )}
        </SurfaceCard>
      )}
      {children}
      <SurfaceCard>
        <h3 className="text-lg font-semibold">Wave 1 · Ready to review ({ready.length})</h3>
        {ready.length > 0 ? (
          <>
            <p className="mt-1 text-[var(--text-secondary)]">
              Tap a name for details. {canManage ? "Review a draft when you’re ready." : "A band member or owner can review drafts."}
            </p>
            {list(ready.slice(0, 3), true)}
            {ready.length > 3 && (
              <details className="mt-3 border-t border-[var(--border)]">
                <summary className={summaryClass}>More in Wave 1 ({ready.length - 3})</summary>
                {list(ready.slice(3))}
              </details>
            )}
          </>
        ) : (
          <div className="mt-2 space-y-3">
            <p className="text-[var(--text-secondary)]">
              {later.length ? "No new pitches to review now. See Wave 2 for later suggestions." :
                canManage ? "Add a lead in Find shows to get pitch suggestions for your band." :
                  "No new matches yet. A band member or owner can add leads in Find shows."}
            </p>
            {canManage && !later.length && <Link className="sb-btn-primary" href="/prospects">Find shows</Link>}
          </div>
        )}
      </SurfaceCard>
      {(later.length > 0 || waiting.length > 0 || history.length > 0) && (
        <SurfaceCard className="divide-y divide-[var(--border-strong)]">
          {later.length > 0 && (
            <details>
              <summary className={summaryClass}>
                Wave 2 · Review later ({later.length})
                <span className="mt-1 block font-normal text-[var(--text-secondary)]">Suggested review · {next}</span>
              </summary>
              <p className="text-[var(--text-secondary)]">This is a suggested time to review drafts. No emails are scheduled.</p>
              {list(later)}
            </details>
          )}
          {waiting.length > 0 && (
            <details>
              <summary className={summaryClass}>Pitches in progress ({waiting.length})</summary>
              {list(waiting)}
            </details>
          )}
          {history.length > 0 && (
            <details>
              <summary className={summaryClass}>Skipped and history ({history.length})</summary>
              {list(history)}
            </details>
          )}
        </SurfaceCard>
      )}
      <dialog
        ref={dialog}
        aria-labelledby="pitch-heading"
        aria-describedby="pitch-safety"
        className="m-auto [overflow-wrap:anywhere] max-h-[90dvh] w-[min(92vw,36rem)] overflow-y-auto rounded-xl bg-[var(--surface-1)] p-5 text-[var(--text-primary)] backdrop:bg-black/65"
      >
        <div className="flex items-start justify-between gap-3">
          <h3 id="pitch-heading" className="min-w-0 text-lg font-semibold">Pitch draft for {recipient}</h3>
          <button type="button" className="sb-btn-ghost shrink-0" onClick={() => dialog.current?.close()}>Close</button>
        </div>
        <p id="pitch-safety" className="mt-2 text-[var(--text-secondary)]">Copy this draft to your email to edit it. Nothing is sent automatically.</p>
        {profile.outreachWritingRules?.customNotes && (
          <p className="mt-3 rounded-lg bg-[var(--surface-0)] p-3">Private review notes · {profile.outreachWritingRules.customNotes}</p>
        )}
        {draft && (
          <div className="mt-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-strong)] pb-3">
              <p className="min-w-0 font-semibold">{draft.subject}</p>
              <button type="button" className="sb-btn-secondary" onClick={() => void copy(draft.subject, "Subject")}>Copy subject</button>
            </div>
            <p className="whitespace-pre-wrap leading-relaxed">{draft.body}</p>
            <button type="button" className="sb-btn-primary w-full sm:w-auto" onClick={() => void copy(draft.body, "Draft message")}>
              <Copy size={16} aria-hidden /> Copy draft message
            </button>
          </div>
        )}
        <p role="status" className="mt-3 text-[var(--text-secondary)] empty:mt-0">{message}</p>
      </dialog>
    </section>
  );
}

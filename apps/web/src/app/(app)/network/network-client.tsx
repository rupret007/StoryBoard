"use client";

import {
  NETWORK_ASK_LABELS,
  NETWORK_ASKS_BY_KIND,
  NETWORK_KIND_LABELS,
  WARMTH_BAND_LABELS,
  conversationStarterDraft,
  defaultNetworkAsk,
  describeTaskDueDate,
  networkDraftClaimProblems,
  networkNextStepLabel,
  networkNudgeDraft,
  type NetworkAskValue,
  type NetworkKind,
  type NextStep
} from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { BottomSheet } from "@/components/mobile/BottomSheet";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";

type StepJson =
  | { state: "starter"; reason: "first" | "they_replied" | "reopened" }
  | { state: "nudge"; dueSince: string }
  | { state: "wait"; reason: NextStep extends { state: "wait" } ? NextStep["reason"] : never; until?: string }
  | { state: "stop"; reason: NextStep extends { state: "stop" } ? NextStep["reason"] : never };

type DraftFacts = {
  identityKey: string;
  signerName: string | null;
  artistName: string;
  theirName: string;
  firstName: string | null;
  kind: NetworkKind;
  sceneRole?: string | null;
  city: string | null;
  playedVenue: { name: string; lastSeenOn: string } | null;
  introducerName: string | null;
  openWeOwe: { what: string } | null;
  linkedShow: { dayLabel: string; venueName: string; city: string } | null;
  starterSubject: string | null;
};

export type NetworkList = {
  view: "leads" | "all" | "suggested";
  weeklyDraftsUsed: number;
  weeklyDraftCap: number;
  suggestedCount: number;
  nextCursor: string | null;
  rows: NetworkRow[];
};

type NetworkRow = {
  id: string;
  kind: NetworkKind;
  name: string;
  status: "suggested" | "active" | "archived";
  sceneRole: string | null;
  email: string | null;
  homeCity: string | null;
  notes: string | null;
  doNotContact: boolean;
  warmth: number;
  warmthBand: keyof typeof WARMTH_BAND_LABELS;
  priority: number;
  reasons: string[];
  nextStep: StepJson;
  otherOwnedBandOverlap?: boolean;
  openLedger: { weOwe: number; theyOwe: number };
  sharedVenues: { venueId: string; name: string; relation: string }[];
  evidence: string[];
  markSentTouchId?: string | null;
  introducedBy: { id: string; name: string; note: string | null } | null;
  introduced: { id: string; name: string; kind: string }[];
  draftFacts: DraftFacts;
  touches?: { id: string; kind: string; summary: string; occurredAt: string; approvalStatus: string | null; sentAt?: string | null }[];
  ledger?: { id: string; direction: "we_owe" | "they_owe"; what: string; openedOn: string; settledOn: string | null }[];
};

const warmthVariant = { hot: "success", warm: "accent", cool: "neutral", new: "neutral" } as const;

function revive(step: StepJson): NextStep {
  if (step.state === "nudge") return { state: "nudge", dueSince: new Date(step.dueSince) };
  if (step.state === "wait" && step.until) return { state: "wait", reason: step.reason, until: new Date(step.until) };
  return step as NextStep;
}

function stepWords(step: StepJson) {
  const live = revive(step);
  if (live.state === "wait" && live.until) {
    const due = describeTaskDueDate(live.until);
    if (due && live.reason === "too_soon") return `Too soon to follow up. Try ${due.label}`;
    if (due && live.reason === "weekly_cap") return `Weekly draft limit reached. Try again ${due.label}`;
  }
  return networkNextStepLabel(live);
}

function renderDraft(row: NetworkRow, ask: NetworkAskValue) {
  if (row.nextStep.state === "nudge") {
    return networkNudgeDraft({
      signerName: row.draftFacts.signerName,
      artistName: row.draftFacts.artistName,
      theirName: row.name,
      firstName: row.draftFacts.firstName,
      kind: row.kind,
      starterSubject: row.draftFacts.starterSubject ?? `Hello from ${row.draftFacts.artistName}`
    });
  }
  return conversationStarterDraft({ ...row.draftFacts, kind: row.kind, ask });
}

type SendReview = { currentEmail: string | null; recipient: string; subject: string; reviewKey: string };

export function NetworkClient({ artistId, canManage, initial }: { artistId: string; canManage: boolean; initial: NetworkList }) {
  const fetchForBand = useMemo(() => scopedApiFetch(artistId), [artistId]);
  const [list, setList] = useState(initial);
  const [view, setView] = useState(initial.view);
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [accepting, setAccepting] = useState<NetworkRow | null>(null);
  const [asks, setAsks] = useState<Record<string, NetworkAskValue>>({});
  // Keep edits in memory only. NetworkPage keys this component by artist.
  type Preview = ReturnType<typeof renderDraft> & { identityKey: string; recipient: string | null };
  const [drafts, setDrafts] = useState<Record<string, Preview>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);

  function updateDraft(id: string, draft: Preview) {
    setResetting(false);
    setDrafts((current) => ({ ...current, [id]: draft }));
  }

  const [openId, setOpenId] = useState<string | null>(null);
  const [review, setReview] = useState<(SendReview & { row: NetworkRow; touchId: string }) | null>(null);
  const [reviewError, setReviewError] = useState("");
  const reviewTrigger = useRef<HTMLButtonElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!review || busy) return;
    const frame = requestAnimationFrame(() => cancelButton.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [review, busy]);

  function cancelReview() {
    if (busy) return;
    setReview(null);
    const trigger = reviewTrigger.current;
    requestAnimationFrame(() => {
      if (trigger?.isConnected && !cancelButton.current) trigger.focus({ preventScroll: true });
    });
  }
  const [details, setDetails] = useState<Record<string, NetworkRow>>({});

  useEffect(() => {
    const id = window.location.hash.replace(/^#/, "");
    if (!id) return;
    document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, [list.view]);

  async function reload(next = view, query = appliedSearch, after?: string) {
    const params = new URLSearchParams({ view: next, limit: "50" });
    const term = next === "all" ? query.trim() : "";
    if (term) params.set("search", term);
    if (after) params.set("after", after);
    const data = await fetchForBand<NetworkList>(`/networking/connections?${params}`, { cache: "no-store" });
    setResetting(false);
    setSearch(term);
    setAppliedSearch(term);
    setList(after ? { ...data, rows: [...list.rows, ...data.rows] } : data);
    setView(data.view);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That did not save. Nothing was sent.");
    } finally {
      setBusy(false);
    }
  }

  function reviewSend(row: NetworkRow, touchId: string, trigger?: HTMLButtonElement) {
    if (trigger) reviewTrigger.current = trigger;
    return run(async () => {
      try {
        const draft = await fetchForBand<SendReview>(`/networking/touches/${encodeURIComponent(touchId)}/sent-review`, { cache: "no-store" });
        setReviewError("");
        setReview({ ...draft, row, touchId });
      } catch (caught) {
        if (caught instanceof ApiHttpError && caught.status === 409) {
          // Another tab may already have recorded the send. Refresh only this
          // connection so the current search, paging and open details survive.
          setReview(null);
          const current = await fetchForBand<NetworkRow>(`/networking/connections/${encodeURIComponent(row.id)}`, { cache: "no-store" });
          updateConnection(current);
          if (current.touches?.some((touch) => touch.id === touchId && touch.sentAt)) {
            setNotice("This send was already recorded. The original time is unchanged.");
            return;
          }
          throw caught;
        }
        if (!review) throw caught;
        setReviewError(caught instanceof Error ? caught.message : "Could not refresh. Check the touch history.");
      }
    });
  }

  function updateConnection(updated: NetworkRow) {
    setDetails((current) => ({ ...current, [updated.id]: updated }));
    setList((current) => ({
      ...current, rows: current.rows.map((row) => row.id === updated.id ? updated : row)
    }));
  }

  function confirmSend() {
    if (!review || reviewError || busy) return;
    void run(async () => {
      setReviewError("");
      try {
        const updated = await fetchForBand<NetworkRow>(`/networking/touches/${encodeURIComponent(review.touchId)}/mark-sent`, {
          method: "POST", json: { reviewKey: review.reviewKey }
        });
        updateConnection(updated);
        setReview(null);
        setNotice("Marked sent. Nothing else was sent.");
      } catch (caught) {
        setReviewError(caught instanceof ApiHttpError && caught.status === 409
          ? "The draft or contact changed. Review the latest details before confirming."
          : "Could not verify the result. Review again to check whether the send was recorded.");
      }
    });
  }

  async function loadDetails(id: string) {
    const row = await fetchForBand<NetworkRow>(`/networking/connections/${encodeURIComponent(id)}`, { cache: "no-store" });
    setDetails((current) => ({ ...current, [id]: row }));
    setOpenId(id);
  }

  return (
    <div className="min-w-0 space-y-4">
      <BottomSheet open={!!review} onOpenChange={(open) => { if (!open) cancelReview(); }}
        title="Confirm manual send" description="Check your Sent folder before confirming. This records the send and starts the follow-up clock. Nothing will be sent now.">
        {review ? (
          <div className="space-y-4 text-sm [overflow-wrap:anywhere]">
            <dl className="space-y-3 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-4">
              <div><dt className="text-[var(--text-secondary)]">Band</dt><dd>{review.row.draftFacts.artistName}</dd></div>
              <div><dt className="text-[var(--text-secondary)]">Approved recipient</dt><dd className="font-semibold">{review.recipient}</dd></div>
              <div><dt className="text-[var(--text-secondary)]">Subject</dt><dd>{review.subject}</dd></div>
            </dl>
            {review.currentEmail !== review.recipient ? (
              <p className="text-[var(--warning)]">The contact now lists {review.currentEmail ?? "no email address"}. Only confirm if you sent this note to the approved recipient above.</p>
            ) : null}
            {reviewError ? <p role="alert" className="text-[var(--danger)]">{reviewError}</p> : null}
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              <button type="button" ref={cancelButton} className="sb-btn-secondary" disabled={busy} onClick={cancelReview}>Cancel</button>
              {reviewError ? (
                <button type="button" key="refresh" className="sb-btn-secondary" disabled={busy}
                  onClick={() => void reviewSend(review.row, review.touchId)}>Review again</button>
              ) : (
                <button type="button" key="confirm" className="sb-btn-primary" disabled={busy} onClick={confirmSend}>I verified it was sent</button>
              )}
            </div>
          </div>
        ) : null}
      </BottomSheet>
      {canManage ? (
        <button type="button" className="sb-btn-primary" onClick={() => { setAdding((open) => !open); setAccepting(null); }}>
          {adding ? "Close" : "Add connection"}
        </button>
      ) : null}
      {canManage && (adding || accepting) ? (
        <ConnectionForm
          busy={busy}
          seed={accepting}
          onCancel={() => { setAdding(false); setAccepting(null); }}
          onSubmit={(body) => run(async () => {
            if (accepting) {
              const { kind, ...rest } = body;
              void kind;
              await fetchForBand(`/networking/connections/${encodeURIComponent(accepting.id)}`, { method: "PATCH", json: { ...rest, status: "active" } });
            } else {
              await fetchForBand("/networking/connections", { method: "POST", json: body });
            }
            setAdding(false);
            setAccepting(null);
            await reload(accepting ? "leads" : view);
          })}
        />
      ) : null}
      <div>
        <div className="grid grid-cols-3 gap-1 sm:flex sm:gap-2" role="tablist" aria-label="Network">
          {([
            ["leads", "Start conversations"],
            ["all", "Everyone"],
            ["suggested", `Suggested (${list.suggestedCount})`]
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              disabled={busy}
              className={`${view === id ? "sb-btn-secondary" : "sb-btn-ghost"} min-w-0 min-h-11 whitespace-normal! px-1! text-xs! sm:px-4! sm:text-sm!`}
              onClick={() => run(() => reload(id))}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="text-sm text-[var(--text-muted)]">{list.weeklyDraftsUsed} of {list.weeklyDraftCap} drafts this week</p>
      {view === "all" ? (
        <form role="search" className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          if (!busy) run(() => reload("all", search));
        }}>
          <label htmlFor="network-search" className="sb-label">Search connections</label>
          <div className="flex min-w-0 gap-2">
            <input id="network-search" type="search" className="sb-input min-w-0 flex-1" maxLength={120}
              placeholder="Name or city" value={search} disabled={busy} onChange={(event) => setSearch(event.target.value)} />
            <button className="sb-btn-secondary" type="submit" disabled={busy}>Search</button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--text-secondary)]">
            <p role="status" className="min-w-0 [overflow-wrap:anywhere]">
              {list.rows.length} shown{appliedSearch ? ` for "${appliedSearch}"` : ""} · Newest added first
            </p>
            {appliedSearch || search ? (
              <button className="sb-btn-ghost" type="button" disabled={busy} onClick={() => run(() => reload("all", ""))}>Clear search</button>
            ) : null}
          </div>
        </form>
      ) : null}
      {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
      {notice ? <p role="status" className="text-sm text-[var(--text-secondary)]">{notice} <Link href="/approvals" className="underline">Open Approvals</Link></p> : null}
      {list.rows.length === 0 ? (
        <p className="text-sm text-[var(--text-secondary)]">
          {appliedSearch ? "No matching connections." : view === "all" ? "No connections yet." :
            view === "suggested" ? "No suggestions yet." : "No one to start with yet."}
        </p>
      ) : null}
      <ul className="space-y-3">
        {list.rows.map((row) => {
          const ask = asks[row.id] ?? defaultNetworkAsk(row.kind);
          const saved = drafts[row.id];
          const canDraft = canManage && row.status === "active" && (row.nextStep.state === "starter" || row.nextStep.state === "nudge");
          const preview = canDraft && editing === row.id ? saved : undefined;
          const template = saved ? renderDraft(row, ask) : undefined;
          const signature = row.draftFacts.signerName ?? row.draftFacts.artistName;
          const identityChanged = saved && saved.identityKey !== row.draftFacts.identityKey;
          const edited = saved && template && (identityChanged || saved.subject !== template.subject || saved.body !== template.body || saved.recipient !== row.email);
          const problems = preview ? networkDraftClaimProblems(preview, row.draftFacts) : [];
          if (preview && identityChanged) {
            problems.push("The band or signer changed. Copy any edits you want to keep, then reset the draft to review the new signature.");
          } else if (preview && preview.body.trim().split("\n").at(-1)?.trim() !== signature) {
            problems.push(`Sign the last line as ${signature}.`);
          }
          const recipientChanged = preview && row.email !== preview.recipient;
          if (recipientChanged) {
            problems.push(`Recipient changed from ${preview.recipient} to ${row.email ?? "no address"}. Review the greeting and note before continuing.`);
          }
          const words = stepWords(row.nextStep);
          const detail = details[row.id];
          const warmth = warmthVariant[row.warmthBand] ?? "neutral";
          return (
            <li key={row.id} id={row.id} className="min-w-0 scroll-mt-24">
              <SurfaceCard padding="sm">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <h2 className="min-w-0 break-words text-lg font-semibold">{row.name}</h2>
                  <Badge>{NETWORK_KIND_LABELS[row.kind]}</Badge>
                  <Badge variant={warmth}>{WARMTH_BAND_LABELS[row.warmthBand]}</Badge>
                  {row.openLedger.theyOwe > 0 ? <Badge variant="violet">They owe you</Badge> : null}
                  {row.openLedger.weOwe > 0 ? <Badge variant="warning">You owe them</Badge> : null}
                </div>
                {row.otherOwnedBandOverlap ? (
                  <p className="mt-2 text-sm text-[var(--warning)]" role="status">Another band you own has open or recent outreach to this address. Review before drafting.</p>
                ) : null}
                {row.reasons.length ? (
                  <ul className="mt-2 space-y-1 text-sm text-[var(--text-secondary)]">
                    {row.reasons.slice(0, 3).map((reason) => <li key={reason} className="break-words">{reason}</li>)}
                  </ul>
                ) : null}
                {row.evidence.length ? (
                  <ul className="mt-2 space-y-1 text-sm text-[var(--text-secondary)]">
                    {row.evidence.map((line) => <li key={line}>{line}</li>)}
                  </ul>
                ) : null}
                {canManage && row.status === "suggested" ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className="sb-btn-secondary" onClick={() => { setAccepting(row); setAdding(false); }}>Add to network</button>
                    <button type="button" className="sb-btn-ghost" disabled={busy} onClick={() => run(async () => {
                      await fetchForBand(`/networking/connections/${encodeURIComponent(row.id)}`, { method: "PATCH", json: { status: "archived" } });
                      await reload("suggested");
                    })}>Dismiss</button>
                  </div>
                ) : null}
                {canManage && row.status === "active" ? (
                  <div className="mt-3 flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                    {row.nextStep.state === "starter" || row.nextStep.state === "nudge" ? (
                      <>
                        <label className="sr-only" htmlFor={`ask-${row.id}`}>Ask</label>
                        <select
                          id={`ask-${row.id}`}
                          className="sb-select sm:max-w-xs"
                          value={ask}
                          disabled={busy || edited}
                          onChange={(event) => {
                            const next = event.target.value as NetworkAskValue;
                            setAsks((current) => ({ ...current, [row.id]: next }));
                            if (saved) updateDraft(row.id, { ...renderDraft(row, next), identityKey: row.draftFacts.identityKey, recipient: row.email });
                          }}
                        >
                          {NETWORK_ASKS_BY_KIND[row.kind].map((option) => <option key={option} value={option}>{NETWORK_ASK_LABELS[option]}</option>)}
                        </select>
                        <button type="button" className="sb-btn-secondary" disabled={busy} aria-expanded={!!preview} onClick={() => {
                          if (!saved) updateDraft(row.id, { ...renderDraft(row, ask), identityKey: row.draftFacts.identityKey, recipient: row.email });
                          setResetting(false);
                          setEditing(preview ? null : row.id);
                        }}>
                          {preview ? "Hide draft" : saved ? "Resume draft" : row.nextStep.state === "nudge" ? "Draft nudge" : "Draft hello"}
                        </button>
                      </>
                    ) : <p className="text-sm text-[var(--text-secondary)]">{words}</p>}
                    {row.markSentTouchId ? (
                      <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} aria-haspopup="dialog"
                        onClick={(event) => reviewSend(row, row.markSentTouchId!, event.currentTarget)}>Mark sent</button>
                    ) : null}
                    <button type="button" className="sb-btn-ghost" onClick={() => setOpenId(openId === `reply-${row.id}` ? null : `reply-${row.id}`)}>Log reply</button>
                    <button type="button" className="sb-btn-ghost" onClick={() => loadDetails(row.id).catch((caught) => setError(caught instanceof Error ? caught.message : "Details could not be opened."))}>Details</button>
                  </div>
                ) : null}
                {!canManage && words ? <p className="mt-2 text-sm text-[var(--text-secondary)]">{words}</p> : null}
                {preview ? (
                  <form className="mt-3 space-y-3" onSubmit={(event) => {
                    event.preventDefault();
                    if (busy || problems.length || resetting || !preview.subject.trim() || !preview.body.trim()) return;
                    run(async () => {
                      const path = `/networking/connections/${encodeURIComponent(row.id)}`;
                      try {
                        await fetchForBand(`${path}/prepare`, {
                          method: "POST", json: { ask, subject: preview.subject, body: preview.body, expectedRecipient: preview.recipient, expectedIdentityKey: preview.identityKey }
                        });
                      } catch (caught) {
                        if (caught instanceof ApiHttpError && caught.status === 409) {
                          // Read only. Never resubmit a note after a conflict.
                          const current = await fetchForBand<NetworkRow>(path, { cache: "no-store" }).catch(() => null);
                          if (current && (current.email !== preview.recipient || current.draftFacts.identityKey !== preview.identityKey) && current.status === "active" &&
                              (current.nextStep.state === "starter" || current.nextStep.state === "nudge")) {
                            setList((previous) => ({
                              ...previous, rows: previous.rows.map((item) => item.id === row.id ? current : item)
                            }));
                            return;
                          }
                        }
                        throw caught;
                      }
                      setDrafts((current) => {
                        const remaining = { ...current };
                        delete remaining[row.id];
                        return remaining;
                      });
                      setEditing(null);
                      setNotice("Waiting in Approvals. Nothing is sent.");
                      await reload(view);
                    });
                  }}>
                    <div className="space-y-1 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-3 text-sm [overflow-wrap:anywhere]">
                      <p><span className="text-[var(--text-secondary)]">To </span><strong>{row.email}</strong></p>
                      <p><span className="text-[var(--text-secondary)]">Signature </span><strong>{signature}</strong></p>
                      <p className="text-[var(--text-secondary)]">
                        {row.draftFacts.signerName ? "Uses the band's reply signer." : "Uses the band name until an owner chooses a reply signer."}
                        {" "}Check the From address in Gmail before sending.
                      </p>
                      {row.draftFacts.linkedShow ? (
                        <p>Linked show: {row.draftFacts.linkedShow.venueName} · {row.draftFacts.linkedShow.city} · {row.draftFacts.linkedShow.dayLabel}</p>
                      ) : <p className="text-[var(--text-secondary)]">No upcoming show linked.</p>}
                      {row.draftFacts.playedVenue ? <p>Played {row.draftFacts.playedVenue.name} on {row.draftFacts.playedVenue.lastSeenOn}</p> : null}
                      {row.draftFacts.introducerName ? <p>Introduced by {row.draftFacts.introducerName}</p> : null}
                      {row.draftFacts.openWeOwe ? <p>You owe them: {row.draftFacts.openWeOwe.what}</p> : null}
                    </div>
                    <label className="sb-label" htmlFor={`subject-${row.id}`}>Subject</label>
                    <input id={`subject-${row.id}`} className="sb-input" required maxLength={200} disabled={busy} value={preview.subject} onChange={(event) => updateDraft(row.id, { ...preview, subject: event.target.value })} />
                    <label className="sb-label" htmlFor={`body-${row.id}`}>Note</label>
                    <textarea id={`body-${row.id}`} className="sb-input" required maxLength={20000} disabled={busy} rows={8} value={preview.body} onChange={(event) => updateDraft(row.id, { ...preview, body: event.target.value })} />
                    <div role="status" className="break-words text-sm text-[var(--warning)]">
                      {Array.from(new Set(problems)).map((problem) => <p key={problem}>Check the draft: {problem}</p>)}
                    </div>
                    {recipientChanged && !identityChanged && row.email ? (
                      <button type="button" disabled={busy} className="sb-btn-secondary max-w-full [overflow-wrap:anywhere]"
                        onClick={() => updateDraft(row.id, { ...preview, recipient: row.email })}>
                        Use {row.email}
                      </button>
                    ) : null}
                    {edited && (!recipientChanged || identityChanged) ? <p className="text-sm text-[var(--text-secondary)]">Edits are kept only on this page. Reset to change the ask.</p> : null}
                    <div className="flex flex-wrap gap-2">
                      {resetting ? (
                        <>
                          <button type="button" className="sb-btn-secondary" onClick={() => setResetting(false)}>Keep editing</button>
                          <button type="button" className="sb-btn-ghost" onClick={() => updateDraft(row.id, { ...renderDraft(row, ask), identityKey: row.draftFacts.identityKey, recipient: row.email })}>Discard edits</button>
                        </>
                      ) : (
                        <>
                          <button type="submit" className="sb-btn-primary" disabled={busy || !!problems.length || !preview.subject.trim() || !preview.body.trim()}>Add to Approvals</button>
                          {edited && (!recipientChanged || identityChanged) ? <button type="button" className="sb-btn-ghost" disabled={busy} onClick={() => setResetting(true)}>Reset draft</button> : null}
                        </>
                      )}
                    </div>
                  </form>
                ) : null}
                {openId === `reply-${row.id}` ? (
                  <ReplyForm busy={busy} onSubmit={(body) => run(async () => {
                    await fetchForBand(`/networking/connections/${encodeURIComponent(row.id)}/touches`, { method: "POST", json: body });
                    setOpenId(null);
                    await reload(view);
                  })} />
                ) : null}
                {detail && openId === row.id ? (
                  <ConnectionDetails
                    row={detail}
                    canManage={canManage}
                    busy={busy}
                    onRun={run}
                    onReview={reviewSend}
                    onChange={async () => { await loadDetails(row.id); await reload(view); }}
                    fetchForBand={fetchForBand}
                  />
                ) : null}
              </SurfaceCard>
            </li>
          );
        })}
      </ul>
      {view === "all" && list.nextCursor ? (
        <button type="button" className="sb-btn-secondary w-full" disabled={busy || search.trim() !== appliedSearch}
          onClick={() => run(() => reload("all", appliedSearch, list.nextCursor ?? undefined))}>
          Load more connections
        </button>
      ) : null}
      {canManage && view === "suggested" ? (
        <button type="button" className="sb-btn-secondary" disabled={busy} onClick={() => run(async () => {
          await fetchForBand("/networking/suggestions/refresh", { method: "POST", json: {} });
          await reload("suggested");
        })}>Find bands at my target rooms</button>
      ) : null}
    </div>
  );
}

function ConnectionForm({ seed, busy, onSubmit, onCancel }: {
  seed: NetworkRow | null;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const [kind, setKind] = useState<NetworkKind>(seed?.kind ?? "band");
  const [name, setName] = useState(seed?.name ?? "");
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [homeCity, setHomeCity] = useState(seed?.homeCity ?? "");
  const [notes, setNotes] = useState(seed?.notes ?? "");
  return (
    <form className="space-y-3" onSubmit={(event) => {
      event.preventDefault();
      const contact = email.trim() ? { fullName: fullName.trim() || name.trim(), email: email.trim() } : undefined;
      onSubmit({ kind, name: name.trim(), ...(homeCity.trim() ? { homeCity: homeCity.trim() } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}), ...(contact ? { contact } : {}) });
    }}>
      <label className="sb-label" htmlFor="network-kind">Kind</label>
      <select id="network-kind" className="sb-select" value={kind} disabled={Boolean(seed)} onChange={(event) => setKind(event.target.value as NetworkKind)}>
        {(Object.keys(NETWORK_KIND_LABELS) as NetworkKind[]).map((option) => <option key={option} value={option}>{NETWORK_KIND_LABELS[option]}</option>)}
      </select>
      <label className="sb-label" htmlFor="network-name">Name</label>
      <input id="network-name" className="sb-input" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
      <label className="sb-label" htmlFor="network-email">Email</label>
      <input id="network-email" className="sb-input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
      <label className="sb-label" htmlFor="network-person">Their name</label>
      <input id="network-person" className="sb-input" maxLength={120} value={fullName} onChange={(event) => setFullName(event.target.value)} />
      <label className="sb-label" htmlFor="network-city">City</label>
      <input id="network-city" className="sb-input" maxLength={120} value={homeCity} onChange={(event) => setHomeCity(event.target.value)} />
      <label className="sb-label" htmlFor="network-notes">Notes</label>
      <textarea id="network-notes" className="sb-input" rows={3} maxLength={1000} value={notes} onChange={(event) => setNotes(event.target.value)} />
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="sb-btn-secondary" disabled={busy}>{seed ? "Add to network" : "Save connection"}</button>
        <button type="button" className="sb-btn-ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function ReplyForm({ busy, onSubmit }: { busy: boolean; onSubmit: (body: { kind: "reply_logged"; occurredOn: string; summary: string; outcome?: "interested" | "declined" | "asked_to_stop" }) => void }) {
  const [occurredOn, setOccurredOn] = useState(new Date().toISOString().slice(0, 10));
  const [summary, setSummary] = useState("");
  const [outcome, setOutcome] = useState<"" | "interested" | "declined" | "asked_to_stop">("");
  return (
    <form className="mt-3 space-y-2" onSubmit={(event) => { event.preventDefault(); onSubmit({ kind: "reply_logged", occurredOn, summary: summary.trim(), ...(outcome ? { outcome } : {}) }); }}>
      <label className="sb-label" htmlFor="reply-date">When</label>
      <input id="reply-date" className="sb-input" type="date" required value={occurredOn} onChange={(event) => setOccurredOn(event.target.value)} />
      <label className="sb-label" htmlFor="reply-summary">What they said</label>
      <input id="reply-summary" className="sb-input" required maxLength={500} value={summary} onChange={(event) => setSummary(event.target.value)} />
      <label className="sb-label" htmlFor="reply-outcome">Outcome</label>
      <select id="reply-outcome" className="sb-select" value={outcome} onChange={(event) => setOutcome(event.target.value as typeof outcome)}>
        <option value="">Not sure yet</option>
        <option value="interested">Interested</option>
        <option value="declined">Declined</option>
        <option value="asked_to_stop">Asked us to stop</option>
      </select>
      <button type="submit" className="sb-btn-secondary" disabled={busy}>Save reply</button>
    </form>
  );
}

function ConnectionDetails({ row, canManage, busy, onChange, onRun, onReview, fetchForBand }: {
  onReview: (row: NetworkRow, touchId: string, trigger: HTMLButtonElement) => Promise<void>;
  row: NetworkRow;
  canManage: boolean;
  busy: boolean;
  onChange: () => Promise<void>;
  onRun: (action: () => Promise<void>) => Promise<void>;
  fetchForBand: <T>(path: string, init?: { method?: string; json?: unknown; cache?: RequestCache }) => Promise<T>;
}) {
  const [reason, setReason] = useState("");
  const [what, setWhat] = useState("");
  const [direction, setDirection] = useState<"we_owe" | "they_owe">("they_owe");
  const [openedOn, setOpenedOn] = useState(new Date().toISOString().slice(0, 10));
  return (
    <div className="mt-4 space-y-3 border-t border-[var(--border)] pt-3 text-sm">
      {row.introducedBy ? <p>Introduced by {row.introducedBy.name}{row.introducedBy.note ? ` · ${row.introducedBy.note}` : ""}</p> : null}
      {row.introduced.length ? <p>Introduced {row.introduced.map((person) => person.name).join(", ")}</p> : null}
      {row.sharedVenues.length ? (
        <ul>{row.sharedVenues.map((venue) => <li key={venue.venueId}>{venue.name} · {venue.relation}</li>)}</ul>
      ) : null}
      <h3 className="font-semibold">Touches</h3>
      <ul className="space-y-2">
        {(row.touches ?? []).map((touch) => (
          <li key={touch.id} className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 break-words">{touch.occurredAt.slice(0, 10)} · {touch.summary}{touch.approvalStatus ? ` · ${touch.approvalStatus}` : ""}{touch.sentAt ? " · sent" : ""}</span>
            {canManage && (touch.kind === "starter_drafted" || touch.kind === "nudge_drafted") && touch.approvalStatus === "executed" && !touch.sentAt ? (
              <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} aria-haspopup="dialog"
                onClick={(event) => onReview(row, touch.id, event.currentTarget)}>Mark sent</button>
            ) : null}
          </li>
        ))}
      </ul>
      <h3 className="font-semibold">Ledger</h3>
      <ul className="space-y-2">
        {(row.ledger ?? []).map((entry) => (
          <li key={entry.id} className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 break-words">{entry.direction === "they_owe" ? "They owe" : "You owe"}: {entry.what}</span>
            {entry.settledOn ? <span className="text-[var(--text-muted)]">Settled {entry.settledOn}</span> : canManage ? (
              <button type="button" className="sb-btn-ghost" disabled={busy} onClick={() => onRun(async () => {
                await fetchForBand(`/networking/ledger/${encodeURIComponent(entry.id)}`, { method: "PATCH", json: { settledOn: new Date().toISOString().slice(0, 10) } });
                await onChange();
              })}>Settle</button>
            ) : null}
          </li>
        ))}
      </ul>
      {canManage ? (
        <form className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap" onSubmit={(event) => {
          event.preventDefault();
          onRun(async () => {
            await fetchForBand(`/networking/connections/${encodeURIComponent(row.id)}/ledger`, {
              method: "POST", json: { direction, what: what.trim(), openedOn }
            });
            setWhat("");
            await onChange();
          });
        }}>
          <label className="sr-only" htmlFor={`owe-${row.id}`}>Who owes</label>
          <select id={`owe-${row.id}`} className="sb-select sm:max-w-xs" value={direction} onChange={(event) => setDirection(event.target.value as "we_owe" | "they_owe")}>
            <option value="they_owe">They owe us</option>
            <option value="we_owe">We owe them</option>
          </select>
          <input className="sb-input sm:max-w-xs" aria-label="What is owed" required maxLength={200} value={what} onChange={(event) => setWhat(event.target.value)} />
          <input className="sb-input sm:max-w-[11rem]" aria-label="Opened on" type="date" required value={openedOn} onChange={(event) => setOpenedOn(event.target.value)} />
          <button type="submit" className="sb-btn-secondary" disabled={busy}>Add</button>
        </form>
      ) : null}
      {canManage ? (
        <form className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap" onSubmit={(event) => {
          event.preventDefault();
          onRun(async () => {
            await fetchForBand(`/networking/connections/${encodeURIComponent(row.id)}/touches`, {
              method: "POST", json: { kind: "note", occurredOn: new Date().toISOString().slice(0, 10), summary: reason.trim(), reopen: true }
            });
            setReason("");
            await onChange();
          });
        }}>
          <label className="sb-label" htmlFor={`reopen-${row.id}`}>New reason to write again</label>
          <input id={`reopen-${row.id}`} className="sb-input sm:max-w-xs" required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
          <button type="submit" className="sb-btn-secondary min-h-11" disabled={busy}>Log new reason</button>
        </form>
      ) : null}
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="sb-btn-ghost" disabled={busy} onClick={() => onRun(async () => {
            await fetchForBand(`/networking/connections/${encodeURIComponent(row.id)}`, { method: "PATCH", json: { status: "archived" } });
            await onChange();
          })}>Archive</button>
          <button type="button" className="sb-btn-ghost" disabled={busy || row.doNotContact} onClick={() => onRun(async () => {
            await fetchForBand(`/networking/connections/${encodeURIComponent(row.id)}`, {
              method: "PATCH", json: { doNotContact: true, doNotContactReason: "Do not contact" }
            });
            await onChange();
          })}>Do not contact</button>
        </div>
      ) : null}
    </div>
  );
}

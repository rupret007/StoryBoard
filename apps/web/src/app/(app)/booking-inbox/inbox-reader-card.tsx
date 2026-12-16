"use client";

import { Badge, SurfaceCard } from "@storyboard/ui";
import type { InboxCategory, InboxDealType, InboxNextAction, InboxSkipReason } from "@storyboard/shared";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiBaseUrl, scopedApiFetch } from "@/lib/api";

export type InboxItem = {
  messageId: string;
  threadId: string;
  category: InboxCategory;
  categoryLabel: string;
  summary: string;
  nextAction: InboxNextAction;
  sender: string;
  subject: string;
  receivedAt: string;
  dates: string[];
  feeMinor: number | null;
  currency: string | null;
  feeNeedsReview: boolean;
  dealType: InboxDealType | null;
  venueId: string | null;
  venueName: string | null;
  opportunityId: string | null;
  doNotContact: boolean;
  draft: { status: "none" | "waiting" | "done" | "declined"; approvalId: string | null };
};

export type InboxReaderView = {
  version: string;
  status: "demo" | "ready" | "not_connected" | "reconnect_required" | "read_not_granted" | "owner_only";
  source: "fixtures" | "gmail" | "none";
  previewReason: "dev_login" | "demo_band" | null;
  windowDays: number;
  items: InboxItem[];
  skipped: Record<InboxSkipReason, number>;
  readAt: string | null;
  canConnect: boolean;
  canTurnOff: boolean;
  error: "read_failed" | null;
};

type Drafted = { mode: "approval" | "preview"; approval: { id: string; status: string } | null; preview: { subject: string; body: string } };

function reasonOf(cause: unknown, fallback: string) {
  return cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : fallback;
}

const PREVIEW_COPY: Record<NonNullable<InboxReaderView["previewReason"]>, string> = {
  dev_login: "Dev login is a shared preview. These are made-up emails, and Gmail can’t be connected or read from this session.",
  demo_band: "Demo band. These are made-up emails; no real inbox is read."
};

const DRAFT_STATUS_COPY: Record<Exclude<InboxItem["draft"]["status"], "none">, string> = {
  waiting: "A reply is waiting in Approvals. Nothing was sent.",
  done: "The reply draft is in Gmail. A person sends it from there.",
  declined: "A reply to this email was declined in Approvals."
};

/**
 * The band's recent booking mail, sorted by what it needs. Reading is
 * read-only: it never sends, marks mail read or changes labels. "Draft reply"
 * puts one draft in Approvals.
 */
export function InboxReaderCard({ artistId, isOwner, view, loadError }: { artistId: string | null; isOwner: boolean; view: InboxReaderView | null; loadError: boolean }) {
  const router = useRouter();
  const api = scopedApiFetch(artistId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [drafted, setDrafted] = useState<Record<string, Drafted>>({});
  const [error, setError] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const [turnedOff, setTurnedOff] = useState<"revoked" | "unconfirmed" | "already-off" | null>(null);

  const offNotice = turnedOff ? (
    <div role="status" className="space-y-2 text-sm">
      <p>Inbox reading is off. {turnedOff === "unconfirmed"
        ? "Google revocation could not be confirmed. Review StoryBoard access in your Google Account settings. "
        : turnedOff === "already-off" ? "It was already off when checked. "
          : "Google access was revoked. "}Reconnect Gmail to keep drafting pitches.</p>
      {artistId && <a className="sb-btn-secondary min-h-11" href={`${apiBaseUrl()}/integrations/google/authorize?artistId=${encodeURIComponent(artistId)}`}>Reconnect Gmail</a>}
    </div>
  ) : null;

  if (turnedOff) {
    return <SurfaceCard><h2 className="text-lg font-semibold">Inbox</h2>{offNotice}</SurfaceCard>;
  }

  if (loadError) {
    return (
      <SurfaceCard>
        <h2 className="text-lg font-semibold">Inbox</h2>
        {offNotice}
        <p role="alert" className="text-sm text-rose-200">The inbox could not be loaded. A missing list is not an empty inbox. Reload to try again.</p>
      </SurfaceCard>
    );
  }
  if (!view) return offNotice;

  const connectHref = artistId
    ? `${apiBaseUrl()}/integrations/google/authorize?artistId=${encodeURIComponent(artistId)}&access=inbox_read`
    : null;
  const skipped = view.skipped.automated + view.skipped.bulk + view.skipped.not_booking;
  const showList = view.status === "ready" || view.status === "demo";

  async function draftReply(item: InboxItem) {
    setBusyId(item.messageId);
    setError(null);
    try {
      const result = await api<Drafted>(`/inbox-reader/messages/${encodeURIComponent(item.messageId)}/draft-reply`, { method: "POST", json: {} });
      setDrafted((current) => ({ ...current, [item.messageId]: result }));
      if (result.mode === "approval") router.refresh();
    } catch (cause) {
      setError(reasonOf(cause, "The reply could not be prepared. Nothing was sent."));
    } finally {
      setBusyId(null);
    }
  }

  async function turnOff() {
    setBusyId("turn-off");
    setError(null);
    try {
      const result = await api<{ ok: true; revoked: boolean; wasOn: boolean }>("/inbox-reader/turn-off", { method: "POST", json: {} });
      setTurnedOff(!result.wasOn ? "already-off" : result.revoked ? "revoked" : "unconfirmed");
      setConfirmOff(false);
    } catch (cause) {
      setError(reasonOf(cause, "Inbox reading could not be turned off. Reload to check, then try again."));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <SurfaceCard>
      <section aria-labelledby="inbox-reader-title" data-testid="inbox-reader" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="inbox-reader-title" className="text-lg font-semibold">Inbox</h2>
          {view.previewReason ? <Badge variant="warning">Preview</Badge> : null}
        </div>
        <p className="text-sm text-[var(--text-secondary)]">
          Booking mail from the last {view.windowDays} days, sorted by what it needs. Reading never sends, marks mail read or changes labels.
        </p>
        {view.previewReason ? <p className="text-sm text-amber-200">{PREVIEW_COPY[view.previewReason]}</p> : null}
        {offNotice}
        {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}

        {!turnedOff && (view.status === "not_connected" || view.status === "read_not_granted" || view.status === "reconnect_required") ? (
          isOwner && view.canConnect && connectHref ? (
            <div className="space-y-2">
              <p className="text-sm">
                {view.status === "reconnect_required"
                  ? "Google signed StoryBoard out of this mailbox. Reconnect to see booking mail here."
                  : "Let StoryBoard read recent mail in this band’s Gmail to sort booking emails here. This step asks Google only for permission to read mail and to confirm which account it is. Access already allowed stays in place. Nothing is sent."}
              </p>
              <a className="sb-btn-primary inline-flex min-h-11 w-full items-center justify-center sm:w-auto" href={connectHref}>
                {view.status === "reconnect_required" ? "Reconnect inbox reading" : "Connect inbox reading"}
              </a>
            </div>
          ) : (
            <p className="text-sm text-[var(--text-secondary)]">Ask a band owner to connect inbox reading.</p>
          )
        ) : null}
        {view.status === "owner_only" ? <p className="text-sm text-[var(--text-secondary)]">Only a band owner can see the band’s inbox here.</p> : null}

        {showList && view.error === "read_failed" ? (
          <p role="alert" className="text-sm text-rose-200">Gmail could not be read just now. A missing list is not an empty inbox. Reload to try again.</p>
        ) : null}
        {showList && !view.error && !view.items.length ? (
          <p className="text-sm text-[var(--text-secondary)]">No booking mail in the last {view.windowDays} days.</p>
        ) : null}
        {showList && view.items.length ? (
          <ul className="space-y-3">
            {view.items.map((item) => {
              const done = drafted[item.messageId];
              return (
                <li key={item.messageId} data-testid="inbox-item" className="min-w-0 space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={item.category === "offer" ? "accent" : "neutral"}>{item.categoryLabel}</Badge>
                    <span className="min-w-0 break-words text-xs text-[var(--text-muted)]">{item.sender}</span>
                  </div>
                  <p className="break-words text-sm font-medium">{item.summary}</p>
                  <p className="text-sm text-[var(--text-secondary)]">Next: {item.nextAction.label}</p>
                  {item.doNotContact ? <p className="text-sm text-amber-200">This venue is marked do not contact.</p> : null}
                  {done ? (
                    <div className="space-y-1 text-sm">
                      <p role="status">
                        {done.mode === "approval"
                          ? "Waiting in Approvals. Nothing was sent."
                          : "Preview only. Nothing was saved or sent."}
                      </p>
                      <pre className="whitespace-pre-wrap break-words font-sans text-[var(--text-secondary)]">{done.preview.body}</pre>
                    </div>
                  ) : item.draft.status !== "none" ? (
                    <p className="text-sm">
                      {DRAFT_STATUS_COPY[item.draft.status]}{" "}
                      {item.draft.status === "waiting" ? <a className="underline" href="/approvals">Open Approvals</a> : null}
                    </p>
                  ) : isOwner ? (
                    <button
                      type="button"
                      className="sb-btn-secondary min-h-11 w-full sm:w-auto"
                      disabled={busyId !== null || item.doNotContact}
                      onClick={() => void draftReply(item)}
                    >
                      {busyId === item.messageId ? "Preparing reply…" : "Draft reply"}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {showList && skipped ? (
          <p className="text-xs text-[var(--text-muted)]">
            {skipped === 1 ? "One other email was" : `${skipped} other emails were`} left out: newsletters, automatic replies and mail that isn’t about booking.
          </p>
        ) : null}

        {view.canTurnOff && isOwner && !turnedOff ? (
          confirmOff ? (
            <div className="space-y-2 rounded-lg border border-amber-500/30 p-3">
              <p className="text-sm">Turning this off attempts to revoke StoryBoard’s Google access and deletes this band’s saved connection. Other personal or band connections using the same Google account may also need to reconnect. Reconnect Gmail to keep drafting pitches.</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button type="button" className="sb-btn-secondary min-h-11" disabled={busyId !== null} onClick={() => void turnOff()}>
                  {busyId === "turn-off" ? "Turning off…" : "Turn off inbox reading"}
                </button>
                <button type="button" className="sb-btn-ghost min-h-11" disabled={busyId !== null} onClick={() => setConfirmOff(false)}>Keep it on</button>
              </div>
            </div>
          ) : (
            <button type="button" className="sb-btn-ghost min-h-11" onClick={() => setConfirmOff(true)}>Turn off inbox reading</button>
          )
        ) : null}
      </section>
    </SurfaceCard>
  );
}

"use client";

import type { OfferCheckView } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { Inbox } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";
import { ProvenanceBadge } from "@/components/provenance-badge";
import { OfferCheckCard } from "./offer-check-card";

export type ReplyTriageItem = {
  source: "campaign" | "agent";
  id: string;
  category: string;
  state: "needs_you" | "waiting" | "handled";
  priority: number;
  nextStep: string;
  from: string;
  subject: string;
  snippet: string;
  receivedAt: string;
  href: string;
  canPrepareReply: boolean;
  /** How the reply was read. Owner-routed replies get no suggested answer. Older APIs send nothing. */
  route?: "suggest" | "owner";
  routeReasons?: string[];
  offerCheck?: OfferCheckView | null;
};

export type ReplyTriage = {
  needsYou: ReplyTriageItem[];
  hiddenCount: number;
  waiting: ReplyTriageItem[];
  handledCount: number;
  mailbox: { mode: "real" | "mock"; syncEnabled: boolean; lastSyncedAt: string | null; lastSyncError: string | null };
};

const CATEGORY_LABELS: Record<string, string> = {
  yes: "Said yes", offer: "Offer", date: "Suggested a date", interested: "Interested", needs_info: "Question",
  unknown: "Unclear", bounce: "Bounced", decline: "Passed", opt_out: "Opted out", out_of_office: "Out of office", automated: "Automatic message"
};

function mailboxLine(mailbox: ReplyTriage["mailbox"]) {
  if (mailbox.mode === "mock") return "Reading the simulated mailbox (test data). No real email is read or sent.";
  if (!mailbox.syncEnabled) return "Gmail is connected, but reply checks are off. Turn them on below to read new replies.";
  return mailbox.lastSyncError ? `Reading Gmail. Last check had a problem: ${mailbox.lastSyncError}` : "Reading replies from Gmail.";
}

function waitedDays(receivedAt: string, now: number) {
  const days = Math.floor((now - Date.parse(receivedAt)) / 86_400_000);
  return Number.isFinite(days) && days > 0 ? `${days} day${days === 1 ? "" : "s"} waiting` : "Today";
}

type PreparedReply = { voice?: "member" | "not_set"; voiceFlags?: { message: string }[] };

function voiceNote(result: PreparedReply | undefined) {
  const flags = result?.voiceFlags ?? [];
  const fix = flags.length ? ` Edit it before approving: ${flags.map((flag) => flag.message).join(" ")}` : "";
  const signer = result?.voice === "not_set" ? " It is signed by the band. Pick who signs replies under Reply voice so answers come from a person." : "";
  return `${fix}${signer}`;
}

/** One queue for every booking reply. Preparing an answer only creates an approval. */
export function ReplyTriagePanel({ artistId, canManage, triage, loadError }: {
  artistId: string | null; canManage: boolean; triage: ReplyTriage | null; loadError: boolean;
}) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = Date.now();

  async function prepare(item: ReplyTriageItem) {
    setBusyId(item.id);
    setError(null);
    setMessage(null);
    try {
      const result = await scopedApiFetch(artistId)(`/reply-triage/campaign/${encodeURIComponent(item.id)}/prepare-reply`, { method: "POST", json: {} }) as PreparedReply | undefined;
      setMessage(`An answer to ${item.from} is waiting in Approvals as a Gmail draft. Nothing was sent.${voiceNote(result)}`);
      router.refresh();
    } catch (cause) {
      const reason = cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" ? cause.message : "";
      setError(reason || "The answer could not be prepared. Nothing was sent. Try again.");
    } finally {
      setBusyId(null);
    }
  }

  async function startDeal(item: ReplyTriageItem) {
    setBusyId(item.id);
    setError(null);
    setMessage(null);
    try {
      await scopedApiFetch(artistId)("/deal-flow/start", { method: "POST", json: { replyId: item.id } });
      setMessage(`The offer from ${item.from} is now a deal under Offers and deals. Nothing was sent.`);
      router.refresh();
    } catch (cause) {
      const reason = cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" ? cause.message : "";
      setError(reason || "The deal could not be started. Nothing was sent. Try again.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <SurfaceCard elevated>
      <section aria-labelledby="needs-you-heading" id="needs-you" data-testid="reply-triage">
        <div className="flex items-center gap-2">
          <Inbox className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <h2 id="needs-you-heading" className="text-lg font-semibold">Needs you</h2>
        </div>
        {loadError || !triage ? (
          <p role="alert" className="mt-3 text-sm text-amber-100">Replies could not be sorted. Refresh to try again; a missing queue is not an empty inbox.</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">{mailboxLine(triage.mailbox)}</p>
            <p className="mt-3 text-sm">
              <Badge variant={triage.needsYou.length ? "warning" : "neutral"}>{triage.needsYou.length + triage.hiddenCount} need you</Badge>{" "}
              <Badge variant="neutral">{triage.waiting.length} waiting in Approvals</Badge>{" "}
              <Badge variant="neutral">{triage.handledCount} handled</Badge>
            </p>
            {triage.needsYou.length === 0 ? (
              <p className="mt-3 text-sm text-[var(--text-secondary)]">No replies need you right now.</p>
            ) : (
              <ol className="mt-4 space-y-3">
                {triage.needsYou.map((item) => (
                  <li key={`${item.source}:${item.id}`} id={`triage-${item.source}-${item.id}`} className="scroll-mt-6 rounded-lg border border-[var(--border-subtle)] p-3">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <Badge variant="warning">{CATEGORY_LABELS[item.category] ?? item.category}</Badge>
                      <span className="font-semibold wrap-anywhere">{item.from}</span>
                      <span className="text-[var(--text-secondary)]">{waitedDays(item.receivedAt, now)}</span>
                      {item.route === "owner" || item.category === "unknown" ? <Badge variant="warning">Not sure: for you to read</Badge> : null}
                    </div>
                    <ProvenanceBadge input={item.source === "campaign"
                      ? { channel: "email", internalHref: `/booking?tab=replies#reply-${encodeURIComponent(item.id)}`, internalLabel: "Open in Inbox", text: item.snippet ?? null, noun: "reply" }
                      : { channel: "email", internalHref: "/booking-agent", internalLabel: "Open in Booking agent", text: item.snippet ?? null, noun: "reply" }} />
                    {item.subject ? <p className="mt-1 text-sm wrap-anywhere">{item.subject}</p> : null}
                    {item.snippet ? <p className="mt-1 text-sm text-[var(--text-secondary)] wrap-anywhere">{item.snippet}</p> : null}
                    {item.route === "suggest" && item.routeReasons?.[0] ? <p className="mt-1 text-xs text-[var(--text-secondary)]">{item.routeReasons[0]}</p> : null}
                    {item.source === "agent" && item.offerCheck ? (
                      <OfferCheckCard key={item.offerCheck.version} check={item.offerCheck} artistId={artistId} canManage={canManage} />
                    ) : <p className="mt-2 text-sm font-medium">{item.nextStep}</p>}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {item.canPrepareReply && canManage ? (
                        <button type="button" className="sb-btn-primary min-h-11" disabled={busyId !== null} onClick={() => void prepare(item)}>
                          {busyId === item.id ? "Preparing…" : "Prepare an answer for approval"}
                        </button>
                      ) : null}
                      {item.source === "campaign" && item.category === "offer" && item.route !== "owner" && canManage ? (
                        <button type="button" className="sb-btn-secondary min-h-11" disabled={busyId !== null} onClick={() => void startDeal(item)}>
                          Start a deal
                        </button>
                      ) : null}
                      <Link href={item.href} className="sb-btn-secondary inline-flex min-h-11 items-center">Open</Link>
                    </div>
                  </li>
                ))}
              </ol>
            )}
            {triage.hiddenCount > 0 ? <p className="mt-3 text-sm text-[var(--text-secondary)]">{triage.hiddenCount} more after these.</p> : null}
          </>
        )}
        {message ? <p role="status" className="mt-3 text-sm font-semibold">{message} <Link href="/approvals" className="underline">Open Approvals</Link></p> : null}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}

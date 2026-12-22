"use client";

import { DUDER_LABELS, type AskStoryBoardAnswer, type AskStoryBoardProposal } from "@storyboard/shared";
import { InlineApprovalCard } from "@/components/approval-card/inline-approval-card";
import Link from "next/link";
import { useRef, useState } from "react";
import { DuderAvatar } from "@/components/brand/DuderAvatar";
import { BookingRequestEditor } from "./booking-request-editor";
import { scopedApiFetch } from "@/lib/api";

export function AskStoryBoardPanel({ artistId, variant = "default" }: { artistId: string; variant?: "default" | "home" }) {
  const input = useRef<HTMLInputElement>(null);
  const home = variant === "home";
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<AskStoryBoardAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approvalId, setApprovalId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"ask" | "draft" | null>(null);
  const api = scopedApiFetch(artistId);

  async function ask(text: string) {
    if (!text || busy) return;
    setBusy("ask");
    setError(null);
    setResult(null);
    setApprovalId(null);
    try {
      const answer = await api<AskStoryBoardAnswer>("/manager/ask", {
        method: "POST", json: { question: text }, signal: AbortSignal.timeout(20_000)
      });
      setResult(answer);
      setApprovalId(answer.approvalCard?.approvalId ?? answer.approvalId ?? null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The question could not be answered.");
    } finally {
      setBusy(null);
    }
  }

  async function prepare(proposal: AskStoryBoardProposal) {
    if (busy || approvalId) return;
    setBusy("draft");
    setError(null);
    try {
      if (proposal.kind === "campaign_follow_up") {
        const response = await api<{ approvals: { approval: { id: string } }[] }>("/booking-campaigns/follow-ups/prepare", {
          method: "POST", json: { recipientIds: [proposal.recipientId], draftOnly: true }, signal: AbortSignal.timeout(20_000)
        });
        const id = response.approvals[0]?.approval.id;
        if (!id) throw new Error("No draft was prepared. Check Approvals for existing work.");
        setApprovalId(id);
      } else {
        const response = await api<{ approval: { id: string } }>(`/quiet-venues/${encodeURIComponent(proposal.opportunityId)}/prepare`, {
          method: "POST", json: {}, signal: AbortSignal.timeout(20_000)
        });
        setApprovalId(response.approval.id);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The draft could not be prepared.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className={home ? "px-3 pb-3 wrap-anywhere" : "sb-card space-y-4 p-4 sm:p-5"} aria-labelledby="ask-storyboard-heading">
      <div className="flex items-center gap-3">
        {!home && <DuderAvatar size="md" />}
        <h2 id="ask-storyboard-heading" className="text-lg font-semibold">{DUDER_LABELS.ask}</h2>
        {home && <Link className="ml-auto inline-flex min-h-11 items-center text-sm text-[var(--accent)]" href="/duder">More tools</Link>}
      </div>
      {result?.bookingPlan ? (
        <BookingRequestEditor key={artistId} plan={result.bookingPlan} bandName={result.bandName} original={question}
          close={() => { setResult(null); requestAnimationFrame(() => input.current?.focus()); }} />
      ) : <form onSubmit={event => { event.preventDefault(); void ask(question.trim()); }} className="space-y-2">
        <label htmlFor="storyboard-question" className={home ? "sr-only" : "block text-sm font-medium"}>Question for this band</label>
        <div className="flex flex-wrap gap-2">
          <input ref={input} id="storyboard-question" className="sb-input min-h-11 min-w-0 flex-1" type="text" required maxLength={400}
            placeholder={home ? "What needs my attention?" : "What’s pending for OKC?"} value={question} onChange={(event) => setQuestion(event.target.value)} disabled={Boolean(busy)} />
          <button className="sb-btn-primary min-h-11 min-w-11" type="submit" disabled={Boolean(busy) || !question.trim()}>
            {busy === "ask" ? "Checking…" : "Ask"}
          </button>
        </div>
        {!question.trim() && <button className="sb-btn-secondary" type="button" disabled={Boolean(busy)}
          onClick={() => void ask("Book a show")}>Book a show</button>}
      </form>}
      {error ? <p className="text-sm text-red-300" role="alert">{error}</p> : null}
      {result && !result.bookingPlan ? (
        <div className="mt-3 space-y-3 border-t border-[var(--border)] pt-4">
          <div role="status">
            <p className="text-sm font-medium">{result.bandName}</p>
            <p className="mt-1 whitespace-pre-line break-words text-sm text-[var(--text-secondary)]">{result.answer}</p>
          </div>
          {result.citations.length ? (
            <div>
              <p className="text-sm font-medium">Records used</p>
              <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm">
                {result.citations.map((row) => <li key={row.id}><a className="inline-flex min-h-11 min-w-11 max-w-full items-center wrap-anywhere text-[var(--accent)] underline" href={row.href}>{row.label}</a></li>)}
              </ol>
            </div>
          ) : null}
          {result.approvalCards?.map(ref => (
            <InlineApprovalCard key={artistId + ":" + ref.approvalId} artistId={artistId} approvalId={ref.approvalId} />
          ))}
          {approvalId ? (
            <InlineApprovalCard key={artistId + ":" + approvalId} artistId={artistId} approvalId={approvalId} />
          ) : result.proposal ? (
            <button className="sb-btn-secondary min-h-11" type="button" disabled={Boolean(busy)} onClick={() => { if (result.proposal) void prepare(result.proposal); }}>
              {busy === "draft" ? "Preparing…" : result.proposal.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

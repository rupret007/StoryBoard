"use client";

import { DUDER_LABELS, type AskStoryBoardAnswer, type AskStoryBoardProposal } from "@storyboard/shared";
import { InlineApprovalCard } from "@/components/approval-card/inline-approval-card";
import { MemoCapture } from "@/components/voice/memo-capture";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { DuderAvatar } from "@/components/brand/DuderAvatar";
import { scopedApiFetch } from "@/lib/api";

export function AskStoryBoardPanel({ artistId, variant = "default" }: { artistId: string; variant?: "default" | "home" }) {
  const home = variant === "home";
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<AskStoryBoardAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approvalId, setApprovalId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"ask" | "draft" | null>(null);
  const [questionGeneration, resetQuestion] = useState(0);
  const memoSource = useRef(false);
  const sessionRef = useRef(0);
  /** The original memo question text, kept only while a weekday-show choice is pending, so picking one can resubmit it with `memoShowId`. */
  const memoQuestionRef = useRef<string | null>(null);
  const api = scopedApiFetch(artistId);

  // A band switch invalidates any in-flight Ask request, any pending memo show choice, and
  // any previous answer or approval reference. This panel is also remounted by key={artistId}
  // at both current callers (duder/page.tsx, dashboard/home-hub.tsx), which alone guarantees
  // this, but the session guard below stays as a direct, provable guard so a delayed response
  // from the previous band can never populate this one.
  useEffect(() => {
    sessionRef.current += 1;
    memoSource.current = false;
    memoQuestionRef.current = null;
    setQuestion("");
    setResult(null);
    setError(null);
    setApprovalId(null);
    setBusy(null);
  }, [artistId]);

  async function submitAsk(text: string, memo?: { memoShowId?: string }) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    const mySession = sessionRef.current;
    setBusy("ask");
    setError(null);
    setResult(null);
    setApprovalId(null);
    try {
      // Memo-sourced text (first review or any resubmit of it, including a chosen memoShowId)
      // always carries source: "memo" so the server never logs it or sends it to an external
      // provider. Typed questions keep today's plain { question } body.
      const body: { question: string; source?: "memo"; memoShowId?: string } = { question: trimmed };
      if (memo) {
        body.source = "memo";
        if (memo.memoShowId) body.memoShowId = memo.memoShowId;
      }
      const answer = await api<AskStoryBoardAnswer>("/manager/ask", {
        method: "POST", json: body, signal: AbortSignal.timeout(20_000)
      });
      if (sessionRef.current !== mySession) return;
      setResult(answer);
      memoQuestionRef.current = answer.memoChoices?.length ? trimmed : null;
      setApprovalId(answer.approvalCard?.approvalId ?? answer.approvalId ?? null);
    } catch (failure) {
      if (sessionRef.current !== mySession) return;
      setError(failure instanceof Error ? failure.message : "The question could not be answered.");
    } finally {
      if (sessionRef.current === mySession) setBusy(null);
    }
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submitAsk(question, memoSource.current ? {} : undefined);
  }

  function useMemoTranscript(text: string) {
    memoSource.current = true;
    setQuestion(text);
    void submitAsk(text, {});
  }

  /** A weekday-show choice only ever resubmits the original memo question with memoShowId; it never prepares or approves anything on its own. */
  function chooseMemoShow(choiceId: string) {
    const original = memoQuestionRef.current;
    if (!original || busy) return;
    void submitAsk(original, { memoShowId: choiceId });
  }

  async function prepare(proposal: AskStoryBoardProposal) {
    if (busy || approvalId) return;
    const mySession = sessionRef.current;
    setBusy("draft");
    setError(null);
    try {
      if (proposal.kind === "campaign_follow_up") {
        const response = await api<{ approvals: { approval: { id: string } }[] }>("/booking-campaigns/follow-ups/prepare", {
          method: "POST", json: { recipientIds: [proposal.recipientId], draftOnly: true }, signal: AbortSignal.timeout(20_000)
        });
        if (sessionRef.current !== mySession) return;
        const id = response.approvals[0]?.approval.id;
        if (!id) throw new Error("No draft was prepared. Check Approvals for existing work.");
        setApprovalId(id);
      } else {
        const response = await api<{ approval: { id: string } }>(`/quiet-venues/${encodeURIComponent(proposal.opportunityId)}/prepare`, {
          method: "POST", json: {}, signal: AbortSignal.timeout(20_000)
        });
        if (sessionRef.current !== mySession) return;
        setApprovalId(response.approval.id);
      }
    } catch (failure) {
      if (sessionRef.current !== mySession) return;
      setError(failure instanceof Error ? failure.message : "The draft could not be prepared.");
    } finally {
      if (sessionRef.current === mySession) setBusy(null);
    }
  }

  return (
    <section className={home ? "px-3 pb-3 wrap-anywhere" : "sb-card space-y-4 p-4 sm:p-5"} aria-labelledby="ask-storyboard-heading">
      <div className="flex items-center gap-3">
        {!home && <DuderAvatar size="md" />}
        <h2 id="ask-storyboard-heading" className="text-lg font-semibold">{DUDER_LABELS.ask}</h2>
        {home && <Link className="ml-auto inline-flex min-h-11 items-center text-sm text-[var(--accent)]" href="/duder">More tools</Link>}
      </div>
      <form onSubmit={ask} className="space-y-2">
        <label htmlFor="storyboard-question" className={home ? "sr-only" : "block text-sm font-medium"}>Question for this band</label>
        <div className="flex flex-wrap gap-2">
          <input key={questionGeneration} id="storyboard-question" className="sb-input min-h-11 min-w-0 flex-1" type="text" required maxLength={400}
            placeholder={home ? "What needs my attention?" : "What’s pending for OKC?"} value={question} onChange={(event) => {
              if (!event.target.value && memoSource.current) {
                // A new field has no browser undo history carrying the old memo.
                memoSource.current = false;
                resetQuestion(value => value + 1);
              }
              memoQuestionRef.current = null;
              setQuestion(event.target.value);
              setResult(null);
              setError(null);
              setApprovalId(null);
            }} disabled={Boolean(busy)} />
          <button className="sb-btn-primary min-h-11 min-w-11" type="submit" disabled={Boolean(busy) || !question.trim()}>
            {busy === "ask" ? "Checking…" : "Ask"}
          </button>
        </div>
      </form>
      {!home ? <MemoCapture artistId={artistId} disabled={Boolean(busy)} onUseTranscript={useMemoTranscript} /> : null}
      {error ? <p className="text-sm text-red-300" role="alert">{error}</p> : null}
      {result ? (
        <div className="mt-3 space-y-3 border-t border-[var(--border)] pt-4">
          <div role="status">
            <p className="text-sm font-medium">{result.bandName}</p>
            <p className="mt-1 whitespace-pre-line break-words text-sm text-[var(--text-secondary)]">{result.answer}</p>
          </div>
          {result.memoChoices?.length ? (
            // One or more weekday-show matches: the band is already shown above. No proposal,
            // approval, or citation renders until a choice is made — picking one is the only
            // action available here, and it only resubmits the original memo question.
            <div className="space-y-2" data-testid="memo-show-choices">
              <p className="text-sm font-medium">Which show for {result.bandName}?</p>
              <div className="flex flex-wrap gap-2">
                {result.memoChoices.map((choice) => (
                  <button
                    key={choice.id}
                    type="button"
                    className="sb-btn-secondary min-h-11"
                    disabled={Boolean(busy)}
                    onClick={() => chooseMemoShow(choice.id)}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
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
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

"use client";

import { DUDER_LABELS, pitchWindowDays, showPromotionHref, type AskStoryBoardAnswer, type AskStoryBoardProposal } from "@storyboard/shared";
import { InlineApprovalCard } from "@/components/approval-card/inline-approval-card";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { DuderAvatar } from "@/components/brand/DuderAvatar";
import { useVisibleBand } from "@/components/visible-band";
import { MarketPitchDeskCard, venueCopy } from "./market-pitch-desk-card";
import { BookingRequestEditor } from "./booking-request-editor";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";

export function AskStoryBoardPanel({ artistId, artistName, savedChat, priorities, variant = "default" }: { priorities?: React.ReactNode; artistId: string; artistName?: string; savedChat?: boolean; variant?: "default" | "home" }) {
  const input = useRef<HTMLInputElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const focusAnswer = useRef(false);
  const home = variant === "home";
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<AskStoryBoardAnswer | null>(null);
  const [asked, setAsked] = useState("");
  const [earlier, setEarlier] = useState<{ question: string; answer: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [approvalId, setApprovalId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"ask" | "draft" | null>(null);
  const api = scopedApiFetch(artistId);
  const visible = useVisibleBand();
  const pitch = result?.marketPitch;
  const promotionChoices = result && !result.bookingPlan && !pitch &&
    result.citations.length > 0 && result.citations.every(row => row.href === showPromotionHref(row.id));

  useEffect(() => {
    if (!focusAnswer.current) return;
    focusAnswer.current = false;
    if (document.activeElement !== document.body) return;
    const showVenues = !home && Boolean(result?.marketPitch);
    status.current?.focus({ preventScroll: showVenues });
    if (showVenues) status.current?.scrollIntoView({ block: "start" });
  }, [home, result]);

  function clearAccess() {
    setQuestion("");
    setAsked("");
    setEarlier([]);
    setResult(null);
    setApprovalId(null);
    setError("I can’t verify access to this band. Reload the page to check your access.");
  }

  function handleFailure(failure: unknown, fallback: string) {
    if (failure instanceof ApiHttpError && (failure.status === 401 || failure.status === 403)) return clearAccess();
    setError(failure instanceof ApiHttpError ? failure.message : fallback);
  }

  async function ask(text: string, fromShortcut = false) {
    if (!text || busy) return;
    setError(null);
    // A typed venue can match multiple sets. Keep the dated links as the explicit selection.
    if (promotionChoices && result && result.citations.length > 1 && !fromShortcut) {
      const reply = text.toLowerCase().replace(/[?!.]+$/, "").replace(/,? please$/, "")
        .replace(/^(?:the one at|at) /, "");
      if (result.citations.some(row => row.label.toLowerCase().split(" · ").includes(reply))) {
        setQuestion("");
        setResult({ ...result, answer: "Tap the show below to review its promotion drafts." });
        status.current?.focus();
        return;
      }
    }
    setBusy("ask");
    // Carry only the verified topic into a new read. Never replay a proposal or an approval.
    const days = result?.unansweredDays !== undefined ? pitchWindowDays(text) : null;
    if (days === "clarify") {
      setBusy(null);
      setError("Choose a minimum age between 1 and 365 days, like “at least 14 days”.");
      return;
    }
    // Retain the read topic across a network failure, but never retry an earlier action.
    if (home && days === null) {
      setResult(null);
      setApprovalId(null);
    }
    const query = days ? "Which venues haven't replied in " + days + " days?" : text;
    try {
      const answer = await api<AskStoryBoardAnswer>("/manager/ask", {
        method: "POST", json: { question: query }, signal: AbortSignal.timeout(20_000)
      });
      if (!home && result && !result.bookingPlan) {
        const summary = result.marketPitch?.venues.map(venue => venue.venueName + " · " + venueCopy(venue).action).join("\n");
        setEarlier(items => [...items.slice(-3), { question: asked, answer: summary || result.answer }]);
      }
      setAsked(text);
      if (!home && !answer.bookingPlan) setQuestion("");
      focusAnswer.current = (fromShortcut || !home) && !answer.bookingPlan;
      setResult(answer);
      setApprovalId(answer.approvalCard?.approvalId ?? answer.approvalId ?? null);
    } catch (failure) {
      handleFailure(failure, "I couldn’t check the latest records. Try again when you’re connected.");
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
      handleFailure(failure, "I couldn’t confirm the draft. Check Approvals before trying again.");
    } finally {
      setBusy(null);
    }
  }

  if (!visible || visible !== artistId) return <div role="alert" className="space-y-2">
    <p>The selected band changed. Reload before asking Duder.</p>
    <button type="button" className="sb-btn-secondary min-h-11" onClick={() => window.location.reload()}>Reload band</button>
  </div>;

  const shortcuts = !question.trim() && (home || !result) && <div className="flex flex-wrap gap-2">
    {(home ? ["Book a show"] : ["Book a show", "Who hasn’t answered?", "What’s our next show?"]).map(prompt =>
      <button key={prompt} className={home ? "sb-btn-secondary min-h-11 max-w-full whitespace-normal" : "sb-btn-ghost max-w-full whitespace-normal"} type="button" disabled={Boolean(busy)}
        onClick={() => void ask(prompt, true)}>{prompt}</button>)}
  </div>;

  // Keep the question within reach when enlarged text leaves less than 20rem for the panel.
  const composer = result?.bookingPlan ? (
    <BookingRequestEditor key={artistId} artistId={artistId} duderPage={!home}
      onDenied={clearAccess} plan={result.bookingPlan} bandName={result.bandName} original={asked}
      close={() => { setResult(null); requestAnimationFrame(() => input.current?.focus()); }} />
  ) : <form onSubmit={event => { event.preventDefault(); void ask(question.trim()); }} className={!home && !result ? "space-y-2 @max-xs:order-first" : "space-y-2"}>
    <label htmlFor="storyboard-question" className={home ? "sr-only" : "block text-sm font-medium"}>
      {home ? "Question for this band" : `Ask about ${artistName ?? "this band"}`}
    </label>
    <div className="flex flex-wrap gap-2">
      <input ref={input} id="storyboard-question" className="sb-input min-h-11 min-w-0 flex-[1_1_12rem]" type="text" required maxLength={400}
        placeholder={home ? "What needs my attention?" : result?.unansweredDays ? "Try 14 days…" : "Shows, replies…"} value={question} onChange={(event) => setQuestion(event.target.value)} disabled={Boolean(busy)} />
      <button className={!home && !question.trim() && (priorities || result) ? "sb-btn-secondary" : "sb-btn-primary min-h-11 min-w-11"} type="submit" disabled={Boolean(busy) || !question.trim()}>
        {busy === "ask" ? "Checking…" : "Ask"}
      </button>
    </div>
    {!result && !priorities && <p className="text-sm text-[var(--text-secondary)]">{home ? "No AI key needed." : "I can check show times and replies or draft a pitch for you to review."}</p>}
    {home && shortcuts}
  </form>;

  const windowLabel = result?.unansweredDays
    ? `Pitches sent at least ${result.unansweredDays} ${result.unansweredDays === 1 ? "day" : "days"} ago`
    : null;
  const hasAnswer = !home && result && !result.bookingPlan;
  const compactHeading = Boolean(result?.bookingPlan || pitch || promotionChoices || (!result && priorities));
  return (<>
    <section className={home ? "px-3 pb-3 wrap-anywhere" : "@container flex min-w-0 flex-col gap-4 wrap-anywhere"} aria-labelledby="ask-storyboard-heading">
      <div className="order-first flex items-center gap-3">
        {!home && !compactHeading && <DuderAvatar size="md" />}
        {home ? <h2 id="ask-storyboard-heading" className="text-lg font-semibold">{DUDER_LABELS.ask}</h2> :
          <h1 id="ask-storyboard-heading" className={compactHeading ? "text-sm font-medium text-[var(--text-secondary)]" : "text-xl font-semibold"}>Hey Duder</h1>}
        {home && <Link className="ml-auto inline-flex min-h-11 items-center text-sm text-[var(--accent)]" href="/duder">More tools</Link>}
      </div>
      {!result && priorities}
      {home && composer}
      {error ? <p className={home ? "text-sm text-red-300" : "text-sm text-[var(--danger)]"} role="alert">{error}</p> : null}
      {/* Home has no history labels. Hide stale results on invalid input, keeping the topic for correction. */}
      {result && !result.bookingPlan && !(home && (error || busy) && result.unansweredDays !== undefined) ? (
        <div className={home ? "mt-3 space-y-3 border-t border-[var(--border)] pt-4" : "space-y-3"}>
          {!home && <p className="text-sm text-[var(--text-secondary)]">{asked}</p>}
          <div ref={status} tabIndex={-1} role="status" className={home ? undefined : pitch ? "scroll-mt-16" : "scroll-mt-20"}>
            {pitch ? <MarketPitchDeskCard key={asked} artistId={artistId} home={home} answer={{ ...pitch, brief: result.answer }} /> : <>
              {home && <p className="text-sm font-medium">{result.bandName}</p>}
              {home && windowLabel && <p className="text-sm">{windowLabel}</p>}
              <p className={home ? "mt-1 whitespace-pre-line break-words text-sm text-[var(--text-secondary)]" : "whitespace-pre-line text-base leading-relaxed"}>{result.answer}</p>
              {!home && result.citations.length > 0 && windowLabel && <p className="mt-2 text-sm text-[var(--text-secondary)]">{windowLabel}</p>}
            </>}
          </div>
          {!pitch && result.citations.length ? (
            <div>
              {!promotionChoices && <p className="text-sm font-medium">{home ? "Records used" : "Where to look"}</p>}
              <ol className={promotionChoices ? "space-y-1 text-sm" : "mt-1 list-decimal space-y-1 pl-5 text-sm"}>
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
            <button className={home ? "sb-btn-secondary min-h-11" : "sb-btn-primary max-w-full whitespace-normal"} type="button" disabled={Boolean(busy)} onClick={() => { if (result.proposal) void prepare(result.proposal); }}>
              {busy === "draft" ? "Preparing…" : result.proposal.label}
            </button>
          ) : null}
        </div>
      ) : null}
      {!home && composer}
      {!home && shortcuts}
      {!home && earlier.length > 0 && <details className="text-sm">
        <summary className="min-h-11 cursor-pointer content-center text-[var(--accent)]">Earlier on this page ({earlier.length})</summary>
        {earlier.map((item, i) => <div key={i} className="mb-3 space-y-2">
          <p className="font-semibold">{item.question}</p>
          <p className="whitespace-pre-line text-[var(--text-secondary)]">{item.answer}</p>
        </div>)}
      </details>}
      {savedChat && !result?.bookingPlan && <a href="#saved-duder-chat" className="inline-flex min-h-11 items-center text-sm text-[var(--accent)] underline">Open saved band chat</a>}
      {hasAnswer && priorities && <details className="border-t border-[var(--border)]">
        <summary className="min-h-11 cursor-pointer content-center text-sm font-medium">Other band work</summary>
        {priorities}
      </details>}
    </section>
    {!home && !pitch && <MarketPitchDeskCard artistId={artistId} />}
  </>);
}

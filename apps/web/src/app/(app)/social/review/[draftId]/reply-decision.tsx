"use client";

import { socialInboxDraftFlags, socialInboxReplyClaimsUnstatedAttendance, type CommentReview } from "@storyboard/shared";
import { useState } from "react";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";

type Receipt = { artistId: string; draftId: string; createdCount: number; sends: boolean; externalWrites: boolean };
type Revision = { artistId: string; previousDraftId: string; action: string; nextDraftId: string | null; sends: boolean };
type View = "open" | "edit" | "skip" | "skipped" | "saved" | "uncertain";

export function ReplyDecision({ review }: { review: CommentReview }) {
  const [state, setState] = useState<View>("open");
  const [busy, setBusy] = useState(false);
  const [words, setWords] = useState(review.reply);
  const [error, setError] = useState("");
  const path = `/manager/social-inbox/comment-review/${encodeURIComponent(review.draftId)}`;
  const request = scopedApiFetch(review.artistId);
  const needsFacts = socialInboxDraftFlags(review.reply).needsJeff;
  const claimsAttendance = socialInboxReplyClaimsUnstatedAttendance(review.reply, review.comment);

  async function decide() {
    if (review.skipOnly && state !== "skip") return;
    if (state === "open" && (needsFacts || claimsAttendance)) return;
    if (busy || (state !== "open" && state !== "edit" && state !== "skip")) return;
    setBusy(true);
    setError("");
    try {
      if (state === "open") {
        const receipt = await request<Receipt>(path + "/approve", { method: "POST", json: review });
        const confirmed = receipt.artistId === review.artistId && receipt.draftId === review.draftId &&
          (receipt.createdCount === 1 || receipt.createdCount === 0) && receipt.sends === false && receipt.externalWrites === false;
        setState(confirmed ? "saved" : "uncertain");
        setBusy(false);
        return;
      }
      const result = await request<Revision>(path + "/revise", {
        method: "POST", json: state === "skip" ? { action: "skip", review } : { action: "edit", review, reply: words.trim() }
      });
      if (result.artistId !== review.artistId || result.previousDraftId !== review.draftId || result.action !== state || result.sends !== false) {
        setState("uncertain");
      } else if (state === "edit" && result.nextDraftId && result.nextDraftId !== review.draftId) {
        window.location.replace("/social/review/" + encodeURIComponent(result.nextDraftId));
        return;
      } else {
        setState(state === "skip" && result.nextDraftId === null ? "skipped" : "uncertain");
      }
    } catch (failure) {
      if (state === "edit" && failure instanceof ApiHttpError && failure.status === 400) {
        setError("Couldn’t save this wording. Check for private details, unclear claims or sensitive topics.");
      } else {
        setState("uncertain");
      }
    }
    setBusy(false);
  }

  const complete = state === "saved" || state === "skipped" || state === "uncertain";
  return (
    <div className="mt-2 space-y-3">
      {review.skipOnly ? complete ? null : (
        <p className="text-sm">This comment changed, the reply is out of date, or this person asked for no more replies. Check Social inbox, draft the reply again if needed, or skip this comment.</p>
      ) : state === "uncertain" && words !== review.reply ? (
        <label className="block text-sm">Your edit • save unconfirmed
          <textarea readOnly className="sb-input" rows={4} value={words} />
        </label>
      ) : state === "edit" ? (
        <>
          <textarea aria-label="Edit your reply" className="sb-input resize-y" rows={4} maxLength={1000}
            value={words} disabled={busy} onChange={(event) => { setWords(event.target.value); setError(""); }} />
          <p className="text-sm text-[var(--text-secondary)]">You’ll review your changes before approving. Auto stays off for this comment.</p>
          {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
        </>
      ) : (
        <p className="whitespace-pre-wrap" data-testid="review-words">{review.reply}</p>
      )}
      {state === "saved" ? <p role="status" className="text-sm font-semibold">Approved in BandDuder. Nothing was posted.</p>
        : state === "skipped" ? <p role="status" className="text-sm font-semibold">Skipped. Nothing was approved or posted.</p>
        : state === "uncertain" ? (
          <p role="alert" className="text-sm">Couldn’t confirm this decision. Check the current reply in Social inbox before deciding again.</p>
        ) : (
          <>
            {state === "open" && !review.skipOnly ? (
              <p className="text-sm text-[var(--text-secondary)]">Saves your decision in BandDuder only. The original post and account haven’t been verified.</p>
            ) : state === "skip" ? (
              <p className="text-sm">Close this comment without replying? This also stops automatic replies for this comment.</p>
            ) : null}
            {state === "open" && needsFacts ? (
              <p className="text-sm">Edit the reply to remove missing-fact notes before approving.</p>
            ) : null}
            {state === "open" && claimsAttendance ? (
              <p className="text-sm">Edit the reply so it does not claim attendance or watching unless the comment says so.</p>
            ) : null}
            {review.skipOnly && state === "open" ? (
              <button type="button" className="sb-btn-secondary w-full" onClick={() => setState("skip")}>Skip reply</button>
            ) : state === "open" && (needsFacts || claimsAttendance) ? null : <button type="button" className="sb-btn-primary w-full"
              disabled={busy || (state === "edit" && (!words.trim() || words.trim() === review.reply))}
              onClick={() => void decide()}>
              {busy ? "Saving…" : state === "open" ? "Approve this reply" : state === "edit" ? "Save and review" : "Confirm skip"}
            </button>}
            {state === "open" ? review.skipOnly ? null : (
              <div className="grid grid-cols-2 gap-2">
                <button type="button" className="sb-btn-secondary" disabled={busy} onClick={() => setState("edit")}>Edit reply</button>
                <button type="button" className="sb-btn-secondary" disabled={busy} onClick={() => setState("skip")}>Skip reply</button>
              </div>
            ) : (
              <button type="button" className="sb-btn-secondary w-full" disabled={busy}
                onClick={() => { setState("open"); setWords(review.reply); setError(""); }}>Cancel</button>
            )}
          </>
        )}
      {!busy && (complete || state === "open") ? (
        <a className="sb-btn-ghost w-full" href="/dashboard">{complete ? "Back to Home" : "Decide later"}</a>
      ) : null}
    </div>
  );
}

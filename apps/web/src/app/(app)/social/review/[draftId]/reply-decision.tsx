"use client";

import type { CommentReview } from "@storyboard/shared";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

type Receipt = { artistId: string; draftId: string; createdCount: number; sends: boolean; externalWrites: boolean };

export function ReplyDecision({ review }: { review: CommentReview }) {
  const [state, setState] = useState<"open" | "saving" | "saved" | "uncertain">("open");
  async function approve() {
    if (state !== "open") return;
    setState("saving");
    try {
      const receipt = await scopedApiFetch(review.artistId)<Receipt>(
        `/manager/social-inbox/comment-review/${encodeURIComponent(review.draftId)}/approve`,
        { method: "POST", json: review }
      );
      const confirmed = receipt.artistId === review.artistId && receipt.draftId === review.draftId &&
        receipt.createdCount === 1 && receipt.sends === false && receipt.externalWrites === false;
      setState(confirmed ? "saved" : "uncertain");
    } catch {
      setState("uncertain");
    }
  }
  return (
    <div className="mt-5 space-y-3">
      {state === "saved" ? (
        <p role="status" className="text-sm font-semibold">Approved in BandDuder. Nothing was posted.</p>
      ) : state === "uncertain" ? (
        <p role="alert" className="text-sm">Couldn’t confirm this approval. Check the current reply in Social inbox before deciding again.</p>
      ) : (
        <>
          <p className="text-sm text-[var(--text-secondary)]">Saves your decision in BandDuder only. The original post and account haven’t been verified.</p>
          <button type="button" className="sb-btn-primary w-full" disabled={state === "saving"} onClick={() => void approve()}>
            {state === "saving" ? "Saving…" : "Approve this reply"}
          </button>
        </>
      )}
      <a className="sb-btn-secondary w-full" href="/dashboard">{state === "open" ? "Decide later" : "Back to Home"}</a>
    </div>
  );
}

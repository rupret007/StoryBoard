"use client";

import { reviewedAction } from "@/lib/approval-review";

import { operatorActionErrorMessage, quickApprovalView, savedPitchRefusalText, showPromotionHref, UNCONFIRMED_APPROVAL_DECISION } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { scopedApiFetch } from "@/lib/api";
import type { ApprovalLifecycleItem, ApprovalWorkQueue } from "@/lib/types";
import { GuardrailBadge, GuardrailBand, GuardrailResult } from "@/components/approval-card/guardrail-badge";
import { ApprovalEmailPreview, ApprovalPitchFit } from "../approval-email-preview";
import { PitchSendResults, revealRefusal, SendCheckbox, SendSelection, stickyApprovalActions, pitchSendChoice, usePitchSends } from "../pitch-sends";

function voiceFlagCopy(flag: string) {
  if (flag === "as_an_ai" || flag === "assistant_voice") return "This draft has wording that sounds automated.";
  return /^[a-z][a-z0-9_]*$/i.test(flag) ? "Review the tone of this draft." : flag;
}

export function QuickQueue({ artistId, queue, loadError, replyChecks }: {
  artistId: string | null; queue: ApprovalWorkQueue | null; loadError: string | null; replyChecks: ReactNode;
}) {
  const router = useRouter();
  const apiFetch = scopedApiFetch(artistId);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const sends = usePitchSends(apiFetch, () => {
    setError(null);
    router.refresh();
  }, queue, true);
  const latestResult = sends.results.at(-1);
  useEffect(() => {
    if (latestResult && !sends.sending) {
      document.getElementById(`pitch-send-result-${latestResult.approval.id}`)?.focus();
    }
  }, [latestResult, sends.sending]);

  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, "approved" | "rejected">>({});
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const publish = useCallback((id: string, revision: number, isBlocked: boolean) => {
    setChecks((old) => ({ ...old, [`${artistId}:${id}:${revision}`]: isBlocked }));
  }, [artistId]);
  const blocked = (row: ApprovalLifecycleItem) => ["outbound_email_batch", "outbound_email_send_batch"].includes(row.actionType)
    && checks[`${artistId}:${row.id}:${row.revision}`] !== false;

  const disabled = busy !== null || sends.sending;
  const sendResults = (
    <PitchSendResults sends={sends} canExecute={queue?.capabilities.canExecute ?? false} disabled={disabled}
      replyChecks={replyChecks} />
  );

  if (loadError || !queue) {
    return (
      <div className="mx-auto max-w-xl space-y-3">
        {sendResults}
        <p role="alert" className="text-sm text-amber-100">{loadError ?? "The queue could not be loaded. Refresh to try again."}</p>
      </div>
    );
  }
  const canDecide = queue.capabilities.canDecide;
  const canSend = Boolean(artistId && canDecide && queue.capabilities.canExecute);
  const pending = queue.pendingDecision.filter(({ id }) =>
    !sends.results.some((row) => row.approval.id === id && row.messages.length > 0));
  const sendChoices = canSend ? pending.filter((item) => !done[item.id] && item.capabilities.canApprove && pitchSendChoice(item)) : [];

  const decisionError = error ? (
    <p role="alert" ref={revealRefusal} className="mt-3 rounded-lg border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-3 py-2 text-sm text-[var(--text-primary)]">
      {error.text}
    </p>
  ) : null;

  async function decide(id: string, decision: "approve" | "reject") {
    setBusy(id);
    setError(null);
    try {
      await apiFetch(`/approvals/quick/${encodeURIComponent(id)}/${decision}`, reviewedAction(pending.find(row => row.id === id)!, decision));
      setDone((current) => ({ ...current, [id]: decision === "approve" ? "approved" : "rejected" }));
      router.refresh();
    } catch (cause) {
      setError({ id, text: savedPitchRefusalText(cause) ?? operatorActionErrorMessage(cause, UNCONFIRMED_APPROVAL_DECISION) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="quick-heading" data-testid="quick-queue" className="mx-auto max-w-xl space-y-3">
      <h2 id="quick-heading" className="text-lg font-semibold">{pending.length ? `${pending.length} waiting on you` : "Nothing waiting on you"}</h2>
      {pending.some(row => row.capabilities.canApprove) ? <p className="text-sm text-[var(--text-secondary)]">
        {sendChoices.length ? "Read each pitch. Send one at a time, or select the pitches you want to send together." : "Approve records your decision. Open Approvals to carry out approved work."}
      </p> : null}
      {sendResults}
      <div className={`${stickyApprovalActions} empty:hidden`}>
        <SendSelection sends={sends} approvals={sendChoices} disabled={disabled} />
      </div>
      {!canDecide ? <p className="text-sm text-[var(--text-secondary)]">You can read this list. A member or owner can approve it.</p> : null}
      <ol className="space-y-3">
        <GuardrailResult.Provider value={publish}>
        {pending.map((approval) => {
          const item = quickApprovalView(approval);
          const refreshHref = approval.promotionDatesExpired && approval.eventId ? showPromotionHref(approval.eventId) : null;
          const voiceFlags = Array.from(new Set(item.voiceFlags.map(voiceFlagCopy)));
          const decided = done[item.id];
          const sendChoice = pitchSendChoice(approval);
          const canSendThis = !decided && sendChoices.includes(approval);
          return (
            <li key={item.id}>
              <SurfaceCard>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  {!refreshHref ? <Badge variant="neutral">{item.kind}</Badge> : null}
                  {item.count > 1 ? <span className="text-[var(--text-secondary)]">{`${item.count} items`}</span> : null}
                </div>
                <p className="mt-2 font-semibold wrap-anywhere">{item.title}</p>
                {refreshHref && !decided ? <p className="mt-2 text-sm">Campaign dates have passed. Request approval for the remaining drafts.</p> : null}
                {approval.pitchFit ? <ApprovalPitchFit fit={approval.pitchFit} /> : null}
                {!decided && ["outbound_email_batch", "outbound_email_send_batch"].includes(approval.actionType) &&
                  <GuardrailBand.Provider value={artistId}><GuardrailBadge id={approval.id} key={approval.updatedAt} /></GuardrailBand.Provider>}
                {sendChoice ? <ApprovalEmailPreview payload={approval.payload} id={approval.id} /> : (
                  <>
                    {item.subject ? <p className="mt-1 text-sm wrap-anywhere">{item.subject}</p> : null}
                    {item.excerpt ? <p className="mt-1 text-sm text-[var(--text-secondary)] wrap-anywhere">{item.excerpt}</p> : null}
                  </>
                )}
                {voiceFlags.length ? <p className="mt-1 text-sm text-amber-100">{voiceFlags.join(" ")} Edit the draft before approving.</p> : null}
                {error?.id === item.id ? decisionError : null}
                {decided ? (
                  <p role="status" className="mt-3 text-sm font-semibold">{decided === "approved" ? "Approved. Nothing was sent." : "Set aside. Nothing was sent."}</p>
                ) : (
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    {canSendThis ? (
                      <div className="col-span-2 space-y-2">
                        <button type="button" className="sb-btn-primary min-h-12 w-full" disabled={disabled || blocked(approval)}
                          onClick={() => void sends.send([approval])}>Approve and send</button>
                        <p className="text-xs text-[var(--text-secondary)]">{sendChoice?.effect}</p>
                        <SendCheckbox sends={sends} approval={approval} disabled={disabled || blocked(approval)} />
                      </div>
                    ) : null}
                    {refreshHref ? (
                      <Link href={refreshHref} className="sb-btn-primary min-h-12 text-center">Open promotion kit</Link>
                    ) : canDecide && approval.capabilities.canApprove ? (
                      <button type="button" className="sb-btn-secondary min-h-12" disabled={disabled || blocked(approval)} onClick={() => void decide(item.id, "approve")}>
                        {busy === item.id ? "Saving…" : canSendThis ? "Approve only" : "Approve"}
                      </button>
                    ) : null}
                    {canDecide && approval.capabilities.canReject ? (
                      <button type="button" className="sb-btn-secondary min-h-12" disabled={disabled} onClick={() => void decide(item.id, "reject")}>
                        Not this one
                      </button>
                    ) : null}
                    {!refreshHref ? <Link href={item.editHref} className="sb-btn-secondary col-span-2 min-h-12 text-center">{item.editLabel}</Link> : null}
                  </div>
                )}
              </SurfaceCard>
            </li>
          );
        })}
        </GuardrailResult.Provider>
      </ol>
      {error && !pending.some(row => row.id === error.id) ? decisionError : null}
      <p className="text-sm"><Link href="/approvals" className="underline">Open Approvals</Link></p>
    </section>
  );
}

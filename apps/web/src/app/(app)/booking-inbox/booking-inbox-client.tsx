"use client";

import { BookingRecordFocus } from "../booking/booking-record-focus";

import { BOOKING_TERMS_APPLIED_COPY, bookingReplyNextAction, bookingReplySyncNotice, type OfferCheckView } from "@storyboard/shared";
import { Badge, EmptyState, SurfaceCard } from "@storyboard/ui";
import { CalendarClock, CheckCircle2, MailSearch, RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { scopedApiFetch } from "@/lib/api";
import { captureBandEvent } from "@/lib/observability/band-events";
import { AskGrokBot, GROKBOT_LOW_CONFIDENCE } from "@/components/ask-grok-bot";
import { ProvenanceBadge } from "@/components/provenance-badge";
import { replyProvenance } from "@/lib/provenance";
import type { BookingReply, BookingReplySettings } from "@/lib/types";
import { OfferCheckCard } from "./offer-check-card";
import { ReplyReadFacts } from "./reply-read-facts";

/** Plain-English reply status, so cards never show raw values like needs_info. */
const REPLY_STATUS_LABELS: Record<string, string> = {
  interested: "Interested", offer: "Offer", needs_info: "Question", decline: "Passed", out_of_office: "Out of office",
  unknown: "Unclear", unread: "Unread", reviewed: "Reviewed", archived: "Archived"
};

export function BookingInboxClient({
  artistId,
  artistSlug = null,
  canManage,
  isOwner,
  initialReplies,
  initialSettings,
  initialOfferChecks
}: {
  artistId: string | null;
  artistSlug?: string | null;
  canManage: boolean;
  isOwner: boolean;
  initialReplies: BookingReply[];
  initialSettings: BookingReplySettings;
  initialOfferChecks?: OfferCheckView[] | null;
}) {
  const apiFetch = scopedApiFetch(artistId);
  const router = useRouter();
  const [localReplies, setLocalReplies] = useState<{ initial: BookingReply[]; rows: BookingReply[] } | null>(null);
  const replies = localReplies?.initial === initialReplies ? localReplies.rows : initialReplies;
  const [answerNotice, setAnswerNotice] = useState<{ id: string; text: string } | null>(null);
  const [settings, setSettings] = useState(initialSettings);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [localChecks, setLocalChecks] = useState<{ initial: typeof initialOfferChecks; checks: OfferCheckView[] | null; stale: boolean } | null>(null);
  const refreshed = localChecks && localChecks.initial === initialOfferChecks ? localChecks : null;
  const checks = refreshed ? refreshed.checks : initialOfferChecks;
  const checksStale = Boolean(refreshed?.stale && checks);
  const checksByReply = new Map((checks ?? []).map((check) => [check.id, check]));

  async function reload(message: string, reportId?: string) {
    const [nextReplies, nextSettings] = await Promise.allSettled([
      apiFetch<BookingReply[]>("/booking-replies"),
      apiFetch<BookingReplySettings>("/booking-replies/settings")
    ]);
    if (nextReplies.status === "fulfilled") setLocalReplies({ initial: initialReplies, rows: nextReplies.value });
    if (nextSettings.status === "fulfilled") setSettings(nextSettings.value);
    const result = nextReplies.status === "rejected" || nextSettings.status === "rejected"
      ? `${message} Some inbox details could not be refreshed. Reload the page before repeating this action.`
      : message;
    if (reportId) setAnswerNotice({ id: reportId, text: result });
    else setNotice(result);
    if (initialOfferChecks !== undefined) {
      const fresh = await apiFetch<OfferCheckView[]>("/offer-check").catch(() => null);
      setLocalChecks((current) => fresh
        ? { initial: initialOfferChecks, checks: fresh.filter(({ source }) => source === "campaign"), stale: false }
        : {
            initial: initialOfferChecks,
            checks: current && current.initial === initialOfferChecks ? current.checks : initialOfferChecks ?? null,
            stale: true
          });
    }
  }

  async function sync() {
    if (!canManage) return;
    setBusy("sync");
    setNotice(null);
    try {
      const result = await apiFetch<{ checkedThreads: number; created: number; failed: number }>(
        "/booking-replies/sync",
        { method: "POST" }
      );
      await reload(bookingReplySyncNotice(result));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Reply sync failed");
    } finally {
      setBusy(null);
    }
  }

  async function updateSettings(patch: Partial<BookingReplySettings>) {
    if (!isOwner) return;
    setBusy("settings");
    setNotice(null);
    try {
      setSettings(await apiFetch<BookingReplySettings>("/booking-replies/settings", {
        method: "PATCH",
        json: patch
      }));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Settings update failed");
    } finally {
      setBusy(null);
    }
  }

  async function action(id: string, path: string, json?: unknown) {
    if (!canManage) return;
    setBusy(`${path}-${id}`);
    setAnswerNotice(null);
    setNotice(null);
    try {
      await apiFetch(`/booking-replies/${id}/${path}`, {
        method: "POST",
        ...(json ? { json } : {})
      });
      let message = "Reply updated.";
      if (path === "answer-report") {
        message = (json as { action: string }).action === "undo"
          ? "Record corrected. No messages changed." : "Recorded for this band. Nothing was sent.";
      } else if (path === "apply-terms") {
        message = BOOKING_TERMS_APPLIED_COPY;
      } else if (path === "prepare-approval") {
        message = "Reply draft is waiting in Approvals.";
      } else if (path === "prepare-confirmation") {
        message = "Booking confirmation is waiting in Approvals. BandDuder will not pitch or send from here.";
      } else if (path === "place-hold") {
        captureBandEvent("hold_created", { status: "held" });
        const date = (json as { date?: string } | undefined)?.date;
        message = date
          ? `Date held on ${new Date(`${date}T12:00:00.000Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}. Nothing was sent and no calendar was changed.`
          : "Date held. Nothing was sent and no calendar was changed.";
      }
      await reload(message, path === "answer-report" ? id : undefined);
      if (path === "answer-report" || path === "prepare-approval") router.refresh();
    } catch (error) {
      const text = error instanceof Error ? error.message : "Action failed";
      if (path === "answer-report") {
        // A write may have raced a newer message. Read once, never replay the action.
        await reload(text, id);
        router.refresh();
      } else setNotice(text);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-5">
      {notice ? (
        <div
          role="status"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] px-4 py-3 text-sm text-[var(--text-secondary)]"
        >
          {notice}
        </div>
      ) : null}

      <SurfaceCard>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-semibold text-[var(--text-primary)]">
              Tracked Gmail threads
            </h2>
            <p className="mt-1 max-w-2xl text-sm text-[var(--text-muted)]">
              BandDuder checks only campaign threads it created. It does not search or
              display your general inbox. Each reply below says where it came from and links to the original when one exists.
            </p>
          </div>
          <button
            type="button"
            className="sb-btn-primary"
            disabled={!canManage || busy !== null || !settings.syncEnabled}
            onClick={() => void sync()}
          >
            <RefreshCw className="h-4 w-4" />
            Check for replies
          </button>
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          <label htmlFor="inbox-reply-checks" className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
            <input
              id="inbox-reply-checks"
              type="checkbox"
              className="shrink-0"
              checked={settings.syncEnabled}
              disabled={!isOwner || !settings.deploymentEnabled || !settings.scopeReady || busy !== null}
              onChange={(event) =>
                void updateSettings({ syncEnabled: event.target.checked })
              }
            />
            Periodic reply checks
          </label>
          <label htmlFor="inbox-ai-analysis" className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
            <input
              id="inbox-ai-analysis"
              type="checkbox"
              className="shrink-0"
              checked={settings.aiAnalysisEnabled}
              disabled={!isOwner || busy !== null}
              onChange={(event) =>
                void updateSettings({ aiAnalysisEnabled: event.target.checked })
              }
            />
            Allow AI analysis of a selected reply
          </label>
        </div>
        {!settings.deploymentEnabled ? (
          <p className="mt-3 text-xs text-amber-300">
            Reply sync is disabled on this deployment. Manual campaign outcomes remain
            available.
          </p>
        ) : settings.reconnectRequired ? (
          <p className="mt-3 text-xs text-amber-300">
            Reconnect Google as an owner. Google signed BandDuder out, or the read-only Gmail permission is missing. Nothing was sent.
          </p>
        ) : null}
        {settings.lastSyncedAt ? (
          <p className="mt-3 text-xs text-[var(--text-muted)]">
            Last checked {new Date(settings.lastSyncedAt).toLocaleString()}
            {settings.lastSyncError ? ` · ${settings.lastSyncError}` : ""}
          </p>
        ) : null}
      </SurfaceCard>

      {checksStale ? (
        <p role="alert" className="text-sm text-amber-100">
          Offer checks could not be refreshed, so they may be out of date. Refresh Booking Inbox to try again.
        </p>
      ) : null}

      {replies.length === 0 ? (
        <EmptyState
          title="No tracked replies yet"
          description="After an approved campaign draft is sent or BandDuder sends an approved pitch, new replies will appear here."
          icon={<MailSearch className="h-6 w-6" />}
        />
      ) : (
        <div className="space-y-3">
          <BookingRecordFocus prefix="reply-" />
          {replies.map((reply) => (
            <ReplyCard
              key={`${reply.id}-${reply.analyzedAt ?? "unread"}`}
              artistId={artistId}
              artistSlug={artistSlug}
              reply={reply}
              offerCheck={checksByReply.get(reply.id) ?? null}
              canManage={canManage}
              busy={busy}
              aiEnabled={settings.aiAnalysisEnabled}
              answerNotice={answerNotice?.id === reply.id ? answerNotice.text : null}
              onAction={action}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function focusAnswerResult(node: HTMLParagraphElement | null) {
  node?.focus({ preventScroll: true });
  node?.scrollIntoView({ block: "nearest" });
}

function ReplyCard({
  artistId,
  artistSlug = null,
  reply,
  offerCheck,
  canManage,
  busy,
  aiEnabled,
  answerNotice,
  onAction
}: {
  artistId: string | null;
  artistSlug?: string | null;
  reply: BookingReply;
  offerCheck: OfferCheckView | null;
  canManage: boolean;
  busy: string | null;
  aiEnabled: boolean;
  answerNotice: string | null;
  onAction: (id: string, path: string, json?: unknown) => Promise<void>;
}) {
  const [subject, setSubject] = useState(
    reply.suggestedReplySubject ??
      (reply.subject?.startsWith("Re:") ? reply.subject : `Re: ${reply.subject ?? reply.recipient.prospect.name}`)
  );
  const [body, setBody] = useState(reply.suggestedReplyBody ?? "");

  const hasOpportunity = Boolean(reply.recipient.opportunity?.id);
  const next = bookingReplyNextAction(reply);
  const reviewOnly = Boolean(reply.analyzedAt && !reply.suggestedReplyBody &&
    (reply.intent === "unknown" || reply.intent === "decline" || reply.intent === "out_of_office"));
  const provenance = replyProvenance(reply, artistSlug);
  const answer = reply.answer;
  const needsDraft = !answer || answer.state === "none";
  const hasBookingDecision = next.code === "apply_terms" || next.code === "confirm_booking";
  const controls = (
    <>
      <AskGrokBot
        artistId={artistId}
        defaultKind="negotiate"
        replyId={reply.id}
        defaultSummary={`Reply from ${reply.recipient.prospect.name}: ${reply.summary ?? reply.snippet ?? ""}`.slice(0, 2000)}
        suggested={reply.analysisMode !== "logged" && (reply.intent === "unknown" || (reply.analyzedAt != null && (reply.confidence ?? 0) < GROKBOT_LOW_CONFIDENCE))}
        disabled={!canManage}
      />
      {next.code === "apply_terms" ? (
        <button
          type="button"
          className="sb-btn-secondary mt-3"
          disabled={!canManage || busy !== null}
          onClick={() => void onAction(reply.id, "apply-terms")}
        >
          <CheckCircle2 className="h-4 w-4" />
          Apply reviewed terms
        </button>
      ) : null}
      {next.code === "confirm_booking" ? (
        <>
          <button
            type="button"
            className="sb-btn-secondary mt-3"
            disabled={!canManage || busy !== null}
            onClick={() => void onAction(reply.id, "prepare-confirmation")}
          >
            <CalendarClock className="h-4 w-4" />
            Confirm booking from this reply
          </button>
          <a className="sb-btn-secondary mt-3 w-fit" href="/booking">Open booking pipeline</a>
        </>
      ) : null}

      {needsDraft ? <div className="mt-4 grid gap-2">
        <input
          disabled={!canManage}
          aria-label="Reply subject"
          className="sb-input"
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
        />
        <textarea
          disabled={!canManage}
          aria-label="Reply body"
          className="sb-input min-h-28"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Write or paste the response you want Gmail to hold as a draft…"
        />
        <button
          type="button"
          className="sb-btn-primary w-fit"
          disabled={!canManage || !body.trim() || busy !== null}
          onClick={() => void onAction(reply.id, "prepare-approval", { subject, body })}
        >
          Preview & request approval
        </button>
      </div> : null}
    </>
  );

  return (
    <SurfaceCard id={`reply-${reply.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="wrap-anywhere font-semibold text-[var(--text-primary)]">
              {reply.recipient.prospect.name}
            </h2>
            <Badge variant={reply.processingStatus === "unread" ? "warning" : "neutral"}>
              {reviewOnly && reply.intent === "unknown" ? "Needs review" : REPLY_STATUS_LABELS[reply.intent ?? reply.processingStatus] ?? reply.intent ?? reply.processingStatus}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-[var(--text-muted)] wrap-anywhere">
            {reply.fromName ?? reply.fromEmail} · {new Date(reply.receivedAt).toLocaleString()} · {reply.recipient.campaign.name}
          </p>
          <ProvenanceBadge provenance={reply.analysisMode === "logged" && !provenance.actionHref
            ? { ...provenance, noLinkExplanation: "No original link saved" }
            : provenance} />
        </div>
        {aiEnabled && !reply.analyzedAt ? (
          <button
            type="button"
            className="sb-btn-secondary"
            disabled={!canManage || busy !== null}
            onClick={() => void onAction(reply.id, "analyze")}
          >
            <Sparkles className="h-4 w-4" />
            Analyze reply
          </button>
        ) : null}
      </div>

      {reply.analysisMode !== "logged" || !reply.summary ? (
        <p className="mt-4 rounded-lg bg-[var(--surface-0)] p-3 text-sm text-[var(--text-secondary)] wrap-anywhere">
          {reply.snippet ?? "Open the tracked thread in Gmail to read the complete message."}
        </p>
      ) : null}

      {answer ? (
        <div className="mt-3 space-y-2 text-sm wrap-anywhere" data-testid="answer-status">
          {answer.next ? <p className="font-semibold">{answer.next}</p> : null}
          {answer.state === "waiting" ? <a href="/approvals" className="sb-btn-secondary inline-flex min-h-11">Open Approvals</a> : null}
          {answer.last ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-0)] px-3 py-2">
              <p className="text-[var(--text-secondary)]">
                {answer.followUps ? "Follow-up" : "Answer"} reported · {answer.last.channel === "other" ? "other channel" : answer.last.channel}
                <br /><time suppressHydrationWarning dateTime={answer.last.at}>{new Date(answer.last.at).toLocaleString("en-US", {
                  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"
                })}</time>
              </p>
              {canManage && answer.canUndo ? <button type="button" className="sb-btn-secondary min-h-11" disabled={busy !== null}
                onClick={() => void onAction(reply.id, "answer-report", { action: "undo", version: answer.version })}>
                Undo report
              </button> : null}
            </div>
          ) : null}
          {answer.report && canManage ? (
            <details key={answer.version}>
              <summary className="min-h-11 cursor-pointer content-center font-semibold text-[var(--accent)]">
                {answer.report === "follow_up" ? "I already followed up" : "I already answered"}
              </summary>
              <p className="mb-2 mt-2 text-[var(--text-secondary)]">How did you reply? Choose one to record it for the band. Nothing will be sent.</p>
              <div className="grid grid-cols-2 gap-2">
                {(["email", "phone", "text", "other"] as const).map(channel => (
                  <button key={channel} type="button" className="sb-btn-secondary min-h-11" disabled={busy !== null}
                    onClick={() => void onAction(reply.id, "answer-report", { action: answer.report, channel, version: answer.version })}>
                    {{ email: "Email", phone: "Phone", text: "Text", other: "Other" }[channel]}
                  </button>
                ))}
              </div>
            </details>
          ) : null}
          {answerNotice ? <p ref={focusAnswerResult} tabIndex={-1} role="status" className="scroll-my-24 rounded-lg p-1">{answerNotice}</p> : null}
        </div>
      ) : null}

      {offerCheck ? <OfferCheckCard key={offerCheck.version} check={offerCheck} artistId={artistId} canManage={canManage} /> : null}

      <ReplyReadFacts
        reply={{ ...reply, contactName: reply.recipient.contact?.fullName ?? null }}
        id={reply.id}
        canHold={canManage && hasOpportunity}
        busy={busy}
        onHold={(date, expiresOn) => void onAction(reply.id, "place-hold", { date, expiresOn })}
      />

      {needsDraft || hasBookingDecision ? <p className="mt-3 text-sm font-medium text-[var(--text-primary)]" data-testid={`booking-reply-next-${reply.id}`}>
        Next: {next.nextAction}
      </p> : null}
      {reviewOnly ? (
        <details className="mt-3">
          <summary className="min-h-11 cursor-pointer content-center text-sm font-medium">{needsDraft ? "More options and reply draft" : "More options"}</summary>
          {controls}
        </details>
      ) : controls}
    </SurfaceCard>
  );
}

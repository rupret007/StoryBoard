"use client";

import {
  applyFirstRunPressKitReview, asksWhatFirst, BOOKING_SETUP_HREF, firstRunChoices, PITCH_DRAFT_SAFETY_COPY, type SetupStatus
} from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";

type Scope = { operatorId: string; artistId: string };
type FirstRunStatus = SetupStatus & { operatorId: string; role: string };
const changeEvent = "storyboard-first-run";

function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  window.addEventListener(changeEvent, update);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener(changeEvent, update);
  };
}

function useFirstRunFlag(scope: Scope, flag: "press-kit-reviewed" | "dismissed") {
  const key = `storyboard:first-run:${encodeURIComponent(scope.operatorId)}:${encodeURIComponent(scope.artistId)}:${flag}`;
  const marked = useSyncExternalStore(subscribe, () => {
    try {
      return window.localStorage.getItem(key) === "true";
    } catch {
      return false;
    }
  }, () => null);
  function mark() {
    try {
      window.localStorage.setItem(key, "true");
      window.dispatchEvent(new Event(changeEvent));
      return true;
    } catch {
      return false;
    }
  }
  return [marked, mark] as const;
}

function ChoiceLinks({ status, details }: { status: SetupStatus; details: boolean }) {
  return (
    <ul className="mt-3 space-y-2">
      {firstRunChoices(status).map((choice) => (
        <li key={choice.id}>
          <Link href={choice.href} className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-[var(--control-border)] bg-[var(--surface-1)] px-3 py-2 hover:bg-[var(--surface-2)]">
            <span className="min-w-0">
              <span className="block font-semibold">{choice.title}</span>
              {details ? <span className="mt-1 block text-sm text-[var(--text-secondary)]">{choice.detail}</span> : null}
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

const QUESTION = "What do you want to do first?";

/** Home's question for a band that has not started a show, a pitch or a post. */
export function GetStartedCard({ status }: { status: FirstRunStatus }) {
  const [dismissed, dismiss] = useFirstRunFlag(status, "dismissed");
  const [storageError, setStorageError] = useState(false);
  if (dismissed !== false || !asksWhatFirst(status, status.role)) return null;

  return (
    <SurfaceCard padding="sm" className="border-[var(--accent)]/50 bg-[var(--accent-muted)]">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{QUESTION}</h2>
        <button className="inline-flex min-h-11 min-w-11 items-center justify-center text-sm underline" type="button" onClick={() => setStorageError(!dismiss())}>Dismiss</button>
      </div>
      <ChoiceLinks status={status} details={false} />
      {storageError ? <p role="status" className="mt-2 text-sm">This browser could not save your dismissal.</p> : null}
    </SurfaceCard>
  );
}

export function SetupChoices({ status }: { status: FirstRunStatus }) {
  const canStart = status.role === "owner" || status.role === "member";
  return (
    <SurfaceCard>
      <h2 className="text-lg font-semibold">{QUESTION}</h2>
      {canStart ? <>
        <ChoiceLinks status={status} details />
        <p className="mt-3 text-sm text-[var(--text-secondary)]">Nothing is posted or sent until you approve it.</p>
        {status.role === "owner" ? <Link href={BOOKING_SETUP_HREF} className="mt-1 inline-flex min-h-11 items-center text-sm underline">See the booking checklist</Link> : null}
      </> : <p className="mt-2 text-sm text-[var(--text-secondary)]">You have read-only access. Ask a band owner to change your role if you want to do this work.</p>}
    </SurfaceCard>
  );
}

export function SetupChecklist({ status }: { status: FirstRunStatus }) {
  const [reviewed] = useFirstRunFlag(status, "press-kit-reviewed");
  const { completed, total, steps, nextStepId } = applyFirstRunPressKitReview(status, reviewed === true);
  const isOwner = status.role === "owner";
  const draft = steps.find((step) => step.id === "first_campaign");

  return (
    <>
      <SurfaceCard padding="sm">
        <label htmlFor="setup-progress" className="text-sm font-medium">{completed} of {total} steps complete</label>
        <progress id="setup-progress" value={completed} max={total} className="mt-2 block h-2 w-full accent-[var(--accent)]" />
      </SurfaceCard>
      {draft?.done ? <p role="status">Your first pitch is saved. <Link className="underline" href="/booking-campaigns">View pitch campaigns</Link></p> : null}
      {!isOwner ? <p>A band owner can work through this checklist.</p> : null}
      <ol className="space-y-3">
        {steps.map((step) => {
          const isNext = isOwner && !draft?.done && step.id === nextStepId;
          return (
            <li key={step.id} aria-current={isNext ? "step" : undefined}>
              <SurfaceCard className={isNext ? "border-[var(--accent)]/50 bg-[var(--accent-muted)]" : ""}>
                <h2 className="font-semibold">{step.title} <span className="text-sm font-normal">· {step.done ? "Done" : isNext ? "Next step" : "To do"}</span></h2>
                <p className="mt-1 text-sm text-[var(--text-secondary)]">{step.detail}</p>
                {isOwner && step.id === "first_campaign" && !step.done ? <p className="mt-1 text-sm">{PITCH_DRAFT_SAFETY_COPY}</p> : null}
                {isOwner && (!step.done || step.id !== "first_campaign") ? (
                  <Link className={`${isNext ? "sb-btn-primary" : "sb-btn-secondary"} mt-3 min-h-11`} href={step.href}>
                    {step.done ? "Review" : step.title}
                  </Link>
                ) : null}
              </SurfaceCard>
            </li>
          );
        })}
      </ol>
    </>
  );
}

export function PressKitReview({ scope }: { scope: Scope }) {
  const [reviewed, markReviewed] = useFirstRunFlag(scope, "press-kit-reviewed");
  const [storageError, setStorageError] = useState(false);
  return (
    <div className="space-y-2">
      {!reviewed && (
        <button type="button" className="sb-btn-primary mr-3" onClick={() => setStorageError(!markReviewed())}>Mark press kit reviewed</button>
      )}
      <Link className="sb-btn-secondary" href={BOOKING_SETUP_HREF}>Get started checklist</Link>
      {reviewed ? <p role="status">Press kit reviewed.</p> : null}
      {storageError ? <p role="status">This browser could not remember your review.</p> : null}
    </div>
  );
}

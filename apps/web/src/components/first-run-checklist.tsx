"use client";

import {
  applyFirstRunPressKitReview, getFirstRunCardStep, PITCH_DRAFT_SAFETY_COPY, type SetupStatus
} from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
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

export function GetStartedCard({ status }: { status: FirstRunStatus }) {
  const [reviewed] = useFirstRunFlag(status, "press-kit-reviewed");
  const [dismissed, dismiss] = useFirstRunFlag(status, "dismissed");
  const [storageError, setStorageError] = useState(false);
  const checklist = applyFirstRunPressKitReview(status, reviewed === true);
  const next = getFirstRunCardStep(checklist, status.role);
  if (!next || dismissed !== false) return null;

  return (
    <SurfaceCard className="border-[var(--accent)]/50 bg-[var(--accent-muted)]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="text-lg font-semibold">Get started</h2>
        <button className="inline-flex min-h-11 items-center text-sm underline" type="button" onClick={() => setStorageError(!dismiss())}>Dismiss</button>
      </div>
      <p className="mt-1 text-sm">{checklist.completed} of {checklist.total} steps complete</p>
      <p className="mt-2 text-sm text-[var(--text-secondary)]">{next.detail}</p>
      {next.id === "first_campaign" ? <p className="mt-1 text-sm">{PITCH_DRAFT_SAFETY_COPY}</p> : null}
      <Link href={next.href} className="sb-btn-primary mt-3 min-h-11">{next.title}</Link>
      {storageError ? <p role="status" className="mt-2 text-sm">This browser could not save your dismissal.</p> : null}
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
      <Link className="sb-btn-secondary" href="/setup">Get started checklist</Link>
      {reviewed ? <p role="status">Press kit reviewed.</p> : null}
      {storageError ? <p role="status">This browser could not remember your review.</p> : null}
    </div>
  );
}

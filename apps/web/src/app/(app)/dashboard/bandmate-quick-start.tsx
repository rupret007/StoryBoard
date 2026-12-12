"use client";

import { SurfaceCard } from "@storyboard/ui";
import { OPEN_COMMAND_PALETTE_EVENT } from "@/components/mobile/command-palette-items";
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";

export const BANDMATE_QUICK_START_STORAGE_KEY = "storyboard:bandmate-quick-start:dismissed";
const changeEvent = "storyboard-bandmate-quick-start";

const paths = [
  {
    href: "/booking-inbox",
    title: "Review a venue outreach draft",
    detail: "Booking Inbox"
  },
  {
    href: "/calendar#subscribe-calendar",
    title: "Check upcoming gigs and subscribe",
    detail: "iPhone .ics calendar"
  },
  {
    href: "/operations?tab=music",
    title: "Open a setlist in Stage Mode",
    detail: "Inline lyrics and wake lock"
  }
] as const;

function subscribe(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(changeEvent, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(changeEvent, onStoreChange);
  };
}

function readDismissed() {
  try {
    return window.localStorage.getItem(BANDMATE_QUICK_START_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function bandSwitchLabel(bands: readonly string[]): string {
  const names = bands.map((name) => name.trim()).filter((name) => name.length > 0);
  if (names.length === 2) return `Switch between ${names[0]} and ${names[1]}`;
  return "Switch bands";
}

export function BandmateQuickStart({ bands = [] }: { bands?: readonly string[] }) {
  const dismissed = useSyncExternalStore(subscribe, readDismissed, () => false);
  const [storageError, setStorageError] = useState(false);
  const switchLabel = bandSwitchLabel(bands);
  if (dismissed) return null;

  function dismiss() {
    try {
      window.localStorage.setItem(BANDMATE_QUICK_START_STORAGE_KEY, "true");
      window.dispatchEvent(new Event(changeEvent));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }

  function openBands() {
    window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT));
  }

  return (
    <div data-testid="bandmate-quick-start" className="min-w-0">
      <SurfaceCard className="border-[var(--accent)]/50 bg-[var(--accent-muted)]">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="sb-kicker">10-second start</p>
            <h2 id="bandmate-quick-start-title" className="text-lg font-semibold">Quick Start for Bandmates</h2>
          </div>
          <button type="button" className="sb-btn-ghost min-h-11 shrink-0" aria-label="Dismiss quick start" onClick={dismiss}>Dismiss</button>
        </div>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Four things to try. Drafts stay drafts until someone approves them.
        </p>
        <ol className="mt-3 grid min-w-0 gap-2 sm:grid-cols-2">
          {paths.map((path) => (
            <li key={path.href} className="min-w-0">
              <Link href={path.href} className="sb-btn-secondary h-auto min-h-11 w-full whitespace-normal text-left">
                <span className="min-w-0">
                  <span className="block">{path.title}</span>
                  <span className="block text-xs font-normal text-[var(--text-muted)]">{path.detail}</span>
                </span>
              </Link>
            </li>
          ))}
          <li className="min-w-0">
            <button type="button" className="sb-btn-secondary h-auto min-h-11 w-full whitespace-normal text-left" onClick={openBands}>
              <span className="min-w-0">
                <span className="block [overflow-wrap:anywhere]">{switchLabel}</span>
                <span className="block text-xs font-normal text-[var(--text-muted)]">Open the band list</span>
              </span>
            </button>
          </li>
        </ol>
        {storageError ? <p role="status" className="mt-2 text-sm">This browser could not save your dismissal.</p> : null}
      </SurfaceCard>
    </div>
  );
}

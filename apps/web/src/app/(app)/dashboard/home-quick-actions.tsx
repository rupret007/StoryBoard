"use client";

import Link from "next/link";
import { useRef } from "react";
import { CONTROLLED_AUTOMATION_HREF } from "@/components/controlled-automation-card";

const card = "flex min-h-11 min-w-0 items-center rounded-lg px-2 py-2 text-left text-sm font-medium underline decoration-[var(--control-border)] underline-offset-4 hover:bg-[var(--surface-2)]";

export function HomeQuickActions({ canManage, isOwner }: { canManage: boolean; isOwner: boolean }) {
  const chooser = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <nav aria-label="Quick actions" className="grid grid-cols-2 gap-2 border-y border-[var(--border-strong)] py-2 lg:grid-cols-4">
      <Link className={card} href="/social?tab=week">
        {canManage ? "Start Social Campaign" : "View Social Plan"}
      </Link>
      <Link className={card} href="/booking?tab=venues">
        Find City Venues &amp; Promoters
      </Link>
      <button ref={trigger} className={card} type="button" aria-haspopup="dialog" onClick={() => chooser.current?.showModal()}>
        Check Email &amp; Social Replies
      </button>
      {!canManage ? (
        <Link className={card} href="/setlists" prefetch={false}>
          View Setlists
        </Link>
      ) : (
      <Link className={card} href={isOwner ? CONTROLLED_AUTOMATION_HREF : "#home-automation"}>
        {isOwner ? "Adjust Automation Level" : "View Automation"}
      </Link>
      )}
      <dialog ref={chooser} aria-labelledby="check-replies" onClose={() => trigger.current?.focus()}
        className="m-auto w-80 max-w-[calc(100%-2rem)] rounded-xl bg-[var(--surface-1)] p-4 text-[var(--text-primary)] backdrop:bg-[var(--surface-2)]/80">
        <h2 id="check-replies" className="text-lg font-semibold">Check replies</h2>
        <div className="mt-3 grid gap-2">
          <Link className="sb-btn-secondary min-h-11" href="/booking?tab=replies" onClick={() => chooser.current?.close()}>Booking email</Link>
          <Link className="sb-btn-secondary min-h-11" href="/social?tab=inbox" onClick={() => chooser.current?.close()}>Social comments and messages</Link>
          <button className="sb-btn-secondary min-h-11" type="button" onClick={() => chooser.current?.close()}>Close</button>
        </div>
      </dialog>
    </nav>
  );
}

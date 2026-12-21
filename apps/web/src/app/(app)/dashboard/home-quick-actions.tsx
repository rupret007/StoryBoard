"use client";

import { MapPin, Megaphone, MessagesSquare, SlidersHorizontal, ListMusic } from "lucide-react";
import Link from "next/link";
import { useRef } from "react";
import { CONTROLLED_AUTOMATION_HREF } from "@/components/controlled-automation-card";

const card = "rounded-xl border border-[var(--border)] bg-[var(--surface-1)] hover:border-[var(--border-strong)] flex min-h-20 min-w-0 flex-col items-start justify-center gap-1 p-3 text-left text-sm font-semibold focus-visible:outline-2 focus-visible:outline-[var(--accent)]";
const icon = "size-5 text-[var(--accent)]";

export function HomeQuickActions({ canManage, isOwner }: { canManage: boolean; isOwner: boolean }) {
  const chooser = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <nav aria-label="Quick actions" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Link className={card} href="/social?tab=week">
        <Megaphone className={icon} aria-hidden />{canManage ? "Start Social Campaign" : "View Social Plan"}
      </Link>
      <Link className={card} href="/booking?tab=venues">
        <MapPin className={icon} aria-hidden />Find City Venues &amp; Promoters
      </Link>
      <button ref={trigger} className={card} type="button" aria-haspopup="dialog" onClick={() => chooser.current?.showModal()}>
        <MessagesSquare className={icon} aria-hidden />Check Email &amp; Social Replies
      </button>
      {!canManage ? (
        <Link className={card} href="/setlists" prefetch={false}>
          <ListMusic className={icon} aria-hidden />View Setlists
        </Link>
      ) : (
      <Link className={card} href={isOwner ? CONTROLLED_AUTOMATION_HREF : "#home-automation"}>
        <SlidersHorizontal className={icon} aria-hidden />{isOwner ? "Adjust Automation Level" : "View Automation"}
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

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu, Search, ShieldCheck, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { PRIMARY_NAV, approvalCountBadgeText, menuGroups, navPathActive, primaryNavActive } from "@storyboard/shared";
import { BandDuderLogo } from "@/components/brand/BandDuderLogo";
import { primaryIcons } from "@/components/band-tab-bar";
import { isPaletteShortcut, OPEN_COMMAND_PALETTE_EVENT } from "@/components/mobile/command-palette-items";
import { BandSwitcher, OperatorSession } from "@/components/operator-session";
import type { ApprovalLifecycleCounts } from "@/lib/types";

type SidebarProps = {
  approvalAttention: ApprovalLifecycleCounts | null;
  operatorEmail?: string;
  memberships: { artistId: string; artistName: string }[];
  currentArtistId: string | null;
  showTeamLink?: boolean;
};

function attentionTone(counts: ApprovalLifecycleCounts | null) {
  if (!counts) return "border-slate-500/30 bg-slate-500/10 text-slate-300";
  if (counts.needsReconciliation > 0) return "border-red-500/30 bg-red-500/15 text-red-200";
  if (counts.readyToExecute > 0) return "border-cyan-500/30 bg-cyan-500/15 text-cyan-100";
  return "border-amber-500/30 bg-amber-500/15 text-amber-200";
}

function attentionLabel(counts: ApprovalLifecycleCounts | null) {
  if (!counts) return "Approval status unavailable";
  if (counts.attentionTotal === 0) return "No approval work needs attention";
  return `${counts.attentionTotal} approval item${counts.attentionTotal === 1 ? "" : "s"} need attention: ${counts.needsReconciliation} to check, ${counts.pendingDecision} to review, ${counts.readyToExecute} ready to carry out`;
}

function navItemClass(active: boolean) {
  return [
    "flex min-h-11 items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
    active
      ? "bg-[var(--accent-muted)] text-[var(--accent)]"
      : "text-[var(--text-secondary)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
  ].join(" ");
}

function SearchButton({ onOpen }: { onOpen?: () => void }) {
  return (
    <button type="button" className="sb-btn-secondary w-full" aria-keyshortcuts="Control+K Meta+K"
      data-testid="command-palette-trigger" onClick={() => {
        onOpen?.();
        window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT));
      }}>
      <Search className="h-4 w-4" aria-hidden />
      <span className="flex-1 text-left">Search</span>
      <kbd className="text-xs text-[var(--text-muted)]">⌘ K</kbd>
    </button>
  );
}

function HeaderActions({ approvalAttention, operatorEmail, showTeamLink }: SidebarProps) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const dialogId = useId();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const headerBadge = approvalCountBadgeText(approvalAttention);
  const label = attentionLabel(approvalAttention);
  const close = () => dialogRef.current?.close();

  useEffect(() => {
    if (!open) return;
    const breakpoint = window.matchMedia("(min-width: 64rem)");
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const resize = () => {
      dialogRef.current?.close();
      document.getElementById("main")?.focus({ preventScroll: true });
    };
    breakpoint.addEventListener("change", resize);
    return () => {
      document.body.style.overflow = previous;
      breakpoint.removeEventListener("change", resize);
    };
  }, [open]);

  return (
    <>
      <Link href="/approvals" aria-label={`Approvals: ${label}`} title={label}
        aria-current={pathname === "/approvals" ? "page" : undefined}
        className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-semibold lg:flex-1 ${approvalAttention?.attentionTotal === 0 ? "border-[var(--border)] bg-[var(--surface-1)] text-[var(--text-secondary)]" : attentionTone(approvalAttention)}`}>
        <ShieldCheck className="h-4 w-4" aria-hidden />
        {approvalAttention && <span className="hidden lg:inline">Approvals</span>}
        <span data-testid="approval-count-badge" className="tabular-nums">{headerBadge}</span>
      </Link>
      <button type="button" aria-label="Menu" aria-haspopup="dialog" aria-expanded={open} aria-controls={dialogId}
        className="sb-btn-secondary min-h-11 min-w-11 shrink-0 px-3" onClick={(event) => {
          event.currentTarget.focus();
          dialogRef.current?.showModal();
          closeButtonRef.current?.focus();
          setOpen(true);
        }}>
        <Menu className="h-5 w-5" aria-hidden />
        <span className="hidden lg:inline">Menu</span>
      </button>
      <dialog ref={dialogRef} id={dialogId} aria-modal="true" aria-labelledby={titleId}
        className="not-open:hidden fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-hidden bg-transparent text-[var(--text-primary)] backdrop:bg-black/65"
        onClick={(event) => { if (event.target === event.currentTarget) close(); }}
        onKeyDown={(event) => { if (isPaletteShortcut(event)) close(); }}
        onClose={() => setOpen(false)}>
        <div className="flex h-full w-[min(88vw,340px)] flex-col gap-3 bg-[var(--surface-1)] p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] shadow-2xl">
          <div className="flex items-center justify-between">
            <h2 id={titleId} className="text-lg font-semibold">Menu</h2>
            <button ref={closeButtonRef} type="button" aria-label="Close menu" className="sb-btn-ghost min-w-11" onClick={close}>
              <X className="h-5 w-5" aria-hidden />
            </button>
          </div>
          {open && <>
            <SearchButton onOpen={close} />
            <nav aria-label="Band tools" className="min-h-0 flex-1 space-y-4 overflow-y-auto">
              {menuGroups(showTeamLink).map((group) => (
                <section key={group.label}>
                  <h3 className="sb-kicker px-3 py-1">{group.label}</h3>
                  {group.links.map(({ href, label }) => {
                    const active = navPathActive(href, pathname, window.location.search);
                    return <Link key={href} href={href} className={navItemClass(active)}
                      aria-current={active ? "page" : undefined} onClick={close}>{label}</Link>;
                  })}
                </section>
              ))}
            </nav>
            {operatorEmail && <OperatorSession email={operatorEmail} />}
          </>}
        </div>
      </dialog>
    </>
  );
}

function BandTitle({ memberships, currentArtistId }: SidebarProps) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <BandDuderLogo compact className="h-8 w-8 shrink-0 rounded-lg" />
      <BandSwitcher memberships={memberships} currentArtistId={currentArtistId} />
    </div>
  );
}

export function AppSidebar(props: SidebarProps) {
  const pathname = usePathname();
  return (
    <aside className="sticky top-0 hidden h-screen w-[260px] shrink-0 flex-col gap-4 overflow-y-auto border-r border-[var(--border)] bg-[var(--surface-1)] p-4 lg:flex">
      <div><BandTitle {...props} /></div>
      <div className="flex items-center gap-2"><HeaderActions {...props} /></div>
      <SearchButton />
      <nav aria-label="Main" data-testid="desktop-nav" className="space-y-1 border-t border-[var(--border)] pt-4">
        {PRIMARY_NAV.map(({ href, label }) => {
          const Icon = primaryIcons[href];
          const active = primaryNavActive(href, pathname);
          return (
            <Link key={href} href={href} aria-current={active ? "page" : undefined} className={navItemClass(active)}>
              <Icon className="h-5 w-5" aria-hidden />{label}
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}

export function MobileAppNav(props: SidebarProps) {
  return (
    <header className="sticky top-0 z-20 flex min-h-16 min-w-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--canvas)]/95 px-4 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] backdrop-blur lg:hidden">
      <BandTitle {...props} />
      <HeaderActions {...props} />
    </header>
  );
}

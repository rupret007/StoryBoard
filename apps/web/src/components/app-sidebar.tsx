"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Bell,
  BookOpen,
  BookUser,
  Wallet,
  Bot,
  BrainCircuit,
  Building2,
  CalendarDays,
  CalendarRange,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Ellipsis,
  FolderOpen,
  ListChecks,
  LayoutDashboard,
  ListMusic,
  ListTodo,
  MailSearch,
  Megaphone,
  MapPinned,
  Music,
  Menu,
  Search,
  ShieldCheck,
  SquareKanban,
  Terminal,
  UserCog,
  Users,
  X
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import {
  APP_NAV_LABELS,
  DUDER_LABELS,
  approvalCountBadgeText,
  mobileNavClusterActive,
  mobileNavClusterRows,
  mobileNavRootRows,
  navPathActive,
  type AppNavLink,
  type MobileNavScreen
} from "@storyboard/shared";
import { BandDuderLogo } from "@/components/brand/BandDuderLogo";
import { DuderAvatar } from "@/components/brand/DuderAvatar";
import { OPEN_ASK_MANAGER_EVENT } from "@/components/mobile/command-palette-items";
import { BandSwitcher, OperatorSession } from "@/components/operator-session";
import type { ApprovalLifecycleCounts } from "@/lib/types";

const chromeIconButtonClass = "inline-flex h-11 w-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-[var(--control-border)] bg-[var(--surface-2)] text-[var(--text-primary)]";

function dispatchChrome(name: "storyboard:open-command-palette" | "storyboard:open-approval-preview" | "storyboard:open-command") {
  window.dispatchEvent(new Event(name));
}

const navIcons: Record<string, ComponentType<{ className?: string }>> = {
  "/dashboard": LayoutDashboard,
  "/setup": ListChecks,
  "/band": BookUser,
  "/manager": BrainCircuit,
  "/show-day": Music,
  "/operations?tab=music": ListMusic,
  "/grok-bot": Bot,
  "/operations": CalendarRange,
  "/calendar": CalendarDays,
  "/rehearsals": CalendarRange,
  "/venues": Building2,
  "/contacts": Users,
  "/fans": Users,
  "/assets": FolderOpen,
  "/money": Wallet,
  "/booking": SquareKanban,
  "/booking-loop": ListChecks,
  "/prospects": Compass,
  "/market-sprints": MapPinned,
  "/booking-campaigns": CalendarRange,
  "/booking-inbox": MailSearch,
  "/tasks": ListTodo,
  "/social": Megaphone,
  "/approvals": ShieldCheck,
  "/summary": CalendarRange,
  "/notifications": Bell,
  "/activity": Activity,
  "/team": UserCog,
  "/help/glossary": BookOpen
};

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

function NavIcon({ href }: { href: string }) {
  const Icon = navIcons[href] ?? SquareKanban;
  return <Icon className="h-4 w-4 shrink-0 opacity-80" aria-hidden />;
}

function ApprovalCountBadge({
  approvalAttention
}: {
  approvalAttention: ApprovalLifecycleCounts | null;
}) {
  return (
    <span
      data-testid="approval-count-badge"
      className={`whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-semibold ${attentionTone(approvalAttention)}`}
      aria-label={attentionLabel(approvalAttention)}
      title={attentionLabel(approvalAttention)}
    >
      {approvalCountBadgeText(approvalAttention)}
    </span>
  );
}

function NavLinkRow({
  href,
  label,
  pathname,
  approvalAttention,
  onNavigate
}: {
  href: string;
  label: string;
  pathname: string | null;
  approvalAttention: ApprovalLifecycleCounts | null;
  onNavigate?: () => void;
}) {
  const active = navPathActive(href, pathname);
  const showApprovalBadge = href === "/approvals" && (!approvalAttention || approvalAttention.attentionTotal > 0);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      {...(onNavigate ? { onClick: onNavigate } : {})}
      className={navItemClass(active)}
    >
      <NavIcon href={href} />
      <span className="flex-1 truncate">{label}</span>
      {showApprovalBadge ? <ApprovalCountBadge approvalAttention={approvalAttention} /> : null}
    </Link>
  );
}

function AskNavButton({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <button
      type="button"
      data-testid="nav-ask-manager"
      className={`w-full ${navItemClass(false)}`}
      onClick={() => {
        onNavigate?.();
        window.dispatchEvent(new Event(OPEN_ASK_MANAGER_EVENT));
      }}
    >
      <DuderAvatar size="sm" className="h-8 w-8 shrink-0 rounded-full" />
      <span className="flex-1 truncate text-left">{DUDER_LABELS.ask}</span>
    </button>
  );
}

function ClusterLinks({ label, defaultOpen, children }: { label: string; defaultOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const linksId = useId();

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={linksId}
        className={`w-full ${navItemClass(defaultOpen)}`}
        onClick={() => setOpen(!open)}
      >
        <ChevronDown className={`h-4 w-4 shrink-0 opacity-80 ${open ? "" : "-rotate-90"}`} aria-hidden />
        <span className="flex-1 truncate text-left">{label}</span>
      </button>
      <div id={linksId} hidden={!open} className="space-y-0.5 pl-2">
        {open ? children : null}
      </div>
    </div>
  );
}

function NavigationLinks({
  approvalAttention,
  showTeamLink,
  onNavigate,
  variant = "desktop",
  screen = "root",
  onOpenCluster
}: {
  approvalAttention: ApprovalLifecycleCounts | null;
  showTeamLink?: boolean;
  onNavigate?: () => void;
  variant?: "desktop" | "mobile";
  screen?: MobileNavScreen;
  onOpenCluster?: (screen: Exclude<MobileNavScreen, "root">) => void;
}) {
  const pathname = usePathname();
  const renderLink = ({ href, label }: AppNavLink) => (
    <NavLinkRow
      key={href}
      href={href}
      label={label}
      pathname={pathname}
      approvalAttention={approvalAttention}
      {...(onNavigate ? { onNavigate } : {})}
    />
  );

  if (variant === "mobile" && (screen === "booking" || screen === "shows")) {
    const label = screen === "booking" ? "Booking" : "Shows";
    return (
      <nav className="space-y-0.5" aria-label={label} data-testid={screen === "booking" ? "mobile-nav-booking-rows" : "mobile-nav-shows-rows"}>
        {mobileNavClusterRows(screen).map(renderLink)}
      </nav>
    );
  }

  if (variant === "mobile" && screen === "root") {
    return (
      <nav className="space-y-0.5" aria-label="Main" data-testid="mobile-nav-root-rows">
        {mobileNavRootRows().map((item) => {
          if (item.kind === "cluster") {
            const active = mobileNavClusterActive(item.id, pathname, Boolean(showTeamLink));
            const Icon = item.id === "booking" ? SquareKanban : item.id === "shows" ? Music : Ellipsis;
            return (
              <button
                key={item.id}
                type="button"
                data-nav-cluster={item.id}
                className={`w-full ${navItemClass(active)}`}
                onClick={() => onOpenCluster?.(item.id)}
              >
                <Icon className="h-4 w-4 shrink-0 opacity-80" aria-hidden />
                <span className="flex-1 truncate text-left">{item.label}</span>
                <ChevronRight className="h-4 w-4 shrink-0 opacity-70" aria-hidden />
              </button>
            );
          }
          return renderLink(item);
        })}
      </nav>
    );
  }

  if (variant === "mobile") {
    return (
      <nav className="space-y-0.5" aria-label="More" data-testid="mobile-nav-more-rows">
        <AskNavButton {...(onNavigate ? { onNavigate } : {})} />
        {mobileNavClusterRows("more", showTeamLink).map(renderLink)}
      </nav>
    );
  }

  return (
    <nav className="space-y-0.5" aria-label="Main" data-testid="desktop-nav">
      {mobileNavRootRows().map((item) => {
        if (item.kind === "link") return renderLink(item);
        const links = mobileNavClusterRows(item.id, showTeamLink).filter((link) => link.href !== "/help/glossary");
        return (
          <ClusterLinks
            key={`${item.id}:${pathname}`}
            label={item.label}
            defaultOpen={links.some((link) => navPathActive(link.href, pathname))}
          >
            {item.id === "more" ? <AskNavButton {...(onNavigate ? { onNavigate } : {})} /> : null}
            {links.map(renderLink)}
          </ClusterLinks>
        );
      })}
    </nav>
  );
}

function ApprovalAttentionSummary({ approvalAttention, onNavigate }: { approvalAttention: ApprovalLifecycleCounts | null; onNavigate?: () => void }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-0)] px-3 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">Approvals</p>
      {!approvalAttention ? (
        <p className="mt-1 text-sm font-semibold text-slate-300">Status unavailable</p>
      ) : approvalAttention.attentionTotal === 0 ? (
        <p className="mt-1 text-sm text-[var(--text-secondary)]">No approval work needs attention.</p>
      ) : (
        <dl className="mt-2 grid grid-cols-3 gap-1 text-center">
          <div className="rounded-md bg-red-500/10 px-1 py-1.5"><dt className="text-[11px] uppercase tracking-wide text-red-200/75">Check</dt><dd className="mt-0.5 font-mono text-sm font-semibold text-red-200">{approvalAttention.needsReconciliation}</dd></div>
          <div className="rounded-md bg-amber-500/10 px-1 py-1.5"><dt className="text-[11px] uppercase tracking-wide text-amber-200/75">Review</dt><dd className="mt-0.5 font-mono text-sm font-semibold text-amber-200">{approvalAttention.pendingDecision}</dd></div>
          <div className="rounded-md bg-cyan-500/10 px-1 py-1.5"><dt className="text-[11px] uppercase tracking-wide text-cyan-100/75">Ready</dt><dd className="mt-0.5 font-mono text-sm font-semibold text-cyan-100">{approvalAttention.readyToExecute}</dd></div>
        </dl>
      )}
      <Link href="/approvals" {...(onNavigate ? { onClick: onNavigate } : {})} className="mt-2 inline-flex min-h-11 items-center text-xs font-medium text-[var(--accent)] hover:text-[var(--accent-hover)]">
        Open Approvals
      </Link>
    </div>
  );
}

export function AppSidebar({ approvalAttention, operatorEmail, memberships, currentArtistId, showTeamLink }: SidebarProps) {
  const bandName = memberships.find((band) => band.artistId === currentArtistId)?.artistName ?? memberships[0]?.artistName ?? "Choose a band";
  const pathname = usePathname();
  return (
    <aside className="sticky top-0 hidden h-screen w-[260px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface-1)] lg:flex">
      <div className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-6">
        <BandDuderLogo compact className="h-9 w-9 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold tracking-tight text-[var(--text-primary)]">BandDuder</p><p className="truncate text-xs text-[var(--text-muted)]" title={bandName}>{bandName}</p></div>
        <button type="button" className={chromeIconButtonClass} aria-label="Open command" data-testid="command-box-trigger" onClick={() => dispatchChrome("storyboard:open-command")}>
          <Terminal className="h-5 w-5" aria-hidden />
        </button>
        <button type="button" className={chromeIconButtonClass} aria-label="Jump to a page" aria-keyshortcuts="Control+K Meta+K" data-testid="command-palette-trigger" onClick={() => dispatchChrome("storyboard:open-command-palette")}>
          <Search className="h-5 w-5" aria-hidden />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-3"><NavigationLinks approvalAttention={approvalAttention} {...(showTeamLink ? { showTeamLink: true } : {})} /></div>
      {operatorEmail ? <OperatorSession email={operatorEmail} memberships={memberships} currentArtistId={currentArtistId} /> : null}
      <footer className="space-y-2 border-t border-[var(--border)] p-4">
        <ApprovalAttentionSummary approvalAttention={approvalAttention} />
        <NavLinkRow href="/help/glossary" label={APP_NAV_LABELS["/help/glossary"]} pathname={pathname} approvalAttention={approvalAttention} />
      </footer>
    </aside>
  );
}

export function MobileAppNav({ approvalAttention, operatorEmail, memberships, currentArtistId, showTeamLink }: SidebarProps) {
  const bandName = memberships.find((band) => band.artistId === currentArtistId)?.artistName ?? memberships[0]?.artistName ?? "Choose a band";
  const [open, setOpen] = useState(false);
  const [navScreen, setNavScreen] = useState<MobileNavScreen>("root");
  const dialogId = useId();
  const dialogTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const previousCluster = useRef<Exclude<MobileNavScreen, "root"> | null>(null);
  const mobileLabel = attentionLabel(approvalAttention);
  const headerBadge = approvalCountBadgeText(approvalAttention);

  useEffect(() => {
    const openMore = () => {
      setNavScreen("more");
      dialogRef.current?.showModal();
      setOpen(true);
    };
    window.addEventListener("storyboard:open-more", openMore);
    return () => window.removeEventListener("storyboard:open-more", openMore);
  }, []);

  useEffect(() => {
    const desktopViewport = window.matchMedia("(min-width: 1024px)");
    const closeAtDesktopBreakpoint = () => {
      const dialog = dialogRef.current;
      if (desktopViewport.matches && dialog?.open) {
        dialog.close();
        document.getElementById("main")?.focus({ preventScroll: true });
      }
    };

    closeAtDesktopBreakpoint();
    desktopViewport.addEventListener("change", closeAtDesktopBreakpoint);
    return () => desktopViewport.removeEventListener("change", closeAtDesktopBreakpoint);
  }, []);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (navScreen !== "root") {
      backButtonRef.current?.focus();
    } else if (previousCluster.current) {
      dialogRef.current?.querySelector<HTMLButtonElement>(`[data-nav-cluster="${previousCluster.current}"]`)?.focus();
      previousCluster.current = null;
    }
  }, [open, navScreen]);

  return (
    <>
      <header className="sticky top-0 z-20 mt-5 flex min-h-16 min-w-0 flex-col gap-2 overflow-x-hidden border-b border-[var(--border)] bg-[var(--canvas)]/95 px-4 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] backdrop-blur sm:mx-2 sm:mt-8 md:mx-6 lg:hidden">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 pr-3">
            <BandDuderLogo compact className="h-8 w-8 shrink-0 rounded-lg" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[var(--text-primary)]">BandDuder</p>
              <p className="truncate text-xs text-[var(--text-muted)]" title={bandName}>{bandName}</p>
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          <Link href="/approvals" aria-label={`Approvals: ${mobileLabel}`} title={mobileLabel} className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-semibold ${approvalAttention?.attentionTotal === 0 ? "border-[var(--border)] bg-[var(--surface-1)] text-[var(--text-muted)]" : attentionTone(approvalAttention)}`}>
            <ShieldCheck className="h-4 w-4" aria-hidden />
            <span data-testid="approval-count-badge" className="whitespace-nowrap">{headerBadge}</span>
          </Link>
          <button type="button" aria-label="Open navigation" aria-haspopup="dialog" aria-expanded={open} aria-controls={dialogId} className="sb-btn-secondary min-h-11 min-w-11 px-3" onClick={(event) => {
            event.currentTarget.focus();
            dialogRef.current?.showModal();
            closeButtonRef.current?.focus();
            setOpen(true);
          }}><Menu className="h-5 w-5" aria-hidden /></button>
          <button type="button" className={chromeIconButtonClass} aria-label="Jump to a page" aria-keyshortcuts="Control+K Meta+K" data-testid="command-palette-trigger" onClick={() => dispatchChrome("storyboard:open-command-palette")}>
            <Search className="h-5 w-5" aria-hidden />
          </button>
          <button type="button" className={chromeIconButtonClass} aria-label="Approval preview" data-testid="approval-preview-trigger" onClick={() => dispatchChrome("storyboard:open-approval-preview")}>
            <ListChecks className="h-5 w-5" aria-hidden />
          </button>
          </div>
        </div>
        {memberships.length > 1 ? (
          <BandSwitcher memberships={memberships} currentArtistId={currentArtistId} />
        ) : null}
      </header>
      <dialog ref={dialogRef} id={dialogId} aria-modal="true" aria-labelledby={dialogTitleId}
        className="not-open:hidden fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-hidden bg-transparent text-[var(--text-primary)] backdrop:bg-black/65"
        onClick={(event) => { if (event.target === event.currentTarget) dialogRef.current?.close(); }}
        onClose={() => { setOpen(false); setNavScreen("root"); previousCluster.current = null; }}
      >
        <div className="relative flex h-full w-[min(88vw,340px)] flex-col bg-[var(--surface-1)] p-4 shadow-2xl">
          <div className="mb-4 flex items-center justify-between gap-2">
            {navScreen === "root" ? (
              <p id={dialogTitleId} className="font-semibold">Navigation</p>
            ) : (
              <>
                <p id={dialogTitleId} className="sr-only">Navigation</p>
                <button
                  ref={backButtonRef}
                  type="button"
                  className="sb-btn-ghost min-h-11 px-2"
                  onClick={() => setNavScreen("root")}
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                  Back to main navigation
                </button>
              </>
            )}
            <button ref={closeButtonRef} type="button" aria-label="Close navigation" className="sb-btn-ghost min-h-11 min-w-11" onClick={() => dialogRef.current?.close()}><X className="h-5 w-5" aria-hidden /></button>
          </div>
          <div className="flex-1 overflow-y-auto">
            <NavigationLinks
              approvalAttention={approvalAttention}
              variant="mobile"
              screen={navScreen}
              {...(showTeamLink ? { showTeamLink: true } : {})}
              onNavigate={() => dialogRef.current?.close()}
              onOpenCluster={(nextScreen) => {
                previousCluster.current = nextScreen;
                setNavScreen(nextScreen);
              }}
            />
          </div>
          <div className="mt-3"><ApprovalAttentionSummary approvalAttention={approvalAttention} onNavigate={() => dialogRef.current?.close()} /></div>
          {open && operatorEmail ? <OperatorSession email={operatorEmail} memberships={memberships} currentArtistId={currentArtistId} showBandSwitcher={false} /> : null}
        </div>
      </dialog>
    </>
  );
}

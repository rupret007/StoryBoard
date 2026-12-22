"use client";

import { scopedApiFetch } from "@/lib/api";
import { bookingAgentReasonLabel, type BookingAgentSettings } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export function BookingAgentTabs({ tabs, activeTab, children }: {
  tabs: { id: string; label: string; href: string }[];
  activeTab: string;
  children: ReactNode;
}) {
  const [focusedTab, setFocusedTab] = useState<string | null>(null);

  function handleTabKey(event: KeyboardEvent<HTMLAnchorElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === " ") {
      event.preventDefault();
      event.currentTarget.click();
      return;
    }
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
      case "ArrowRight": next = (index + 1) % tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  }

  return <>
    <div role="tablist" aria-label="Booking agent" className="flex flex-wrap gap-2"
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTab(null); }}>
      {tabs.map(({ id, label, href }, index) => (
        <Link key={id} href={href} prefetch={false} scroll={false} role="tab" id={`agent-tab-${id}`}
          className={id === activeTab ? "sb-btn-primary" : "sb-btn-secondary"}
          aria-selected={id === activeTab} aria-controls={`agent-panel-${id}`}
          tabIndex={id === (focusedTab ?? activeTab) ? 0 : -1}
          onFocus={() => setFocusedTab(id)} onKeyDown={(event) => handleTabKey(event, index)}>
          {label}
        </Link>
      ))}
    </div>
    {/* Keep the shared agent controls mounted while the server supplies the active view. */}
    <div role="tabpanel" id={`agent-panel-${activeTab}`} aria-labelledby={`agent-tab-${activeTab}`} tabIndex={0} className="space-y-4">
      {children}
    </div>
    {tabs.filter(({ id }) => id !== activeTab).map(({ id }) => (
      <div key={id} role="tabpanel" id={`agent-panel-${id}`} aria-labelledby={`agent-tab-${id}`} hidden />
    ))}
  </>;
}

export type AgentStatus = {
  settings: Pick<BookingAgentSettings, "enabled" | "killSwitchEngaged" | "autonomyLevel" | "timeZone" | "dailySendCap">;
  realSendingEnabled: boolean; schedulerEnabled: boolean; openEscalations: number; dueFollowUps: number;
  mailboxOauthConfigured?: boolean;
  today: { pitched: number; drafted: number; approval_requested: number; sent: number; blocked: number };
};
export type ActionRow = {
  id: string; createdAt: string; kind: string; status: string; decision: string; reasons: string[];
  targetEmail: string; targetName: string | null; subject: string; body: string;
};
const autonomy = { draft_only: "Draft only", approve_each: "Approve each", auto_within_limits: "Auto within limits" };
const words = (value: string) => value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());

export function AgentControls({ artistId, isOwner, canManage, status, overview }: {
  artistId: string; isOwner: boolean; canManage: boolean; status: AgentStatus | null; overview: boolean;
}) {
  const router = useRouter();
  const [override, setOverride] = useState<{ source: AgentStatus | null; engaged: boolean }>();
  const [switchBusy, setSwitchBusy] = useState(false);
  const [runBusy, setRunBusy] = useState(false);
  const [switchFeedback, setSwitchFeedback] = useState("");
  const [runFeedback, setRunFeedback] = useState("");
  const engaged = override?.source === status ? override.engaged : status?.settings.killSwitchEngaged;
  const fetchBand = scopedApiFetch(artistId);

  async function changeSwitch(next: boolean) {
    setSwitchBusy(true);
    setSwitchFeedback("");
    try {
      const result = await fetchBand<{ engaged: boolean }>("/booking-agent/kill-switch", { method: "POST", json: { engaged: next } });
      setOverride({ source: status, engaged: result.engaged });
      setSwitchFeedback(result.engaged ? "Booking agent paused." : "Booking agent kill switch off.");
    } catch (error) {
      setSwitchFeedback(error instanceof Error ? error.message : "Could not verify the kill switch change.");
    } finally {
      router.refresh();
      setSwitchBusy(false);
    }
  }

  const ready = status?.settings.enabled === true && engaged === false && !status.realSendingEnabled;
  async function runOnce() {
    if (!isOwner || !ready || runBusy || switchBusy ||
      !window.confirm("Run the booking agent once? Email is simulated. This run can prepare drafts, request approval and create, confirm or release holds in your band calendar.")) return;
    setRunBusy(true);
    setRunFeedback("");
    try {
      const result = await fetchBand<{ skipped?: string; failedSteps?: string[]; inboxComplete?: boolean }>("/booking-agent/run", { method: "POST" });
      setRunFeedback(result.skipped ? bookingAgentReasonLabel(result.skipped) :
        result.failedSteps?.length || result.inboxComplete === false ? "Run finished with issues. See Run history for details." :
          "Run completed. See Run history for details.");
    } catch (error) {
      setRunFeedback(error instanceof Error ? error.message : "Could not verify the run. Check Run history.");
    } finally {
      router.refresh();
      setRunBusy(false);
    }
  }

  return <SurfaceCard className="space-y-3">
    <div className="sr-only">
      <p role="status">{switchFeedback}</p>
      <p role="status">{runFeedback}</p>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">{!status ? "Agent status unavailable" : !status.settings.enabled ? "Agent OFF" :
          engaged ? "Agent stopped" : `Agent enabled · ${autonomy[status.settings.autonomyLevel]}`}</h2>
        {engaged !== undefined && <p>{engaged ? "Booking agent paused" : "Booking agent kill switch off"}</p>}
      </div>
      {canManage && (engaged !== true || isOwner) && <button className={engaged ? "sb-btn-secondary" : "sb-btn-primary"}
        type="button" disabled={switchBusy} onClick={() => void changeSwitch(!engaged)}>
        {engaged ? "Disengage kill switch" : "Engage kill switch"}
      </button>}
    </div>
    <p className="text-sm leading-relaxed">
      Agent emails are simulated. When enabled, the agent can create, confirm or release holds in your band calendar.
      It can settle existing holds even during a channel pause. The booking agent has its own kill switch.
    </p>
    {overview && status && <>
      <p>Agent delivery: simulated. {status.realSendingEnabled ? "Manual run disabled by server settings." : ""} · Scheduler: {status.schedulerEnabled ? "ON" : "OFF"}</p>
      <h3 className="font-semibold">Today · {status.settings.timeZone}</h3>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Object.entries({ "First pitches evaluated": status.today.pitched, Drafted: status.today.drafted,
          "Approval requested": status.today.approval_requested, "Sent (mock) / daily cap": `${status.today.sent} / ${status.settings.dailySendCap}`,
          Blocked: status.today.blocked, "Open escalations": status.openEscalations, "Follow-ups due now": status.dueFollowUps })
          .map(([label, value]) => <div key={label}><dt>{label}</dt><dd className="text-lg font-semibold">{value}</dd></div>)}
      </dl>
    </>}
    {overview && isOwner && <button type="button" className="sb-btn-secondary" disabled={!ready || runBusy || switchBusy}
      onClick={() => void runOnce()}>{runBusy ? "Running…" : "Run once now"}</button>}
    {overview && isOwner && status?.mailboxOauthConfigured === false ? (
      <div>
        <span className="inline-flex items-center rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs font-semibold text-amber-200">Preview</span>
        <button type="button" className="sb-btn-secondary ml-2 min-h-11" disabled>Connect Gmail</button>
        <p>Credentials are not configured on this server yet.</p>
      </div>
    ) : null}
    {switchFeedback && <p aria-hidden="true">{switchFeedback}</p>}
    {runFeedback && <p aria-hidden="true">{runFeedback}</p>}
  </SurfaceCard>;
}

export function ActivityTable({ actions, timeZone }: { actions: ActionRow[]; timeZone: string }) {
  const [selected, setSelected] = useState<ActionRow | null>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const time = new Intl.DateTimeFormat("en", { timeZone, dateStyle: "medium", timeStyle: "short" });
  return <>
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Booking agent activity"><table className="w-full text-left text-sm [&_td]:p-2 [&_th]:p-2">
      <caption className="sr-only">Booking agent activity · {timeZone}</caption>
      <thead><tr>{["Time", "Kind", "Venue or prospect", "Target email", "Decision", "Status", "Reasons"].map((title) =>
        <th key={title} scope="col">{title}</th>)}</tr></thead>
      <tbody>{actions.map((row) => <tr key={row.id} className="border-t border-[var(--border)] align-top">
        <td><time dateTime={row.createdAt}>{time.format(new Date(row.createdAt))}</time></td>
        <td><button className="text-left underline" type="button" aria-label={`View ${words(row.kind)} details for ${row.targetName ?? row.targetEmail}`}
          onClick={(event) => { event.currentTarget.focus(); setSelected(row); drawer.current?.showModal(); }}>{words(row.kind)}</button></td>
        <td>{row.targetName ?? "Unavailable"}</td><td>{row.targetEmail}</td><td>{words(row.decision)}</td>
        <td>{row.status === "sent" ? "Sent (mock)" : words(row.status)}</td>
        <td>{row.reasons.map(bookingAgentReasonLabel).join(" ") || "No policy restrictions recorded."}</td>
      </tr>)}</tbody>
    </table></div>
    <dialog ref={drawer} aria-modal="true" aria-labelledby="agent-action-title" onClose={() => setSelected(null)}
      className="fixed inset-y-0 right-0 left-auto m-0 h-full max-h-none w-full max-w-xl space-y-4 overflow-y-auto bg-[var(--surface-1)] p-6 text-[var(--text-primary)] backdrop:bg-black/60">
      <form method="dialog" className="text-right"><button className="sb-btn-secondary">Close</button></form>
      <h2 className="text-lg font-semibold" id="agent-action-title">Action detail</h2>
      {selected && <>
        <p className="break-words"><strong>Subject</strong><br />{selected.subject || "No subject recorded."}</p>
        <p className="whitespace-pre-wrap break-words"><strong>Message preview</strong><br />{selected.body || "No message recorded."}</p>
        <h3 className="font-semibold">Policy reasons</h3>
        <ul className="list-disc pl-5">{selected.reasons.length ? selected.reasons.map((code) =>
          <li key={code}>{bookingAgentReasonLabel(code)}</li>) : <li>No policy restrictions recorded.</li>}</ul>
      </>}
    </dialog>
  </>;
}

const healthLabels = {
  domain_configured: "Sending domain", spf: "SPF", dkim: "DKIM", dmarc: "DMARC",
  unsubscribe: "Unsubscribe", postal_address: "Postal address"
};
type SendingHealth = {
  ready: boolean;
  checkedAt: string;
  checks: { id: keyof typeof healthLabels; status: "pass" | "warn" | "fail" | "skipped"; message: string; fix: string | null }[];
};

export function SendingHealthCard({ artistId }: { artistId: string }) {
  const [health, setHealth] = useState<SendingHealth | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(false);

  async function check() {
    setChecking(true);
    setError(false);
    setHealth(null);
    try {
      setHealth(await scopedApiFetch(artistId)<SendingHealth>("/booking-agent/sending-health", { cache: "no-store" }));
    } catch {
      setError(true);
    } finally {
      setChecking(false);
    }
  }

  return <SurfaceCard>
    <details>
      <summary className="min-h-11 cursor-pointer"><h2 className="inline text-lg font-semibold">Sending health</h2></summary>
      <button type="button" className="sb-btn-secondary min-h-11" disabled={checking} onClick={check}>Check now</button>
      <div className="mt-3 space-y-2" aria-live="polite">
        {checking && <p>Checking sending health…</p>}
        {error && <p>Sending health could not be checked. Try again.</p>}
        {health && <>
          <p>{health.ready ? "Ready" : "Needs attention"} · <time dateTime={health.checkedAt}>{new Date(health.checkedAt).toLocaleString()}</time></p>
          <ul className="space-y-2">{health.checks.map(({ id, status, message, fix }) => <li key={id}>
            <p><strong>{healthLabels[id]}</strong> · <span className="capitalize">{status}</span></p>
            <p>{message}</p>
            {fix && <p>{fix}</p>}
          </li>)}</ul>
        </>}
      </div>
    </details>
  </SurfaceCard>;
}

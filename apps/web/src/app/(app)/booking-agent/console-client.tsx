"use client";

import { scopedApiFetch } from "@/lib/api";
import { bookingAgentReasonLabel, type BookingAgentSettings } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

export type AgentStatus = {
  settings: Pick<BookingAgentSettings, "enabled" | "killSwitchEngaged" | "autonomyLevel" | "timeZone" | "dailySendCap">;
  realSendingEnabled: boolean; schedulerEnabled: boolean; openEscalations: number; dueFollowUps: number;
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
      setSwitchFeedback(result.engaged ? "Kill switch engaged." : "Kill switch disengaged.");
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
      !window.confirm("Run the booking agent once? Real sending is off. This run uses the mock adapter and may prepare drafts, approval requests, or internal booking updates.")) return;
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
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">{!status ? "Agent status unavailable" : !status.settings.enabled ? "Agent OFF" :
          engaged ? "Agent stopped" : `Agent enabled · ${autonomy[status.settings.autonomyLevel]}`}</h2>
        {engaged !== undefined && <p>{engaged ? "Kill switch engaged" : "Kill switch disengaged"}</p>}
      </div>
      {canManage && (engaged !== true || isOwner) && <button className={engaged ? "sb-btn-secondary" : "sb-btn-primary"}
        type="button" disabled={switchBusy} onClick={() => void changeSwitch(!engaged)}>
        {engaged ? "Disengage kill switch" : "Engage kill switch"}
      </button>}
    </div>
    {overview && status && <>
      <p>Real sending: {status.realSendingEnabled ? "ON (deployment flag)" : "OFF (mock adapter)"} · Scheduler: {status.schedulerEnabled ? "ON" : "OFF"}</p>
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
    {switchFeedback && <p role="status">{switchFeedback}</p>}
    {runFeedback && <p role="status">{runFeedback}</p>}
  </SurfaceCard>;
}

export function ActivityTable({ actions, timeZone }: { actions: ActionRow[]; timeZone: string }) {
  const [selected, setSelected] = useState<ActionRow | null>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const time = new Intl.DateTimeFormat("en", { timeZone, dateStyle: "medium", timeStyle: "short" });
  return <>
    <div className="overflow-x-auto"><table className="w-full text-left text-sm [&_td]:p-2 [&_th]:p-2">
      <thead><tr>{["Time", "Kind", "Venue or prospect", "Target email", "Decision", "Status", "Reasons"].map((title) =>
        <th key={title} scope="col">{title}</th>)}</tr></thead>
      <tbody>{actions.map((row) => <tr key={row.id} className="border-t border-[var(--border)] align-top">
        <td><time dateTime={row.createdAt}>{time.format(new Date(row.createdAt))}</time></td>
        <td><button className="text-left underline" type="button" aria-label={`View ${words(row.kind)} details for ${row.targetName ?? row.targetEmail}`}
          onClick={() => { setSelected(row); drawer.current?.showModal(); }}>{words(row.kind)}</button></td>
        <td>{row.targetName ?? "Unavailable"}</td><td>{row.targetEmail}</td><td>{words(row.decision)}</td>
        <td>{row.status === "sent" ? "Sent (mock)" : words(row.status)}</td>
        <td>{row.reasons.map(bookingAgentReasonLabel).join(" ") || "No policy restrictions recorded."}</td>
      </tr>)}</tbody>
    </table></div>
    <dialog ref={drawer} aria-labelledby="agent-action-title" onClose={() => setSelected(null)}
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

"use client";

import { scopedApiFetch, type ApiFetchInit } from "@/lib/api";
import { bookingAutonomyLevels, type BookingAgentSettings, type BookingOptOut } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useState, type FormEvent } from "react";

export type OptOutRow = BookingOptOut & { id: string; reason: string | null; source: "manual" | "reply" };

const autonomyCopy = {
  draft_only: "Draft only — prepares drafts for a human to send from Approvals or Gmail.",
  approve_each: "Approve each — asks a human to approve every outbound message.",
  auto_within_limits: "Auto within limits — sends only when every limit passes. Otherwise, asks for approval."
};

const numberFields = [
  ["dailySendCap", "Daily send cap", 0, 50],
  ["minFeeMinor", "Minimum fee (minor units, such as cents)", 0, undefined],
  ["maxDistanceKm", "Maximum distance (km)", 0, undefined],
  ["maxFollowUps", "Max follow-ups per venue", 0, undefined],
  ["quietHoursStart", "Sending window start (local hour)", 0, 23],
  ["quietHoursEnd", "Sending window end (local hour)", 1, 24]
] as const;

export function BookingAgentClient(props: {
  artistId: string; isOwner: boolean; canManage: boolean;
  settings: BookingAgentSettings | null; optOuts: OptOutRow[] | null;
}) {
  const [settings, setSettings] = useState(props.settings);
  const [engaged, setEngaged] = useState(props.settings?.killSwitchEngaged);
  const [optOuts, setOptOuts] = useState(props.optOuts);
  const [pending, setPending] = useState(false);
  const [switchPending, setSwitchPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const fetchBand = scopedApiFetch(props.artistId);

  async function mutate(run: () => Promise<void>, success: string, emergency = false) {
    const setBusy = emergency ? setSwitchPending : setPending;
    setBusy(true);
    setFeedback("");
    try {
      await run();
      setFeedback(success);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Change could not be saved. Reload to check the current state.");
    } finally {
      setBusy(false);
    }
  }

  function changeKillSwitch(next: boolean) {
    void mutate(async () => {
      const result = await fetchBand<{ engaged: boolean }>("/booking-agent/kill-switch", {
        method: "POST", json: { engaged: next }
      });
      setEngaged(result.engaged);
    }, next ? "Kill switch engaged." : "Kill switch disengaged.", true);
  }

  function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const list = (key: string) => String(data.get(key) ?? "").split(",").map((value) => value.trim()).filter(Boolean);
    void mutate(async () => setSettings(await fetchBand<BookingAgentSettings>("/booking-agent/settings", {
      method: "PUT", json: {
        enabled: data.has("enabled"), autonomyLevel: data.get("autonomyLevel"),
        ...Object.fromEntries(numberFields.map(([key]) => [key, data.get(key) === "" ? null : Number(data.get(key))])),
        timeZone: data.get("timeZone"), blackoutDates: list("blackoutDates"), followUpDays: list("followUpDays").map(Number)
      }
    })), "Settings saved.");
  }

  function changeOptOut(init: ApiFetchInit, id?: string) {
    return mutate(async () => {
      if (id) {
        await fetchBand(`/booking-agent/opt-outs/${encodeURIComponent(id)}`, init);
        setOptOuts((rows) => rows?.filter((row) => row.id !== id) ?? null);
      } else {
        const row = await fetchBand<OptOutRow>("/booking-agent/opt-outs", init);
        setOptOuts((rows) => [...(rows ?? []), row]);
      }
    }, id ? "Opt-out removed." : "Opt-out added.");
  }

  return <>
    <SurfaceCard className="space-y-3">
      <h2 className="text-lg font-semibold">{!settings ? "Agent status unavailable" : !settings.enabled || engaged ? "Agent is OFF" : "Agent enabled in settings"}</h2>
      <p>{engaged === undefined ? "Kill switch status unavailable" : engaged ? "Kill switch engaged" : "Kill switch disengaged"}</p>
      <p className="text-sm">Real sending is globally disabled in this build. Booking workflows are unavailable.</p>
      {props.canManage && <div className="flex flex-wrap gap-2">
        <button className="sb-btn-secondary" type="button" disabled={switchPending}
          onClick={() => changeKillSwitch(true)}>Engage kill switch</button>
        {props.isOwner && engaged === true && <button className="sb-btn-secondary" type="button" disabled={switchPending}
          onClick={() => changeKillSwitch(false)}>Disengage kill switch</button>}
      </div>}
      <p role="status">{feedback}</p>
    </SurfaceCard>
    {settings ? <SurfaceCard>
      <h2 className="text-lg font-semibold">Autonomy and limits</h2>
      <form onSubmit={saveSettings}>
        <fieldset disabled={!props.isOwner || pending} className="mt-3 space-y-3">
          <label className="block"><input type="checkbox" name="enabled" defaultChecked={settings.enabled} /> Enable booking agent</label>
          <label className="block">Autonomy<select className="sb-input" name="autonomyLevel" defaultValue={settings.autonomyLevel}>
            {bookingAutonomyLevels.map((level) => <option key={level} value={level}>{autonomyCopy[level]}</option>)}
          </select></label>
          <div className="grid gap-3 sm:grid-cols-2">
            {numberFields.map(([key, label, min, max]) => <label key={key}>{label}
              <input className="sb-input" type="number" name={key} min={min} max={max} required={key !== "minFeeMinor" && key !== "maxDistanceKm"} defaultValue={settings[key] ?? ""} />
            </label>)}
          </div>
          <label className="block">Time zone<input className="sb-input" name="timeZone" required defaultValue={settings.timeZone} /></label>
          <label className="block">Blackout dates (comma-separated YYYY-MM-DD or YYYY-MM-DD..YYYY-MM-DD)
            <input className="sb-input" name="blackoutDates" defaultValue={settings.blackoutDates.join(", ")} />
          </label>
          <label className="block">Days since last message for each follow-up (comma-separated)
            <input className="sb-input" name="followUpDays" defaultValue={settings.followUpDays.join(", ")} />
          </label>
          {props.isOwner && <button className="sb-btn-primary" type="submit">Save settings</button>}
        </fieldset>
      </form>
    </SurfaceCard> : <p role="alert">Settings could not be loaded. Reload to try again.</p>}
    <SurfaceCard className="space-y-3">
      <h2 className="text-lg font-semibold">Opt-outs</h2>
      {optOuts ? (optOuts.length ? <ul className="space-y-2">
        {optOuts.map((row) => <li className="break-all" key={row.id}>
          {row.value} ({row.kind}){row.reason ? ` · ${row.reason}` : ""}
          {props.isOwner && row.source === "manual" && <button type="button" className="sb-btn-secondary ml-2" disabled={pending}
            aria-label={`Remove opt-out for ${row.value}`} onClick={() => void changeOptOut({ method: "DELETE" }, row.id)}>Remove</button>}
        </li>)}
      </ul> : <p>No opt-outs recorded.</p>) : <p role="alert">Opt-outs could not be loaded. Reload to try again.</p>}
      {props.canManage && optOuts && <form onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void changeOptOut({ method: "POST", json: {
          kind: data.get("kind"), value: data.get("value"), ...(data.get("reason") ? { reason: data.get("reason") } : {})
        } });
      }}>
        <fieldset className="space-y-2" disabled={pending}>
          <label className="block">Opt-out type<select className="sb-input" name="kind"><option value="email">Email</option><option value="domain">Domain</option></select></label>
          <label className="block">Email or domain<input className="sb-input" name="value" required maxLength={254} /></label>
          <label className="block">Reason (optional)<input className="sb-input" name="reason" maxLength={500} /></label>
          <button className="sb-btn-secondary" type="submit">Add opt-out</button>
        </fieldset>
      </form>}
    </SurfaceCard>
  </>;
}

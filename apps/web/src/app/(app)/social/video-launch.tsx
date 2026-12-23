"use client";

import {
  createLaunchState, draftLaunchCopy, editLaunch, editLaunchCopy,
  launchBrief, launchKeys, launchLabels, launchPreflight, rememberLaunchWording,
  type LaunchFields, type LaunchKey, type LaunchState, type LaunchTarget
} from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { useEffect, useRef, useState } from "react";

const steps = ["Idea", "Copy", "Checks", "Brief"] as const;
type Step = (typeof steps)[number];
const zones = ["America/Chicago", "America/New_York", "America/Denver", "America/Phoenix",
  "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "UTC"];
const muted = "text-sm text-[var(--text-secondary)]";
const inset = "min-w-0 space-y-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-3";

function Field({ name, label, value, change, hint, rows }: {
  name: string; label: string; value: string; change: (value: string) => void; hint?: string; rows?: number;
}) {
  const attrs = {
    "data-testid": "launch-" + name, className: "sb-input mt-1 min-w-0", value, placeholder: hint, autoComplete: "off"
  };
  return (
    <label className="block min-w-0">
      <span className="sb-label">{label}</span>
      {rows ? <textarea {...attrs} rows={rows} onChange={(event) => change(event.target.value)} />
        : <input {...attrs} onChange={(event) => change(event.target.value)} />}
    </label>
  );
}

function Check({ name, label, checked, change, disabled = false }: {
  name: string; label: string; checked: boolean; change: (value: boolean) => void; disabled?: boolean;
}) {
  return (
    <label className="flex min-h-11 items-center gap-3 py-1 text-sm">
      <input type="checkbox" data-testid={"launch-" + name} className="size-5 shrink-0 accent-[var(--accent)]"
        checked={checked} disabled={disabled} onChange={(event) => change(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function hasChecks(state: LaunchState) {
  return state.teaserChecked || state.externalChecked || state.sharingChecked ||
    launchKeys(state.fields).some((key) => state.targets[key].clear);
}

/** Drafts live only for this mounted band. Switching Social tabs hides the sheet without discarding edits. */
export function VideoLaunch({ bandName, visible }: { bandName: string; visible: boolean }) {
  const [state, setState] = useState(() => createLaunchState(""));
  const [step, setStep] = useState<Step>("Idea");
  const [dirty, setDirty] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [changed, setChanged] = useState(false);
  const [customChecked, setCustomChecked] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    if (!visible) return;
    const refresh = () => setNow(Date.now());
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [visible]);

  const { fields, copy, targets } = state;
  const keys = launchKeys(fields);
  const drafted = draftLaunchCopy(fields);
  const custom = keys.filter((key) => copy[key] !== drafted[key] && !copy[key].includes(fields.hook.trim()));
  const review = launchPreflight(state, now);
  const retired = review.issues.filter((issue) => issue.id.startsWith("retired-"));
  const timeIssue = review.issues.find((issue) => issue.id === "time");
  const profileIssue = (key: LaunchKey) => review.issues.find((issue) => issue.id === "profile-" + key)?.message;
  const ideaIssues = review.issues.filter((issue) => issue.id === "watch" || (issue.id === "title" && fields.title));
  const customPending = Boolean(custom.length && !customChecked);
  const ready = review.ready && !customPending;
  const issues = customPending ? [...review.issues, { id: "custom", message: "Review the edited captions that omit the current hook." }] : review.issues;

  function go(next: Step) {
    setState(rememberLaunchWording);
    setResetting(false);
    setNow(Date.now());
    setStep(next);
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start" });
  }

  function update(next: LaunchState, revised = false) {
    setDirty(true);
    setResetting(false);
    setNow(Date.now());
    if (revised) {
      if (customChecked || hasChecks(state)) setChanged(true);
      setCustomChecked(false);
    }
    setState(next);
  }

  function edit(patch: Partial<LaunchFields>) {
    update(editLaunch(state, patch), true);
  }

  function destination(key: LaunchKey, patch: Partial<LaunchTarget>) {
    const revised = patch.clear === undefined;
    const target = { ...targets[key], ...patch, ...(revised ? { clear: false } : {}) };
    update({ ...state, targets: { ...targets, [key]: target }, sharingChecked: !revised && state.sharingChecked }, revised);
  }

  function reset() {
    setState(createLaunchState(""));
    setDirty(false);
    setChanged(false);
    setCustomChecked(false);
    go("Idea");
  }

  return (
    <section data-testid="video-launch" aria-label="Video launch" className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
      <SurfaceCard padding="sm" className="min-w-0 space-y-4">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="scroll-mt-20 text-lg font-semibold" tabIndex={-1} ref={heading}>Video launch</h2>
            <Badge variant="neutral">Unsaved draft</Badge>
          </div>
          <p className={muted}>Plan a full video and two Reels for {bandName}. Nothing here posts or schedules.</p>
        </div>
        <div role="group" aria-label="Launch steps" className="grid grid-cols-4 gap-1">
          {steps.map((item) => (
            <button type="button" key={item} aria-current={step === item ? "step" : undefined}
              className={step === item ? "sb-btn-secondary min-h-11 min-w-11 px-1! text-[var(--accent)]!" : "sb-btn-ghost min-h-11 min-w-11 px-1!"}
              onClick={() => go(item)}>{item}</button>
          ))}
        </div>
        {changed && !ready ? (
          <p className="text-sm text-[var(--warning)]" role="status" data-testid="launch-changed">
            Recheck this revision. Earlier confirmations were cleared.
          </p>
        ) : null}
        {step === "Idea" ? (
          <div className="space-y-3">
            <Field name="title" label="Video title" value={fields.title} change={(title) => edit({ title })} hint="Live from the rehearsal room" />
            <Field name="hook" label="Joke or hook" value={fields.hook} change={(hook) => edit({ hook })} hint="Give fans a reason to watch." rows={2} />
            <Field name="link" label="Public YouTube handle (optional)" value={fields.watch} change={(watch) => edit({ watch })} hint="@YourBand" />
            {ideaIssues.map((issue) => (
              <p key={issue.id} role="status" className="text-sm text-[var(--warning)]">{issue.message}</p>
            ))}
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label className="block min-w-0">
                <span className="sb-label">Earliest public release</span>
                <input type="datetime-local" className="sb-input mt-1 min-w-0 max-w-full" data-testid="launch-local"
                  value={fields.local} onChange={(event) => edit({ local: event.target.value })} />
              </label>
              <label className="block min-w-0">
                <span className="sb-label">Release time zone</span>
                <select className="sb-select mt-1 min-w-0" value={fields.timeZone} data-testid="launch-zone"
                  onChange={(event) => edit({ timeZone: event.target.value })}>
                  <option value="">Choose a time zone</option>
                  {zones.map((zone) => <option value={zone} key={zone}>{zone}</option>)}
                </select>
              </label>
            </div>
            {timeIssue && (fields.local || fields.timeZone) ? (
              <p className="text-sm text-[var(--warning)]" role="status" data-testid="launch-time-issue">{timeIssue.message}</p>
            ) : null}
            <Check name="personal" label="Include a manual member share" checked={fields.personal} change={(personal) => edit({ personal })} />
          </div>
        ) : null}
        {step === "Copy" ? (
          <div className="space-y-4">
            <div>
              <h3 className="font-semibold">{fields.title || "Add the video title in Idea"}</h3>
              <p className={muted}>Changing the hook updates untouched drafts. Your own edits stay in place.</p>
            </div>
            <Field name="new" label="Current joke or hook" value={fields.hook} rows={2} change={(hook) => edit({ hook })} />
            {keys.map((key) => (
              <div key={key} className="space-y-1">
                <Field name={key === "youtube" ? "description" : key === "personal" ? "share" : key}
                  label={key === "youtube" ? "YouTube description" : key === "personal" ? "Member share" : launchLabels[key] + " Reel"}
                  rows={key === "youtube" ? 5 : 4} value={copy[key]}
                  change={(value) => update(editLaunchCopy(state, key, value), true)} />
                {review.issues.filter(issue => issue.id === "mention-" + key).map(issue => (
                  <p key={issue.id} data-testid={"launch-" + issue.id} role="status" className="text-sm text-[var(--warning)]">
                    {issue.message}
                  </p>
                ))}
                {copy[key] !== drafted[key] ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    {custom.includes(key) ? "Your edit omits the current hook. Review it in Checks." : "Edited by you"}
                  </p>
                ) : null}
              </div>
            ))}
            <div className={inset}>
              <h3 className="font-semibold">Check a revision</h3>
              <Field name="old" label="Old wording (optional)" value={fields.retired} change={(retired) => edit({ retired })} />
              <Field name="external" label="External draft (optional)" value={fields.external} rows={3}
                hint="Paste public copy only." change={(external) => edit({ external })} />
              <div role="status" className={muted} data-testid="launch-matches">
                {retired.length ? (
                  <ul className="space-y-1 text-[var(--warning)]">
                    {retired.map((issue) => <li key={issue.id}>{issue.message}</li>)}
                  </ul>
                ) : "We check earlier titles, hooks and handles in edited text. Add another phrase above and watch the teaser too."}
              </div>
            </div>
          </div>
        ) : null}
        {step === "Checks" ? (
          <div className="space-y-3">
            <p className={muted}>
              Compare each destination with the open composer. Matching names alone cannot verify an account.
              If a version exists, stop and review it before trying again.
            </p>
            {keys.map((key) => (
              <fieldset key={key} className={inset}>
                <legend className="px-1 font-semibold">{launchLabels[key]}</legend>
                {key === "personal" ? (
                  <p className={muted}>A member chooses whether to share. Check their personal profile separately.</p>
                ) : null}
                <Field name={key + "-intended"} label={key === "personal" ? "Intended personal profile" : "Intended band profile"}
                  value={targets[key].intended} change={(intended) => destination(key, { intended })} />
                <Field name={key + "-observed"} label="Profile shown in composer"
                  value={targets[key].observed} change={(observed) => destination(key, { observed })} />
                {profileIssue(key) && targets[key].intended.trim() && targets[key].observed.trim() ? (
                  <p role="alert" className="text-sm text-[var(--warning)]">
                    {profileIssue(key)}
                  </p>
                ) : null}
                <Check name={key + "-clear"} disabled={Boolean(profileIssue(key))}
                  label="I verified this profile and found no duplicate in uploads, drafts or scheduled posts."
                  checked={targets[key].clear} change={(clear) => destination(key, { clear })} />
              </fieldset>
            ))}
            <div className={inset}>
              <h3 className="font-semibold">Final checks</h3>
              <p className={muted}>BandDuder cannot see text inside a video or inspect an external queue.</p>
              <Check name="teaser" label="I watched the exported teaser opening and checked its wording."
                checked={state.teaserChecked} change={(teaserChecked) => update({ ...state, teaserChecked })} />
              <Check name="sharing" label="I turned off extra Stories and sharing to unintended linked accounts."
                checked={state.sharingChecked} change={(sharingChecked) => update({ ...state, sharingChecked })} />
              {fields.external.trim() ? (
                <Check name="external-checked" label="I compared the pasted draft with the latest external version."
                  checked={state.externalChecked} change={(externalChecked) => update({ ...state, externalChecked })} />
              ) : null}
              {custom.length ? (
                <Check name="custom" label={`I reviewed the edits without this hook in ${custom.map((key) => launchLabels[key]).join(", ")}.`}
                  checked={customChecked} change={setCustomChecked} />
              ) : null}
            </div>
          </div>
        ) : null}
        {review.embargo ? (
          <p className="rounded-lg bg-[var(--surface-2)] p-3 text-sm" data-testid="launch-embargo">
            <span className="sb-label">Nothing public before</span>{review.embargo}
          </p>
        ) : null}
        {step === "Checks" || step === "Brief" ? (
          <div className="space-y-2 text-sm" data-testid="launch-issues" role="status">
            {ready ? (
              <p className="font-medium text-[var(--success)]">Ready for owner review. Not approved, scheduled or posted.</p>
            ) : (
              <>
                <p className="font-semibold text-[var(--warning)]">{issues.length} {issues.length === 1 ? "check" : "checks"} left</p>
                <ul className="list-disc space-y-1 pl-5 text-[var(--text-secondary)]">
                  {(step === "Brief" ? issues.slice(0, 2) : issues).map((issue) => <li key={issue.id}>{issue.message}</li>)}
                </ul>
                {step === "Brief" && issues.length > 2 ? (
                  <button type="button" className="sb-btn-secondary min-h-11" onClick={() => go("Checks")}>See all checks</button>
                ) : null}
              </>
            )}
          </div>
        ) : null}
        {step === "Brief" ? (
          <Brief state={state} now={now} ready={ready} refresh={setNow} />
        ) : (
          <button type="button" className="sb-btn-primary min-h-11 w-full" onClick={() => go(
            step === "Idea" ? "Copy" : step === "Copy" ? "Checks" : "Brief"
          )}>
            {step === "Idea" ? "Draft launch copy" : step === "Copy" ? "Review checks" : "Review brief"}
          </button>
        )}
      </SurfaceCard>
      <p className={muted}>Copy a brief before leaving Social. This draft stays only while this page is open.</p>
      {resetting ? (
        <div className={inset}>
          <p className="text-sm">Clear this draft and its checks? You can’t undo this.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="sb-btn-secondary min-h-11" onClick={reset}>Clear draft</button>
            <button type="button" className="sb-btn-ghost min-h-11" onClick={() => setResetting(false)}>Keep draft</button>
          </div>
        </div>
      ) : (
        <button type="button" disabled={!dirty} className="sb-btn-ghost min-h-11" onClick={() => setResetting(true)}>Reset draft</button>
      )}
    </section>
  );
}

function Brief({ state, now, ready, refresh }: {
  state: LaunchState; now: number; ready: boolean; refresh: (now: number) => void;
}) {
  const [mode, setMode] = useState<"owner" | "assistant">("owner");
  const [reviewed, setReviewed] = useState("");
  const [status, setStatus] = useState("");
  const [copying, setCopying] = useState(false);
  const owner = mode === "owner";
  const text = owner && !ready ? "" : launchBrief(state, mode, now);
  const checked = Boolean(text && text === reviewed);

  function choose(next: "owner" | "assistant") {
    setMode(next);
    setReviewed("");
    setStatus("");
    refresh(Date.now());
  }

  async function copy() {
    if (!checked || copying) return;
    // The clock can move while the preview is open, including while the browser is asleep.
    const current = Date.now();
    refresh(current);
    if (text !== launchBrief(state, mode, current)) {
      setReviewed("");
      setStatus("The brief changed. Review the release time and check it again.");
      return;
    }
    setCopying(true);
    try {
      await navigator.clipboard.writeText(text);
      setStatus(owner ? "Copied for owner review. Nothing has been scheduled." : "Copied. You decide where to paste the prompt.");
    } catch {
      setStatus("Clipboard unavailable. Please select the text above and copy it manually.");
    } finally {
      setCopying(false);
    }
  }

  return (
    <div className="space-y-3">
      <div role="group" aria-label="Brief audience" className="grid gap-2 sm:grid-cols-2">
        <button type="button" aria-pressed={owner} className={owner ? "sb-btn-secondary" : "sb-btn-ghost"}
          disabled={copying} onClick={() => choose("owner")}>Owner review</button>
        <button type="button" aria-pressed={!owner} className={owner ? "sb-btn-ghost" : "sb-btn-secondary"}
          disabled={copying} onClick={() => choose("assistant")}>Assistant prompt</button>
      </div>
      <p className={muted}>
        {owner ? ready
          ? "For your band owner only. Confirm the full video is public before sharing its link."
          : "Finish the checks to prepare an owner brief. You can still get help with wording."
          : "Optional help from ChatGPT or another assistant. Only the title and hook go into the prompt. Check for private details before pasting. Nothing is sent here."}
      </p>
      {text ? (
        <>
          <label className="block">
            <span className="sb-label">Exact text to copy</span>
            <textarea readOnly className="sb-input mt-1 min-w-0 select-text" value={text} rows={10} data-testid="launch-preview" />
          </label>
          <Check name="reviewed" label="I reviewed this exact text and who will see it." checked={checked}
            change={(value) => { setReviewed(value ? text : ""); setStatus(""); }} />
        </>
      ) : null}
      <button type="button" disabled={!checked || copying} className="sb-btn-primary min-h-11 w-full" onClick={() => void copy()}>
        {owner ? "Copy checked brief" : "Copy assistant prompt"}
      </button>
      <p role="status" className={muted} data-testid="launch-copy-status">
        {owner && !ready && status ? "Review the release time and check this brief again." : status}
      </p>
    </div>
  );
}

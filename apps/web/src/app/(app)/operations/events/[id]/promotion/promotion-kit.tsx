"use client";

import { operatorActionErrorMessage, showPromotionDetailsSchema, type ShowPromotionWorkspace } from "@storyboard/shared";
import { Badge } from "@storyboard/ui";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { scopedApiFetch } from "@/lib/api";

const draftLabels = { instagram: "Instagram", facebook: "Facebook", x: "X", email: "Fan newsletter" } as const;
const ticketTypes = ["Tickets", "Presale", "VIP", "Free", "Sold Out"] as const;
const dateLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export function PromotionKit({ artistId, endpoint, canManage, initial, activeStep, showHref }: {
  artistId: string;
  endpoint: string;
  canManage: boolean;
  initial: ShowPromotionWorkspace;
  activeStep?: string | undefined;
  showHref: string;
}) {
  const [workspace, setWorkspace] = useState(initial);
  const [ticketUrl, setTicketUrl] = useState(initial.details.ticketUrl ?? "");
  const [ticketType, setTicketType] = useState<string>(initial.details.ticketType ?? "");
  const [venueHandle, setVenueHandle] = useState(initial.details.venueHandle ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [channel, setChannel] = useState<keyof typeof draftLabels>("instagram");
  const { approval, kit, needsRefresh, tasks, timing } = workspace;
  const awaitingShow = !timing.remaining.length;
  const inconsistent = awaitingShow && timing.started === false;
  const afterShow = timing.remaining[0] === "thank";
  const next = timing.remaining.find((key) => !tasks.some((task) => task.key === key && task.status === "done"));
  const selected = kit.steps.find(({ key }) => key === activeStep)?.key ?? next;
  const hasEdited = ticketUrl.trim() !== (workspace.details.ticketUrl ?? "") ||
    ticketType !== (workspace.details.ticketType ?? "") ||
    venueHandle.trim() !== (workspace.details.venueHandle ?? "");
  const canCopy = approval?.status === "approved" && !needsRefresh && !hasEdited && !awaitingShow && !busy;
  const canList = canCopy && !afterShow;
  const fetch = scopedApiFetch(artistId);

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = showPromotionDetailsSchema.safeParse({
      ticketUrl: ticketUrl.trim() || undefined,
      ticketType: ticketType || undefined,
      venueHandle: venueHandle.trim() || undefined
    });
    if (!parsed.success) {
      setError("Enter a web ticket link with its ticket type and use @name for the venue handle.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await fetch<ShowPromotionWorkspace>(`${endpoint}/prepare`, {
        method: "POST", json: { expectedRevision: workspace.revision, details: parsed.data }
      });
      setWorkspace(result);
      setNotice("Drafts saved. Check Approvals for the review status.");
    } catch (cause) {
      setError(operatorActionErrorMessage(cause, "Could not save the promotion draft. Reload the kit to check its review status.", [
        [/^Check the show status/, "Check the show status and reload before preparing a thank-you."],
        [/^The show or its review changed\./, "The show or its review changed. Reload this page to review the latest draft."],
        [/^Promotion changed while saving\./, "Promotion changed while saving. Reload this page to review the latest draft."]
      ]));
    } finally {
      setBusy(false);
    }
  }

  async function completeTask(id: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fetch(`/tasks/${encodeURIComponent(id)}`, { method: "PATCH", json: { status: "done" } });
      setWorkspace((current) => ({ ...current, tasks: current.tasks.map((task) => task.id === id ? { ...task, status: "done" } : task) }));
      setNotice("Task marked done. Nothing was posted or sent.");
    } catch {
      setError("Could not confirm the task was completed. Reload the kit to check its status.");
    } finally {
      setBusy(false);
    }
  }

  const timeline = kit.steps.map(step => {
    const task = tasks.find(({ key }) => key === step.key);
    const current = timing.remaining.includes(step.key);
    const suggested = current && step.dueOn < timing.today ? timing.today : step.dueOn;
    const due = needsRefresh ? suggested : task?.dueOn ?? suggested;
    return { step, task, current, due };
  }).sort((a, b) => a.due.localeCompare(b.due));
  const selectedIndex = timeline.findIndex(({ step }) => step.key === selected);

  function renderStep({ step, task, current, due }: (typeof timeline)[number]) {
    const conditional = step.key === "thank" && !afterShow;
    const blocked = task?.status === "blocked";
    const done = task?.status === "done";
    const date = dateLabel.format(new Date(`${due}T00:00:00Z`));
    const focused = step.key === selected;
    const draft = step.drafts[channel];
    const canCopyDraft = canCopy && current && !conditional && !blocked;
    const recap = afterShow && step.key === "thank";
    const guidance = (
      <p className="mt-2 text-sm text-[var(--text-secondary)]">
        {!current ? "For reference only. Check the show date and status." : blocked ? "Check the blocked task before sharing." : step.note}
      </p>
    );
    return (
      <details id={step.key} key={step.key} open={focused}
        className="scroll-mt-4 border-b border-[var(--border)] pb-3">
        <summary className="min-h-11 cursor-pointer font-semibold">
          {step.title}
          <span className="mt-1 block text-sm font-normal text-[var(--text-secondary)]">
            {done ? "Task done" : blocked ? "Task blocked" : !current ? inconsistent || (awaitingShow && conditional) ? "On hold" : "Past step" : conditional ? "After the show" :
              step.key === next && due <= timing.today ? "Review today" : step.key === next ? "Up next" : "Planned"} · {date}
          </span>
        </summary>
        {!recap && guidance}
        <div className="mt-3 space-y-2">
          <h3 className="text-sm font-semibold text-[var(--accent)]">{draftLabels[channel]} draft</h3>
          <p className="whitespace-pre-wrap wrap-anywhere text-sm">{draft}</p>
          {!afterShow && current && (step.key === "announce" || canCopyDraft) ? (
            <p className="text-sm text-[var(--text-secondary)]">Confirm the venue allows a public announcement before sharing.</p>
          ) : null}
          {canCopyDraft ? <CopyText key={channel} text={draft} label={`Copy ${draftLabels[channel]} draft`} /> : null}
        </div>
        {recap && guidance}
        {task && !done && !blocked && current && !conditional && !needsRefresh && canManage ? (
          <button type="button" className="sb-btn-secondary mt-3 min-h-11" disabled={busy || hasEdited} onClick={() => void completeTask(task.id)}>
            Mark task done
          </button>
        ) : null}
      </details>
    );
  }

  return (
    <>
      <section aria-label="Show promotion plan" className="min-w-0 space-y-3">
        {awaitingShow ? (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-4">
            <h2 className="font-semibold">{inconsistent ? "Check the show date" : "Did the show happen?"}</h2>
            <p className="mt-1 text-sm">{inconsistent ? "This show is marked completed but the start time is still ahead." :
              "Check the date and mark the show completed before using a thank-you."}</p>
            <Link href={showHref} className="inline-flex min-h-11 items-center underline">Check show status</Link>
          </div>
        ) : !next ? <p role="status">All remaining tasks are done. Check each channel for publication.</p> : null}
        {needsRefresh && !awaitingShow ? (
          <p className="text-sm text-amber-100">
            {workspace.previousStartLabel ? <>Show time changed. Last draft used {workspace.previousStartLabel}.</> :
              "Show details or draft wording changed. Check the new draft before review."}{" "}
            Requesting approval replaces any pending review for this promotion.
          </p>
        ) : null}
        {!awaitingShow && approval?.status === "rejected" ? <p className="mt-2 text-sm text-amber-100">This draft was set aside. Check the details before requesting approval again.</p> : null}
        {approval && !awaitingShow && approval.status !== "rejected" ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Badge variant={canCopy ? "success" : "warning"}>{hasEdited ? "Unsaved changes" : approval.status === "approved" ? "Approved for export" : "Waiting for approval"}</Badge>
            <Link href={`/approvals#approval-${encodeURIComponent(approval.id)}`} className="sb-btn-secondary inline-flex min-h-11 items-center">
              {approval.status === "approved" ? "View approval" : "Review in Approvals"}
            </Link>
          </div>
        ) : null}
        {!awaitingShow ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{approval ? "Campaign drafts" : "Preview only"}</h2>
            <label>
              <span className="mb-1 block text-sm text-[var(--text-secondary)]">Draft channel</span>
              <select className="sb-input min-h-11" value={channel} onChange={event => setChannel(event.target.value as keyof typeof draftLabels)}>
                {Object.entries(draftLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
          </div>
        ) : null}
        {timeline.slice(0, selectedIndex + 1).map(renderStep)}
        {selectedIndex + 1 < timeline.length && <section aria-labelledby="promotion-timeline" className="min-w-0 space-y-3">
          <h2 id="promotion-timeline" className={selected ? "sr-only" : "text-lg font-semibold"}>{selected ? "Other steps" : "Promotion timeline"}</h2>
          {timeline.slice(selectedIndex + 1).map(renderStep)}
        </section>}
        {!awaitingShow ? <p className="text-sm text-[var(--text-secondary)]">
          {hasEdited ? "Preview shows saved details. Request approval to save your changes and update tasks. Nothing posts or sends." :
            !approval || approval.status === "rejected" ? canManage ? "Saves all channel drafts and sets up tasks. Nothing posts or sends." : "Read-only preview. Nothing posts or sends." :
            "Marking a task done never publishes a post."}
        </p> : null}
        {canManage && !awaitingShow ? (
          <form noValidate onSubmit={prepare} className="space-y-3">
            <details className="rounded-lg border border-[var(--border)] px-3">
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium wrap-anywhere">
                Customize · {ticketUrl.trim() ? "Ticket details" : "Ticket link"} and {venueHandle.trim() || "venue tag"}
              </summary>
              <fieldset disabled={busy} className="grid min-w-0 gap-3 pb-3 sm:grid-cols-3">
                <legend className="mb-2 text-sm font-medium">Optional public details</legend>
                <label className="min-w-0 text-sm">Ticket link
                  <input className="sb-input mt-1 min-h-11 w-full" type="url" maxLength={500} value={ticketUrl}
                    onChange={(event) => setTicketUrl(event.target.value)} />
                </label>
                <label className="min-w-0 text-sm">Ticket type
                  <select className="sb-input mt-1 min-h-11 w-full" value={ticketType} onChange={(event) => setTicketType(event.target.value)}>
                    <option value="">Choose a type</option>
                    {ticketTypes.map((type) => <option key={type}>{type}</option>)}
                  </select>
                </label>
                <label className="min-w-0 text-sm">Venue handle
                  <input className="sb-input mt-1 min-h-11 w-full" maxLength={61} value={venueHandle}
                    onChange={(event) => setVenueHandle(event.target.value)} />
                </label>
              </fieldset>
            </details>
            {(!approval || approval.status === "rejected" || hasEdited) && (
              <button type="submit" className="sb-btn-primary min-h-11 w-full sm:w-auto" disabled={busy}>
                {approval ? "Request a new approval" : "Request approval"}
              </button>
            )}
          </form>
        ) : null}
        {notice ? <p role="status" className="mt-3 text-sm">{notice}</p> : null}
        {error ? <p role="alert" className="mt-3 text-sm text-amber-100">{error}</p> : null}
      </section>

      {!awaitingShow && !afterShow && <section aria-labelledby="promotion-listings" className="space-y-3">
        <h2 id="promotion-listings" className="text-lg font-semibold">Listing drafts</h2>
        <p className="text-sm">{kit.tagNote}</p>
        <Listing title="Bandsintown for Artists" fields={kit.listings.bandsintown} canCopy={canList}>
          Select the band and choose Add Event. Check for the venue listing before adding a new location. Save as a draft for review.
          {" "}<a className="underline" href="https://help.artists.bandsintown.com/en/articles/7039442-add-an-event">Bandsintown instructions</a>
        </Listing>
        <Listing title="Songkick Tourbox" fields={kit.listings.songkick} canCopy={canList}>
          Select the artist and check for an existing concert first. Confirm who is headlining and add the band to the existing lineup where appropriate.
          {" "}<a className="underline" href="https://support.songkick.com/hc/en-us/articles/360012785193-How-to-add-events-to-Songkick-with-Tourbox-for-artists">Songkick instructions</a>
        </Listing>
        <Listing title="Google Business Profile and Facebook Events" fields={kit.listings.eventPost} canCopy={canList}>
          Ask the venue to use an Event post on its Business Profile with start and end times, an image, and a ticket button if available.
          On Facebook, check for the venue’s event before making one. Use its location, verified ticket link and an agreed co-host.
          {" "}<a className="underline" href="https://support.google.com/business/answer/7342169">Google instructions</a>
          {" · "}<a className="underline" href="https://en-gb.facebook.com/business/pages/post-event">Facebook instructions</a>
        </Listing>
        <Link href={showHref} className="inline-flex min-h-11 items-center text-sm underline">Check show details</Link>
      </section>}
    </>
  );
}

function Listing({ title, fields, canCopy, children }: {
  title: string;
  fields: ShowPromotionWorkspace["kit"]["listings"]["bandsintown"];
  canCopy: boolean;
  children: React.ReactNode;
}) {
  const filled = fields.flatMap(({ label, value }) => value ? [`${label}: ${value}`] : []);
  return (
    <details className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4">
      <summary className="min-h-11 cursor-pointer py-2 font-medium">{title}</summary>
      <p className="mt-3 text-sm text-[var(--text-secondary)]">{children}</p>
      <dl className="mt-3 divide-y divide-[var(--border-subtle)]">
        {fields.map(({ label, value, required }) => (
          <div key={label} className="grid gap-1 py-2 text-sm sm:grid-cols-[10rem_minmax(0,1fr)_auto] sm:items-start">
            <dt className="font-medium">{label}</dt>
            <dd className="whitespace-pre-wrap wrap-anywhere text-[var(--text-secondary)]">{value ?? (required ? "Confirm before creating the listing" : "Add if known")}</dd>
            {canCopy && value ? <dd><CopyText text={value} label={`Copy ${label}`} /></dd> : null}
          </div>
        ))}
      </dl>
      {canCopy ? <CopyText text={filled.join("\n")} label="Copy filled fields" /> : null}
    </details>
  );
}

function CopyText({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied.");
    } catch {
      setStatus("Select the text above to copy it.");
    }
  }
  return <div className="flex flex-wrap items-center gap-2">
    <button type="button" className="sb-btn-secondary min-h-11 text-xs" onClick={() => void copy()}>{label}</button>
    {status ? <span role="status" className="text-xs">{status}</span> : null}
  </div>;
}

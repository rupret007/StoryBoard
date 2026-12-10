"use client";

import { operatorActionErrorMessage, showPromotionDetailsSchema, type ShowPromotionWorkspace } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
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
  const { approval, kit, needsRefresh, tasks } = workspace;
  const canCopy = approval?.status === "approved";
  const hasEdited = ticketUrl.trim() !== (workspace.details.ticketUrl ?? "") ||
    ticketType !== (workspace.details.ticketType ?? "") ||
    venueHandle.trim() !== (workspace.details.venueHandle ?? "");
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
      setNotice("Promotion drafts saved for review.");
    } catch (cause) {
      setError(operatorActionErrorMessage(cause, "Could not save the promotion draft. Reload the kit to check its review status.", [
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
      setNotice("Task completed.");
    } catch {
      setError("Could not confirm the task was completed. Reload the kit to check its status.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SurfaceCard>
        <p className="text-sm text-[var(--text-secondary)]">{kit.startLabel}</p>
        <p className="mt-2 text-sm">Review these drafts in Approvals before using them. StoryBoard keeps promotion in the app.</p>
        {needsRefresh ? <p className="mt-2 text-sm text-amber-100">Show details changed. Prepare a fresh draft for review.</p> : null}
        {approval?.status === "rejected" ? <p className="mt-2 text-sm text-amber-100">This draft was set aside. Review the details before preparing it again.</p> : null}
        {approval && approval.status !== "rejected" ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Badge variant={canCopy ? "success" : "warning"}>{canCopy ? "Approved for export" : "Waiting for approval"}</Badge>
            <Link href={`/approvals#approval-${encodeURIComponent(approval.id)}`} className="sb-btn-secondary inline-flex min-h-11 items-center">
              {canCopy ? "View approval" : "Review in Approvals"}
            </Link>
          </div>
        ) : null}
        {canManage ? (
          <form onSubmit={prepare} className="mt-4 space-y-3">
            <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-3">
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
            <button type="submit" className="sb-btn-primary min-h-11"
              disabled={busy || Boolean(approval && approval.status !== "rejected" && !hasEdited)}>
              {approval ? "Prepare updated draft" : "Prepare drafts and tasks"}
            </button>
          </form>
        ) : null}
        {notice ? <p role="status" className="mt-3 text-sm">{notice}</p> : null}
        {error ? <p role="alert" className="mt-3 text-sm text-amber-100">{error}</p> : null}
      </SurfaceCard>

      <section aria-labelledby="promotion-timeline" className="space-y-3">
        <h2 id="promotion-timeline" className="text-lg font-semibold">Promotion timeline</h2>
        {kit.steps.map((step) => {
          const task = tasks.find(({ key }) => key === step.key);
          const due = task?.dueOn ?? step.dueOn;
          return (
            <details id={step.key} key={step.key} open={step.key === (activeStep ?? "announce")}
              className="scroll-mt-4 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4">
              <summary className="min-h-11 cursor-pointer py-2 font-medium">
                {step.title} · {dateLabel.format(new Date(`${due}T00:00:00Z`))}
                {task?.status === "done" ? " · Done" : null}
              </summary>
              <p className="mt-3 text-sm text-[var(--text-secondary)]">{step.note}</p>
              <div className="mt-3 space-y-4">
                {Object.entries(draftLabels).map(([key, label]) => {
                  const text = step.drafts[key as keyof typeof draftLabels];
                  return (
                    <div key={key} className="space-y-1">
                      <h3 className="text-sm font-semibold">{label}</h3>
                      <p className="whitespace-pre-wrap wrap-anywhere text-sm">{text}</p>
                      {canCopy ? <CopyText text={text} label={`Copy ${label} draft`} /> : null}
                    </div>
                  );
                })}
              </div>
              {task && task.status !== "done" && canManage ? (
                <button type="button" className="sb-btn-secondary mt-4 min-h-11" disabled={busy} onClick={() => void completeTask(task.id)}>
                  Mark task done
                </button>
              ) : null}
            </details>
          );
        })}
      </section>

      <section aria-labelledby="promotion-listings" className="space-y-3">
        <h2 id="promotion-listings" className="text-lg font-semibold">Listing drafts</h2>
        <p className="text-sm">{kit.tagNote}</p>
        <Listing title="Bandsintown for Artists" fields={kit.listings.bandsintown} canCopy={canCopy}>
          Select the band and choose Add Event. Check for the venue listing before adding a new location. Save as a draft for review.
          {" "}<a className="underline" href="https://help.artists.bandsintown.com/en/articles/7039442-add-an-event">Bandsintown instructions</a>
        </Listing>
        <Listing title="Songkick Tourbox" fields={kit.listings.songkick} canCopy={canCopy}>
          Select the artist and check for an existing concert first. Confirm who is headlining and add the band to the existing lineup where appropriate.
          {" "}<a className="underline" href="https://support.songkick.com/hc/en-us/articles/360012785193-How-to-add-events-to-Songkick-with-Tourbox-for-artists">Songkick instructions</a>
        </Listing>
        <Listing title="Google Business Profile and Facebook Events" fields={kit.listings.eventPost} canCopy={canCopy}>
          Ask the venue to use an Event post on its Business Profile with start and end times, an image, and a ticket button if available.
          On Facebook, check for the venue’s event before making one. Use its location, verified ticket link and an agreed co-host.
          {" "}<a className="underline" href="https://support.google.com/business/answer/7342169">Google instructions</a>
          {" · "}<a className="underline" href="https://en-gb.facebook.com/business/pages/post-event">Facebook instructions</a>
        </Listing>
        <Link href={showHref} className="inline-flex min-h-11 items-center text-sm underline">Check show details</Link>
      </section>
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

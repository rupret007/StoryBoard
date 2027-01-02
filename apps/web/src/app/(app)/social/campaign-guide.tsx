"use client";

import { showPromotionHref } from "@storyboard/shared";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ApiHttpError, publicApiBaseUrl, scopedApiFetch } from "@/lib/api";

const endpoint = "/manager/social-weekly-plans/campaign";
type Options = {
  artistId: string;
  accountCount: number;
  shows: { id: string; title: string; date: string }[];
  assets: { id: string; filename: string }[];
};
type Preview = {
  accountId: string; account: string; platform: string; mode: string; blogId: string | null;
  eventId: string; title: string; date: string; doors: string | null; weekStart: string;
  ticketUrl: string | null; mediaId: string | null; kind: string | null;
  asset: string | null; cta: string; caption: string; limit: number; binding: string;
  history: string[]; currentRevision: boolean; blocked: boolean; slotConflict: boolean;
};
type Editor = Preview & { text: string; before?: string; saved?: boolean };
const editor = (item: Preview): Editor => ({ ...item, text: item.caption });

const proRequired = "Weekly campaign planning requires Pro.";

function message(error: unknown) {
  if (error instanceof ApiHttpError) {
    if (error.status === 402) return proRequired;
    if (error.status === 401) return "Sign in again to verify this band.";
    if (error.status === 403) return "You no longer have permission to edit this band.";
    if (error.status === 409) return "The show, account or draft changed. Copy your edits and preview again.";
    if (error.status === 429) return "Too many previews. Wait a minute and try again.";
    if (error.status === 400) return "Check length, remove past-show wording and use only the verified ticket link.";
  }
  return "Could not verify the campaign. Try again.";
}

const platformNames: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", youtube: "YouTube" };
const energy = "Confirmed show.\n";

function MediaPreview({ artistId, id, kind, name }: { artistId: string; id: string; kind: string | null; name: string | null }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const src = publicApiBaseUrl() + "/social/media/" + encodeURIComponent(id) + "/file?artistId=" + encodeURIComponent(artistId);
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer py-3">Preview saved media</summary>
      {open && (failed ? <div>
        <p role="alert">Media unavailable. Check the upload.</p>
        <button type="button" className="sb-btn-secondary" onClick={() => setFailed(false)}>Retry media</button>
      </div> : kind === "photo" ? (
        <Image unoptimized loading="lazy" width={320} height={240} className="h-auto max-w-full"
          src={src} alt={name ?? "Show artwork"} onError={() => setFailed(true)} />
      ) : (
        <video controls preload="none" className="w-full" aria-label={name ?? "Show video"}
          src={src} onError={() => setFailed(true)} />
      ))}
    </details>
  );
}

export function CampaignGuide({ artistId }: { artistId: string }) {
  const query = useSearchParams();
  const linkedShow = query.get("show");
  const linkedGoal = query.get("goal");
  const [options, setOptions] = useState<Options>();
  const [retry, setRetry] = useState(0);
  const [eventId, setEventId] = useState("");
  const [goal, setGoal] = useState("attendance");
  const [assetId, setAssetId] = useState("");
  const [items, setItems] = useState<Editor[]>([]);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = items[index];
  const caption = active?.text.trim() ?? "";
  const overBy = active ? caption.length - active.limit : 0;
  const selectedShow = options?.shows.find(show => show.id === eventId) ??
    (!linkedShow && options?.shows.length === 1 ? options.shows[0] : undefined);

  useEffect(() => {
    const controller = new AbortController();
    scopedApiFetch(artistId)<Options>(endpoint, {
      method: "POST", json: { action: "options" }, signal: controller.signal
    }).then(result => {
      if (result.artistId !== artistId) throw new Error();
      if (controller.signal.aborted) return;
      setOptions(result);
      if (!linkedShow) return;
      if (!result.shows.some(show => show.id === linkedShow)) {
        setError("This show is not in the upcoming show list. View its draft in Compose.");
        return;
      }
      setEventId(linkedShow);
      if (linkedGoal === "tickets" || linkedGoal === "share" || linkedGoal === "attendance") setGoal(linkedGoal);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(message(reason));
    });
    return () => controller.abort();
  }, [artistId, retry, linkedShow, linkedGoal]);

  function reset() {
    setItems([]);
    setIndex(0);
    setError("");
  }
  function update(item: Editor) {
    setItems(current => current.map(row => row.accountId === item.accountId ? item : row));
  }
  async function request(action: "preview" | "save") {
    if (busy) return;
    setBusy(true);
    setError("");
    const selection = { action, eventId, goal, assetId: assetId || undefined };
    const send = scopedApiFetch(artistId);
    try {
      if (action === "preview") {
        const result = await send<{ artistId: string; previews: Preview[] }>(endpoint, { method: "POST", json: selection });
        if (result.artistId !== artistId || !result.previews.length || result.previews.some(row => row.eventId !== eventId)) throw new Error();
        setIndex(0);
        setItems(result.previews.map(editor));
      } else if (active) {
        const result = await send<{ artistId: string; preview: Preview }>(endpoint, { method: "POST", json: {
          ...selection, accountId: active.accountId, binding: active.binding, caption: active.text
        } });
        if (result.artistId !== artistId || result.preview.accountId !== active.accountId ||
            result.preview.eventId !== eventId || result.preview.platform !== active.platform || result.preview.history.length !== active.history.length + 1) throw new Error();
        update({ ...editor(result.preview), saved: true });
      }
    } catch (reason) {
      if (reason instanceof ApiHttpError && [401, 402, 403].includes(reason.status)) {
        reset();
        setOptions(undefined);
      }
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Show campaign" className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
      <h2 className="text-lg font-semibold">Show campaign</h2>
      {busy && <p role="status">Checking the show and accounts…</p>}
      {error && (!active || active.blocked) && <p role="alert">{error}</p>}
      {!options ? error === proRequired ? (
        <div className="space-y-2">
          <p>For a free draft, open a confirmed show and choose Promote this show.</p>
          <div className="flex flex-wrap gap-2">
            <a className="sb-btn-secondary inline-flex min-h-11 items-center" href="/operations?tab=events#upcoming-shows">Open Shows</a>
            <a className="inline-flex min-h-11 items-center underline" href="/settings#plan-title">View plan and usage</a>
          </div>
        </div>
      ) : error ? (
        <button type="button" className="sb-btn-secondary" onClick={() => { setError(""); setRetry(retry + 1); }}>Retry</button>
      ) : <p role="status">Checking upcoming shows…</p>
        : !options.accountCount ? (
          <div className="space-y-2">
            {options.shows.length > 1 || (linkedShow && options.shows.length === 1) ? (
              <label className="block">Upcoming show
                <select className="sb-input min-h-11 w-full min-w-0" value={eventId} onChange={event => { reset(); setEventId(event.target.value); }}>
                  <option value="">Choose a show</option>
                  {options.shows.map(s => <option key={s.id} value={s.id}>{s.title} · {s.date}</option>)}
                </select>
              </label>
            ) : selectedShow ? <p>{selectedShow.title} · {selectedShow.date}</p> : (
              <a className="inline-flex min-h-11 items-center underline" href="/operations?tab=events">Confirm a show first</a>
            )}
            {selectedShow && <a className="sb-btn-primary inline-flex min-h-11 items-center" href={showPromotionHref(selectedShow.id)}>Promote this show</a>}
            <p>No active accounts. You can still preview drafts for a confirmed show.</p>
            <a className="inline-flex min-h-11 items-center underline" href="/social?tab=connections">Check Connections</a>
          </div>
        )
        : !options.shows.length ? <p>No upcoming confirmed shows. Confirm a show and its start time first.</p>
        : (
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <label className="block">Upcoming show
              <select className="sb-input min-h-11 w-full min-w-0" value={eventId} onChange={e => { reset(); setEventId(e.target.value); }}>
                <option value="">Choose a show</option>
                {options.shows.map(s => <option key={s.id} value={s.id}>{s.title} · {s.date}</option>)}
              </select>
            </label>
            <label className="block">Goal
              <select className="sb-input min-h-11 w-full" value={goal} onChange={e => { reset(); setGoal(e.target.value); }}>
                <option value="attendance">Share the show date</option>
                <option value="tickets">Share ticket details</option>
                <option value="share">Get more shares</option>
              </select>
            </label>
            <label className="block">Asset
              <select aria-label="Asset" className="sb-input min-h-11 w-full" value={assetId} onChange={e => { reset(); setAssetId(e.target.value); }}>
                <option value="">Text only</option>
                {options.assets.map(a => <option key={a.id} value={a.id}>{a.filename}</option>)}
              </select>
            </label>
            <button type="button" className="sb-btn-secondary" disabled={!eventId} onClick={() => void request("preview")}>Preview drafts</button>
            {active && <>
              {items.filter(row => row.slotConflict).map(row => (
                <p key={row.accountId} role="alert" className="text-[var(--warning)]">
                  {platformNames[row.platform] ?? row.platform} drafts have show times in the same minute. Check existing posts.
                </p>
              ))}
              <div role="tablist" aria-label="Platform previews" className="flex flex-wrap gap-1">
                {items.map((row, i) => (
                  <button type="button" key={row.accountId} role="tab" id={"campaign-" + row.platform}
                    aria-selected={index === i} tabIndex={index === i ? 0 : -1} aria-controls="campaign-panel"
                    className={index === i ? "sb-btn-primary min-w-11 min-h-11" : "sb-btn-ghost min-w-11 min-h-11"}
                    onClick={() => { setIndex(i); setError(""); }}
                    onKeyDown={e => {
                      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
                      e.preventDefault();
                      const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 :
                        (i + (e.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
                      setIndex(next);
                      setError("");
                      document.getElementById("campaign-" + items[next]?.platform)?.focus();
                    }}>{platformNames[row.platform] ?? row.platform}</button>
                ))}
              </div>
              <div id="campaign-panel" role="tabpanel" aria-labelledby={"campaign-" + active.platform} className="space-y-2">
                <p className="font-semibold">{active.title} · {active.date}</p>
                <p>Doors · {active.doors ?? "Unverified"}</p>
                <p>{active.account} · {active.mode}</p>
                <p>Week of {active.weekStart}</p>
                {active.blocked && <p className="text-[var(--text-secondary)]">Confirm the venue allows a public announcement before sharing.</p>}
                <a className="inline-flex min-h-11 items-center underline" href={"/operations/events/" + encodeURIComponent(active.eventId)}>Show source</a>
                <p>Asset · {active.asset ?? "None"} · Rights unverified</p>
                {active.mediaId && <MediaPreview artistId={artistId} key={active.mediaId} id={active.mediaId} kind={active.kind} name={active.asset} />}
                <p>Call to action · {active.cta}</p>
                {active.ticketUrl ? (
                  <details key={active.binding}>
                    <summary className="min-h-11 cursor-pointer py-3">Verified ticket link</summary>
                    <p className="select-all">{active.ticketUrl}</p>
                  </details>
                ) : <p>Ticket link unverified</p>}
                {goal === "tickets" && active.ticketUrl && !active.text.includes(active.ticketUrl) &&
                  <p>The verified link is separate from this caption.</p>}
                <p>Metricool brand {active.blogId ?? "unverified"} · Capacity unknown</p>
                {active.blocked ? !active.slotConflict && <p role="status">Another draft or post already covers this show and platform. Check existing posts.</p> : <>
                  {active.before && <p className="whitespace-pre-wrap">Before · {active.before}</p>}
                  <label className="block">{platformNames[active.platform] ?? active.platform} caption
                    <textarea className="sb-input min-h-11 w-full" rows={6} value={active.text}
                      aria-describedby="campaign-caption-length" aria-invalid={overBy > 0}
                      onChange={e => update({ ...active, text: e.target.value, saved: false })} />
                  </label>
                  <p id="campaign-caption-length" className={overBy > 0 ? "text-[var(--danger)]" : undefined}>
                    {caption.length} of {active.limit}
                    <span role="status">{overBy > 0 && `. ${overBy} character${overBy === 1 ? "" : "s"} over the limit.`}</span>
                  </p>
                  <p className="text-[var(--text-secondary)]">Confirm the venue allows a public announcement before sharing.</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="sb-btn-ghost" disabled={!caption} onClick={() => {
                      if (!navigator.clipboard) return setError("Select the caption and copy it manually.");
                      void navigator.clipboard.writeText(active.text).catch(() => setError("Select the caption and copy it manually."));
                    }}>Copy caption</button>
                    <button type="button" className="sb-btn-ghost" disabled={!caption || !!active.before || active.text.length + energy.length > active.limit}
                      onClick={() => update({ ...active, before: active.text, text: energy + active.text, saved: false })}>More energy</button>
                    {active.before && <button type="button" className="sb-btn-ghost" onClick={() => update({ ...editor(active), text: active.before! })}>Restore</button>}
                    <button type="button" className="sb-btn-primary" disabled={!caption || overBy > 0 ||
                      (active.currentRevision && caption === active.history.at(-1))}
                      onClick={() => void request("save")}>Save draft</button>
                  </div>
                  {error && <p role="alert">{error}</p>}
                  {active.saved && <p role="status">Draft saved · Revision {active.history.length}</p>}
                  {active.history.length > 0 && <details>
                    <summary className="min-h-11 cursor-pointer py-3">Revision history ({active.history.length})</summary>
                    {active.history.map((caption, i) => <p key={i} className="mb-2 whitespace-pre-wrap">Revision {i + 1} · {caption}</p>)}
                  </details>}
                </>}
              </div>
            </>}
          </fieldset>
        )}
    </section>
  );
}

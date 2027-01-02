"use client";

import { bookingSendLabel } from "@/lib/booking-send-label";
import { BookingRecordFocus } from "../booking/booking-record-focus";

import { Badge, SurfaceCard } from "@storyboard/ui";
import { CheckCircle2, MailCheck, Plus, UserRoundPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";
import { track } from "@/lib/observability/analytics";
import { captureBandEvent } from "@/lib/observability/band-events";
import { BuyerContactLinker } from "@/components/buyer-contact-linker";
import {
  bookingTemplateVariables, campaignFollowUpDueAtChanged, campaignFollowUpDueAtWrite,
  showPromotionHref, bandDay, bandDayLabel, bandShortDayLabel, BOOKING_MAX_FOLLOW_UPS, describeTaskDueDate, operatorActionErrorMessage, PITCH_DRAFT_SAFETY_COPY, splitPitchTemplate, starterPitchTemplates, type BookingTemplateValues
} from "@storyboard/shared";
import { ConfirmPitchForm } from "./confirm-pitch-form";
import { PitchTemplates } from "./pitch-templates";
import type {
  BookingCampaign,
  BookingMarketSprint,
  BookingCampaignRecipient,
  BookingProfileResponse,
  BookingProspect,
  Contact,
  DocumentTemplate
} from "@/lib/types";

type Preview = {
  recipientId: string;
  to: string;
  subject: string;
  body: string;
  followUpDueAt: string;
};

type PreparedCampaign = {
  approval: { actionType: string };
  previews: Preview[];
};

const campaignStatusLabels: Record<BookingCampaign["status"], string> = {
  draft: "Draft",
  active: "In progress",
  closed: "Closed"
};

const recipientStatusLabels: Record<BookingCampaignRecipient["status"], string> = {
  needs_contact: "Needs a booking email",
  ready: "Ready",
  approval_requested: "Waiting for approval",
  drafted: "Draft created",
  sent: "Check Sent",
  replied: "Replied",
  declined: "Declined",
  booked: "Booked"
};

const bookingProfileError = [
  /^Complete the booking profile before continuing: /,
  "Save your home city, genre, venue size, and booking pitch on this page, then request draft review."
] as const;

const missingFactLabels: Record<string, string> = {
  "home market": "your home city",
  "at least one genre": "a genre",
  "target capacity range": "minimum and maximum venue capacity",
  "booking pitch": "a short booking pitch"
};

export function BookingCampaignsClient({
  artistId,
  isOwner,
  pitchTemplates,
  previewValues,
  bookingProfile = null,
  profileLoadError: profileLoadFailed = false,
  initialCampaigns,
  qualifiedProspects,
  contacts,
  sprints,
  accessState,
  campaignsLoaded,
  loadError,
  lockDraftOnly = false,
  firstRunPitch = false,
  firstRunTemplate = false
}: {
  artistId: string | null;
  isOwner: boolean;
  pitchTemplates: DocumentTemplate[] | undefined;
  previewValues: BookingTemplateValues | undefined;
  bookingProfile?: BookingProfileResponse | null;
  profileLoadError?: boolean;
  initialCampaigns: BookingCampaign[];
  qualifiedProspects: BookingProspect[];
  contacts: Contact[];
  sprints: BookingMarketSprint[];
  accessState: "manage" | "read_only" | "unavailable";
  campaignsLoaded: boolean;
  loadError: string | null;
  lockDraftOnly?: boolean;
  firstRunPitch?: boolean;
  firstRunTemplate?: boolean;
}) {
  const canManage = Boolean(artistId) && accessState === "manage" && campaignsLoaded && !loadError;
  // An unread profile is unknown, not empty: a blank form here could overwrite saved facts.
  const profileLoadError = profileLoadFailed || !bookingProfile;
  const profileReady = Boolean(bookingProfile?.ready) && !profileLoadError;
  const apiFetch = scopedApiFetch(canManage ? artistId : null);
  const router = useRouter();
  const [form, setForm] = useState({
    name: firstRunPitch ? "First booking pitch" : "",
    defaultFollowUpDays: "7",
    deliveryMode: "draft_only" as "draft_only" | "send_on_execution",
    marketSprintId: ""
  });
  const firstPitch = pitchTemplates?.find((template) => template.kind === "pitch_first");
  const followUp = pitchTemplates?.find((template) => template.kind === "pitch_followup");
  const firstPitchOption = {
    id: firstPitch?.id ?? "starter",
    name: firstPitch ? `${firstPitch.name} (first pitch, v${firstPitch.version})` : "Built-in first pitch",
    ...splitPitchTemplate("pitch_first", firstPitch?.bodyTemplate ?? starterPitchTemplates[0].bodyTemplate)
  };
  const pitchOptions = [
    firstPitchOption,
    ...(followUp ? [{
      id: followUp.id,
      name: `${followUp.name} (follow-up, v${followUp.version})`,
      ...splitPitchTemplate("pitch_followup", followUp.bodyTemplate)
    }] : [])
  ];
  const [savedFirstDraft, setSavedFirstDraft] = useState(false);
  const firstDraftSaved = savedFirstDraft || initialCampaigns.some((campaign) => campaign.deliveryMode === "draft_only");
  const [pitchDraft, setPitchDraft] = useState<typeof firstPitchOption | null>(null);
  const pitch = pitchDraft ?? firstPitchOption;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [previews, setPreviews] = useState<Preview[]>([]);
  const [previewDeliveryMode, setPreviewDeliveryMode] = useState<"draft_only" | "send_on_execution">("draft_only");

  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (busy || (firstRunPitch && firstDraftSaved)) return;
    if (!canManage) {
      setError(
        "Could not check your access or load campaigns. Refresh the page before creating a draft."
      );
      return;
    }
    setBusy("create");
    setError(null);
    setAnnouncement("");
    const deliveryMode = (lockDraftOnly || firstRunPitch) ? "draft_only" : form.deliveryMode;
    try {
      const created = await apiFetch<{ id?: string } | undefined>("/booking-campaigns", {
        method: "POST",
        json: {
          name: form.name,
          subjectTemplate: pitch.subjectTemplate,
          bodyTemplate: pitch.bodyTemplate,
          defaultFollowUpDays: Number(form.defaultFollowUpDays),
          deliveryMode,
          marketSprintId: form.marketSprintId || null
        }
      });
      if (deliveryMode === "draft_only") {
        captureBandEvent("booking_draft_created", { surface: "booking", action: "create" });
        if (artistId) track("pitch_drafted", { band_id: artistId, campaign_id: created?.id });
      }
      setForm({ ...form, name: "", deliveryMode: "draft_only" });
      setPitchDraft(null);
      if (firstRunPitch) setSavedFirstDraft(true);
      setAnnouncement(`Campaign created: ${form.name}.`);
      router.refresh();
    } catch (caught) {
      setError(operatorActionErrorMessage(caught,
        "Could not check whether the campaign was saved. Refresh the page and look for it before creating another.", [
          bookingProfileError,
          ["Booking market sprint not found", "Refresh the page and choose a market list again."]
        ]));
    } finally {
      setBusy(null);
    }
  }

  async function addRecipient(campaignId: string, prospectId: string) {
    setBusy(`add-${campaignId}`);
    setError(null);
    try {
      await apiFetch(`/booking-campaigns/${campaignId}/recipients`, {
        method: "POST",
        json: { prospectId }
      });
      router.refresh();
    } catch (caught) {
      setError(operatorActionErrorMessage(caught,
        "Could not add that venue. Refresh the campaign, then choose a venue from the updated list.", [
          bookingProfileError,
          ["A campaign may contain at most 25 recipients", "This campaign is full. Start another draft for additional venues."],
          ["Recipients can only be changed while a campaign is an unprepared draft", "This campaign is already further along. Open its approval or add the venue to a different draft."]
        ]));
    } finally {
      setBusy(null);
    }
  }

  async function prepare(campaignId: string) {
    setBusy(`prepare-${campaignId}`);
    setError(null);
    setAnnouncement("");
    try {
      const result = await apiFetch<PreparedCampaign>(
        `/booking-campaigns/${campaignId}/prepare-approval`,
        { method: "POST", json: {} }
      );
      setPreviews(result.previews);
      setAnnouncement(result.previews.length ? "Campaign approval requested. The drafts are ready for review." : "Campaign approval requested.");
      setPreviewDeliveryMode(result.approval.actionType === "outbound_email_send_batch" ? "send_on_execution" : "draft_only");
      router.refresh();
    } catch (caught) {
      setError(operatorActionErrorMessage(caught,
        "Could not check whether the approval was prepared. Open Approvals to see if it is there before trying again.", [
          bookingProfileError,
          ["Choose one or more ready recipients with an email address", "Link a booking email to at least one venue in the draft, then try again."],
          ["The saved recipient changed. Check the venue's email address and prepare a new campaign for it.", "The saved email address could not be verified. Check the venue's email address and prepare a new campaign for that venue."],
          [/(?:is|are) marked do not contact\. Nothing was prepared\.$/, "The draft includes a venue marked Do not contact. Check the venue list and prepare a separate draft for venues you can contact."],
          [/^(?:One recipient has|\d+ recipients have) opted out of booking email\. Nothing was prepared\.$/, "A recipient opted out. Prepare a separate draft with recipients who can receive booking email."]
        ]));
      // Someone may have cleared a fact since this page loaded. Reload so the facts form appears. Only then:
      // a refresh while offline can leave the page and lose the warning about an unknown result.
      if (caught && typeof caught === "object" && "message" in caught && bookingProfileError[0].test(String(caught.message))) router.refresh();
    } finally {
      setBusy(null);
    }
  }

  async function updateRecipient(
    campaignId: string,
    recipientId: string,
    json: Record<string, unknown>
  ) {
    setBusy(`recipient-${recipientId}`);
    setError(null);
    try {
      await apiFetch(`/booking-campaigns/${campaignId}/recipients/${recipientId}`, {
        method: "PATCH",
        json
      });
      router.refresh();
    } catch (caught) {
      setError(operatorActionErrorMessage(caught,
        "Could not check whether the recipient change was saved. Refresh the campaign before trying again.", [
          ["Recipient links cannot change after an approval batch has been prepared", "This campaign already has an approval. Review it in Approvals before making a separate draft."]
        ]));
    } finally {
      setBusy(null);
    }
  }

  // A full navigation can reach the page shell before the campaign sections stream in.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id !== "new-campaign" && id !== "first-pitch-template" && id !== "follow-ups-heading") return;
    // Get started asks for missing booking facts before the first pitch.
    const facts = firstRunPitch && id === "new-campaign" ? document.getElementById("pitch-booking-facts") : null;
    (facts ?? document.getElementById(id))?.scrollIntoView({ block: "start" });
  }, [firstRunPitch]);

  const alerts = <>
      <p role="status" className="sr-only">{announcement}</p>
      {loadError ? <p role="alert" className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">{loadError}<button type="button" className="sb-btn-secondary ml-2" onClick={() => router.refresh()}>Retry loading</button></p> : null}
      {error ? <p role="alert" className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
  </>;
  const templates = artistId && accessState === "manage"
    ? <PitchTemplates artistId={artistId} isOwner={isOwner} templates={pitchTemplates} previewValues={previewValues} firstRun={firstRunTemplate} />
    : null;
  if (firstRunTemplate) return <div className="space-y-4">{alerts}{templates}</div>;
  const factsCard = canManage ? (
    profileLoadError ? (
      <SurfaceCard>
        <p role="alert" className="text-sm">Could not load the booking facts for this band. Refresh the page before requesting draft review.</p>
        <button type="button" className="sb-btn-secondary mt-3" onClick={() => router.refresh()}>Retry loading</button>
      </SurfaceCard>
    ) : !profileReady ? (
      <BookingPitchFactsForm artistId={artistId} profile={bookingProfile} />
    ) : null
  ) : null;
  if (firstRunPitch && firstDraftSaved && campaignsLoaded) {
    return (
      <div className="space-y-4">
        {alerts}
        {factsCard}
        <SurfaceCard id="new-campaign" className="scroll-mt-20">
          <p role="status" className="font-semibold">{savedFirstDraft ? "Your pitch draft is saved. Nothing has been sent." : "Your workspace already has a pitch draft."}</p>
          <a href="/booking-campaigns" className="sb-btn-secondary mt-3">View pitch campaigns</a>
        </SurfaceCard>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-6">
      {alerts}
      {factsCard}
      {previews.length > 0 ? <SurfaceCard><div className="flex items-center gap-2"><MailCheck className="h-4 w-4 text-[var(--accent)]" /><h2 className="text-sm font-semibold text-[var(--text-primary)]">Personalized email preview</h2></div><p className="mt-1 text-xs text-[var(--text-muted)]">{previewDeliveryMode === "send_on_execution" ? "These messages are waiting in Approvals. Choose Approve and send to send the batch now, or Approve only and choose Carry out when ready." : "These messages are waiting in Approvals. Execution creates Gmail drafts only. If Approvals offers Approve and send, choosing it changes the batch to send email."}</p><div className="mt-4 space-y-3">{previews.map((preview) => <div key={preview.recipientId} className="rounded-xl border border-[var(--border)] bg-[var(--surface-0)] p-3"><p className="text-xs text-[var(--text-muted)]">To: {preview.to}</p><p className="mt-1 font-medium text-[var(--text-primary)]">{preview.subject}</p><pre className="mt-2 whitespace-pre-wrap font-sans text-sm text-[var(--text-secondary)]">{preview.body}</pre><p className="mt-2 text-xs text-[var(--text-muted)]">Follow up: {(() => { const due = describeTaskDueDate(preview.followUpDueAt); return due ? `${due.label}${due.timing === "past" ? " (overdue)" : due.timing === "today" ? " (today)" : ""}` : "date unavailable"; })()}</p></div>)}</div><a className="sb-btn-secondary mt-4" href="/approvals"><CheckCircle2 className="h-4 w-4" />Open Approvals</a></SurfaceCard> : null}

      {!firstRunPitch && campaignsLoaded && initialCampaigns.length > 0 && (
        <div className="space-y-5">
          <h2 className="text-2xl font-semibold tracking-tight">Saved campaigns</h2>
          <BookingRecordFocus prefix="campaign-" />
          {initialCampaigns.map((campaign) => (
            <CampaignCard
              key={campaign.id}
              artistId={artistId}
              campaign={campaign}
              qualifiedProspects={qualifiedProspects}
              contacts={contacts}
              busy={busy}
              accessState={canManage ? "manage" : accessState === "read_only" ? "read_only" : "unavailable"}
              onAdd={addRecipient}
              onPrepare={prepare}
              onUpdateRecipient={updateRecipient}
              profileReady={profileReady}
              profileLoadError={profileLoadError}
            />
          ))}
        </div>
      )}
      {canManage ? <SurfaceCard id="new-campaign" className="scroll-mt-20">
        <div>
          <h2 className="text-lg font-semibold">{firstRunPitch ? "Write your pitch" : "New campaign draft"}</h2>
          <p id="campaign-template-help" className="mt-1 text-xs text-[var(--text-muted)]">
            {firstRunPitch ? "Text in braces fills in band or venue details when a recipient is chosen later." :
              "Save one draft, then choose up to 25 recipients. BandDuder fills in the text in braces for each person."}
          </p>
        </div>
        <form className="mt-5 grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2" onSubmit={(event) => void create(event)}>
          <label className="block"><span className="sb-label">Campaign name</span><input required className="sb-input mt-1.5" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="First booking outreach" /></label>
          <label className="block"><span className="sb-label">Start from template</span>
            <select className="sb-select mt-1.5" value={pitch.id} onChange={(event) => {
              const selected = pitchOptions.find((option) => option.id === event.target.value);
              if (selected) setPitchDraft(selected);
            }}>
              {pitchOptions.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
              {pitchDraft && !pitchOptions.some((option) => option.id === pitchDraft.id)
                ? <option value={pitchDraft.id}>{pitchDraft.name} (in this draft)</option> : null}
            </select>
          </label>
          <div className={firstRunPitch ? "md:col-span-2" : "grid min-w-0 grid-cols-1 gap-3 md:col-span-2 md:grid-cols-[minmax(0,1fr)_160px]"}><label className="block"><span className="sb-label">Subject template</span><input required maxLength={240} className="sb-input mt-1.5" value={pitch.subjectTemplate} onChange={(event) => setPitchDraft({ ...pitch, subjectTemplate: event.target.value })} /></label>{!firstRunPitch && <label className="block"><span className="sb-label">Days to follow up</span><input required min="1" max="90" type="number" className="sb-input mt-1.5" value={form.defaultFollowUpDays} onChange={(event) => setForm({ ...form, defaultFollowUpDays: event.target.value })} /></label>}</div>
          {firstRunPitch ? null : lockDraftOnly ? (
            <p className="text-sm text-[var(--text-secondary)]" data-testid="weekly-loop-draft-only">This weekly campaign creates Gmail drafts only. After approval, choose Carry out to create the drafts.</p>
          ) : (
            <div>
              <label className="sb-label" htmlFor="campaign-delivery">Delivery after approval</label>
              <select id="campaign-delivery" aria-describedby="campaign-delivery-help" className="sb-select mt-1.5" value={form.deliveryMode} onChange={(event) => setForm({ ...form, deliveryMode: event.target.value as typeof form.deliveryMode })}><option value="draft_only">Create Gmail drafts only</option><option value="send_on_execution">Send when I choose Carry out</option></select>
              <p id="campaign-delivery-help" className="mt-1 block text-xs text-[var(--text-muted)]">Review each message in Approvals. Sending requires a separate action.</p>
            </div>
          )}
          {!firstRunPitch && sprints.length > 0 && <label className="block min-w-0"><span className="sb-label">Market list (optional)</span><select className="sb-select mt-1.5" value={form.marketSprintId} onChange={(event) => setForm({ ...form, marketSprintId: event.target.value })}><option value="">Unassigned</option>{sprints.map((sprint) => <option key={sprint.id} value={sprint.id}>{sprint.name}</option>)}</select></label>}
          <label className="block min-w-0 md:col-span-2"><span className="sb-label">Email template</span><textarea required aria-describedby="campaign-template-help" maxLength={12_000} className="sb-input mt-1.5 min-h-48 text-sm" value={pitch.bodyTemplate} onChange={(event) => setPitchDraft({ ...pitch, bodyTemplate: event.target.value })} /></label>
          {!firstRunPitch && (
            <details className="text-sm text-[var(--text-secondary)] md:col-span-2">
              <summary className="min-h-11 cursor-pointer content-center font-medium">What can I put in braces?</summary>
              <p>{bookingTemplateVariables.map((name) => `{{${name}}}`).join(", ")}</p>
            </details>
          )}
          <div className="md:col-span-2">
            <p className="mb-2 text-sm">{PITCH_DRAFT_SAFETY_COPY}</p>
            <button className="sb-btn-primary" disabled={busy === "create"} type="submit"><Plus className="h-4 w-4" />{firstRunPitch ? "Create pitch draft" : "Create campaign draft"}</button>
          </div>
        </form>
      </SurfaceCard> : !campaignsLoaded ? <SurfaceCard><p className="text-sm text-[var(--text-muted)]">Refresh the page to load campaigns before creating a draft.</p></SurfaceCard> : accessState === "read_only" ? <SurfaceCard><p className="text-sm text-[var(--text-muted)]">You can view campaigns. Ask a band member or owner to make changes or prepare an approval.</p></SurfaceCard> : <SurfaceCard><p className="text-sm text-[var(--text-muted)]">Refresh the page to load campaigns and check your band access.</p></SurfaceCard>}

      {!firstRunPitch && templates}
    </div>
  );
}

function CampaignCard({
  artistId,
  campaign,
  qualifiedProspects,
  contacts,
  busy,
  accessState,
  onAdd,
  onPrepare,
  onUpdateRecipient,
  profileReady,
  profileLoadError
}: {
  artistId: string | null;
  campaign: BookingCampaign;
  qualifiedProspects: BookingProspect[];
  contacts: Contact[];
  busy: string | null;
  accessState: "manage" | "read_only" | "unavailable";
  onAdd: (campaignId: string, prospectId: string) => Promise<void>;
  onPrepare: (campaignId: string) => Promise<void>;
  onUpdateRecipient: (
    campaignId: string,
    recipientId: string,
    json: Record<string, unknown>
  ) => Promise<void>;
  profileReady: boolean;
  profileLoadError: boolean;
}) {
  const [prospectId, setProspectId] = useState("");
  const canManage = accessState === "manage";
  const headingId = `campaign-${campaign.id}`;
  const available = campaign.recipients.length >= 25
    ? []
    : qualifiedProspects.filter((prospect) => !campaign.recipients.some((recipient) => recipient.prospect.id === prospect.id));
  const initialReady = canManage && campaign.status === "draft" && campaign.recipients.some((recipient) => recipient.status === "ready");
  const replacementReady = canManage && Boolean(campaign.approvalState?.canPrepareReplacement);
  const canPrepareInitial = profileReady && initialReady;
  const canPrepareReplacement = profileReady && replacementReady;
  const waitsForFacts = !profileReady && (initialReady || replacementReady);
  const sendRejected = campaign.approvalState?.lifecycleStage === "send_rejected";
  const replacementLabel = sendRejected ? "Prepare new approval" : "Prepare replacement approval";
  const requiresRepair = Boolean(campaign.approvalState?.requiresRepair);
  const executionInProgress = campaign.approvalState?.lifecycleStage === "execution_in_progress";
  const unresolvedProviderOutcome = campaign.approvalState?.lifecycleStage === "execution_unknown" || campaign.approvalState?.lifecycleStage === "failed_needs_reconciliation";
  return (
    <article aria-labelledby={headingId}>
      <SurfaceCard className="shadow-none!">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={headingId} className="text-base font-semibold text-[var(--text-primary)]">{campaign.name}</h2>
              <Badge variant={campaign.status === "draft" ? "accent" : campaign.status === "active" ? "warning" : "neutral"}>{campaignStatusLabels[campaign.status] ?? "Status unavailable"}</Badge>
            </div>
            <p className="mt-1 text-xs text-[var(--text-muted)]">{campaign.recipients.length}/25 recipients · {campaign.deliveryMode === "send_on_execution" ? "Send when you choose Carry out" : "Create drafts when you choose Carry out"} · follow up after {campaign.defaultFollowUpDays} days</p>
          </div>
          {canPrepareInitial || canPrepareReplacement ? (
            <button aria-label={canPrepareReplacement ? `${replacementLabel} for ${campaign.name}` : `Request draft review for ${campaign.name}`} type="button" className="sb-btn-primary" disabled={busy === `prepare-${campaign.id}`} onClick={() => void onPrepare(campaign.id)}>
              <MailCheck className="h-4 w-4" />{canPrepareReplacement ? replacementLabel : "Request draft review"}
            </button>
          ) : campaign.approvalRequestId ? <a className="sb-btn-secondary" href="/approvals">View approval</a>
            : !canManage ? <Badge variant="neutral">{accessState === "read_only" ? "Read only" : "Access unavailable"}</Badge> : null}
        </div>
        {waitsForFacts ? (
          <p role="status" className="mt-3 text-sm text-[var(--text-secondary)]">{profileLoadError
            ? "The booking facts did not load. Choose Retry loading above before requesting draft review. Nothing is sent."
            : "Save the booking facts above, then request draft review. Nothing is sent."}</p>
        ) : null}
        {requiresRepair ? (
          <div role="status" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">
            <p>Something was already done for this batch. Check Gmail for sent messages or drafts. Add a task for any follow-up or booking record you need to update.</p>
            <a className="sb-btn-secondary mt-2 w-fit" href="/tasks">Track manual follow-up</a>
          </div>
        ) : executionInProgress ? (
          <p role="status" className="mt-3 rounded-lg border border-blue-500/25 bg-blue-500/10 p-3 text-xs text-blue-100">Gmail may still be working on this batch. Wait and check its result in Approvals.</p>
        ) : unresolvedProviderOutcome ? (
          <p role="status" className="mt-3 rounded-lg border border-red-500/25 bg-red-500/10 p-3 text-xs text-red-100">The result for this batch is unknown. Check Gmail and record what happened in Approvals before preparing another request.</p>
        ) : sendRejected ? (
          <p role="status" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">
            Gmail rejected one or more emails in this batch.{" "}
            {canPrepareReplacement
              ? "Choose Prepare new approval to preview only the rejected emails. Sending requires a separate approval and send action."
              : accessState === "read_only"
                ? "Ask a band owner or member to prepare a new approval for the rejected emails."
                : waitsForFacts ? "You can then preview only the rejected emails."
                : "Refresh the campaign to check whether you can prepare a new approval."}
          </p>
        ) : canPrepareReplacement ? (
          <p role="status" className="mt-3 rounded-lg border border-cyan-500/25 bg-cyan-500/10 p-3 text-xs text-cyan-100">The previous request is closed. Choose Prepare replacement approval to review a new request.</p>
        ) : null}
        {canManage && campaign.status === "draft" && campaign.recipients.length >= 25 ? <p role="status" className="mt-3 text-xs text-[var(--text-muted)]">This campaign is full. Start another draft to add more venues.</p> : null}
        {canManage && campaign.status === "draft" && available.length > 0 ? <div className="mt-4 flex flex-col gap-2 sm:flex-row"><select aria-label={`Prospect for ${campaign.name}`} className="sb-select min-w-0 flex-1" value={prospectId} onChange={(event) => setProspectId(event.target.value)}><option value="">Add a qualified prospect</option>{available.map((prospect) => <option key={prospect.id} value={prospect.id}>{prospect.name} · {prospect.city}</option>)}</select><button aria-label={`Add recipient to ${campaign.name}`} type="button" className="sb-btn-secondary" disabled={!prospectId || busy === `add-${campaign.id}`} onClick={() => { void onAdd(campaign.id, prospectId); setProspectId(""); }}><UserRoundPlus className="h-4 w-4" />Add recipient</button></div> : null}
        <div className="mt-4 space-y-4">{(() => {
          const groups: Array<[string, BookingCampaignRecipient["status"][]]> = [
            ["Needs you", ["needs_contact", "ready", "approval_requested", "drafted"]],
            ["Check Sent", ["sent"]],
            ["They replied", ["replied"]],
            ["Closed", ["declined", "booked"]]
          ];
          const known = new Set(groups.flatMap(([, statuses]) => statuses));
          const leftover = campaign.recipients.filter((recipient) => !known.has(recipient.status));
          return [
            ...groups.map(([heading, statuses]) => {
              const rows = campaign.recipients.filter((recipient) => statuses.includes(recipient.status));
              if (rows.length === 0) return null;
              return (
                <section key={heading} className="space-y-2">
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">{heading}</h3>
                  {rows.map((recipient) => <RecipientRow key={recipient.id} artistId={artistId} campaign={campaign} recipient={recipient} contacts={contacts} busy={busy} canManage={canManage} onUpdate={onUpdateRecipient} />)}
                </section>
              );
            }),
            leftover.length === 0 ? null : (
              <section key="Check campaign" className="space-y-2">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">Check campaign</h3>
                {leftover.map((recipient) => <RecipientRow key={recipient.id} artistId={artistId} campaign={campaign} recipient={recipient} contacts={contacts} busy={busy} canManage={canManage} onUpdate={onUpdateRecipient} />)}
              </section>
            )
          ];
        })()}{campaign.recipients.length === 0 ? <p className="rounded-lg border border-dashed border-[var(--border)] px-3 py-4 text-sm text-[var(--text-muted)]">Add a venue you marked as qualified in Find shows. Link a booking email before requesting approval.</p> : null}</div>
      </SurfaceCard>
    </article>
  );
}

const draftHistoryLabels: Record<string, string> = {
  pending: "Waiting for review", approved: "Approved", expired: "Cancelled",
  rejected: "Rejected", executed: "Draft created", failed: "Check Approvals"
};

function RecipientRow({ artistId, campaign, recipient, contacts, busy, canManage, onUpdate }: { artistId: string | null; campaign: BookingCampaign; recipient: BookingCampaignRecipient; contacts: Contact[]; busy: string | null; canManage: boolean; onUpdate: (campaignId: string, recipientId: string, json: Record<string, unknown>) => Promise<void> }) {
  const [date, setDate] = useState(recipient.followUpDueAt?.slice(0, 10) ?? "");
  useEffect(() => {
    setDate(recipient.followUpDueAt?.slice(0, 10) ?? "");
  }, [recipient.followUpDueAt]);
  const apiFetch = scopedApiFetch(artistId);
  const router = useRouter();
  const [manualAt, setManualAt] = useState(recipient.manualSendReportedAt ?? null);
  const [confirmManual, setConfirmManual] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  useEffect(() => { setManualAt(recipient.manualSendReportedAt ?? null); }, [recipient.manualSendReportedAt]);

  async function recordManual(undo = false) {
    if (manualBusy) return;
    setManualBusy(true);
    setManualError(null);
    try {
      const result = await apiFetch<{ manualSendReportedAt: string | null }>(
        `/booking-campaigns/${campaign.id}/recipients/${recipient.id}/manual-send`,
        undo ? { method: "DELETE" } : { method: "POST", json: { confirmed: true } }
      );
      setManualAt(result.manualSendReportedAt);
      setConfirmManual(false);
      setConfirmRemove(false);
      router.refresh();
    } catch (caught) {
      setManualError(operatorActionErrorMessage(caught, "Could not save the manual send record. Refresh before trying again."));
    } finally {
      setManualBusy(false);
    }
  }
  const label = recipient.status === "sent" ? bookingSendLabel(recipient.sendEvidence)
    : manualAt && recipient.status === "drafted" ? "Manual send reported"
    : recipientStatusLabels[recipient.status] ?? "Status unavailable";
  const headingId = `campaign-recipient-${recipient.id}`;
  const [confirming, setConfirming] = useState(false);
  const [savedEventId, setSavedEventId] = useState<string | null>(null);
  const eventId = savedEventId ?? (recipient.status === "booked" ? recipient.opportunity?.event?.id : null);
  const history = recipient.followUpHistory ?? [];
  const canSchedule = canManage && !recipient.followUpOptedOut && campaign.status !== "closed" &&
    (recipient.status === "drafted" || recipient.status === "sent") &&
    (recipient.followUpCount ?? 0) < BOOKING_MAX_FOLLOW_UPS &&
    (history.at(-1)?.status !== "expired" || recipient.followUpSchedulable);
  const saving = busy === `recipient-${recipient.id}`;
  const due = describeTaskDueDate(recipient.followUpDueAt);
  const canSetOutcome = canManage && (recipient.status === "drafted" || recipient.status === "sent" || recipient.status === "replied");
  const showForm = confirming && canSetOutcome && !eventId;
  const venuePitch = recipient.prospect.kind === "venue" || recipient.prospect.venueId || recipient.opportunity?.venueId;
  return <article aria-labelledby={headingId} className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] py-3 first-of-type:border-t-0 first-of-type:pt-0">
    <div className="min-w-0 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <p id={headingId} className="font-medium text-[var(--text-primary)]">{recipient.prospect.name}</p>
        {!showForm && <Badge variant={recipient.status === "drafted" ? "warning" : recipient.status === "ready" ? "success" : "neutral"}>
          {eventId ? "Show confirmed" : label}
        </Badge>}
      </div>
      {!showForm && !eventId && <>
        <p className="mt-1 text-xs text-[var(--text-muted)]">{recipient.contact?.email ?? "No booking email saved."}</p>
        {recipient.contact?.email ? <p className="mt-1 text-xs text-[var(--text-muted)]">Check this saved email before using it.</p> : null}
      </>}
      {recipient.status === "booked" && !eventId ? <p className="mt-1 text-xs text-[var(--text-muted)]">Recorded as booked. Confirm the show in Band Operations before promoting it.</p> : null}
    </div>
    {recipient.followUpOptedOut && <p className="w-full text-sm text-[var(--text-secondary)]">Follow-ups stopped. This contact opted out.</p>}
    {!showForm && history.length > 0 && (
      <details className="w-full text-sm text-[var(--text-secondary)]">
        <summary className="min-h-11 cursor-pointer content-center font-medium">Follow-up history</summary>
        <ol className="mt-2 space-y-2">
          {history.map(item => (
            <li key={item.step}>
              Draft {item.step} prepared {bandShortDayLabel(bandDay(new Date(item.preparedAt), campaign.followUpTimeZone))} · {draftHistoryLabels[item.status] ?? "Check Approvals"}
            </li>
          ))}
        </ol>
      </details>
    )}
    {eventId ? <a className="sb-btn-secondary min-h-11" href={showPromotionHref(eventId)}>Review promotion drafts</a>
      : showForm ? (
        <ConfirmPitchForm artistId={artistId} campaignId={campaign.id} recipient={recipient}
          onCancel={() => setConfirming(false)}
          onSaved={(id) => { setSavedEventId(id); setConfirming(false); router.refresh(); }} />
      ) : <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
    {recipient.status === "sent" && recipient.sendEvidence !== "verified" && (
      <p className="text-sm text-[var(--text-secondary)]">
        {recipient.sendEvidence === "simulation" ? "This was a simulation. No email went out from this test."
          : "Check the original mailbox before contacting this venue again. We couldn’t verify the send."}
      </p>
    )}
    {manualAt && <span className="text-xs text-[var(--text-muted)]">Manually sent, reported by a member</span>}
    {canManage && manualAt && (confirmRemove
      ? <div className="space-y-2">
          <p className="text-sm">Removing this report may allow another pitch. Continue only if the report was incorrect.</p>
          <button type="button" className="sb-btn-secondary" disabled={manualBusy} onClick={() => void recordManual(true)}>Confirm removal</button>
          <button type="button" className="sb-btn-secondary" disabled={manualBusy} onClick={() => setConfirmRemove(false)}>Cancel</button>
        </div>
      : <button type="button" aria-label={`Remove manual send report for ${recipient.prospect.name}`} className="sb-btn-secondary" disabled={manualBusy} onClick={() => setConfirmRemove(true)}>Remove report</button>)}
    {canManage && recipient.status === "drafted" && !manualAt && (confirmManual
      ? <div className="space-y-2">
          <p className="text-sm">Confirm only after you sent this draft from Gmail. This records your report and sends no email.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="sb-btn-primary" disabled={manualBusy} onClick={() => void recordManual()}>I already sent it</button>
            <button type="button" className="sb-btn-secondary" disabled={manualBusy} onClick={() => setConfirmManual(false)}>Cancel</button>
          </div>
        </div>
      : <button type="button" aria-label={`Record manual send for ${recipient.prospect.name}`} className="sb-btn-secondary max-w-full" onClick={() => setConfirmManual(true)}>Record manual send</button>)}
    {manualError && <p role="alert" className="text-sm text-[var(--danger)]">{manualError}</p>}
    {canManage && recipient.status === "needs_contact" && campaign.status === "draft" ? <BuyerContactLinker artistId={artistId} prospectId={recipient.prospect.id} contacts={contacts} onLinked={(contact) => onUpdate(campaign.id, recipient.id, { contactId: contact.id })} /> : null}
    {canSchedule && (
      <div className="flex w-full min-w-0 flex-wrap items-end gap-2 text-sm">
        <label className="min-w-0 max-w-full">
          <span className="sb-label">{recipient.followUpDueAt ? "Follow-up date" : "Resume on"}</span>
          <input aria-label={recipient.followUpDueAt ? `Follow-up date for ${recipient.prospect.name}` : `Resume on a date for ${recipient.prospect.name}`} type="date" disabled={saving}
            className="sb-input mt-1 w-40 min-w-0 max-w-full" value={date}
            onChange={event => setDate(event.target.value)}
            onBlur={event => {
              const date = event.currentTarget.value;
              if (campaignFollowUpDueAtChanged(recipient.followUpDueAt, date)) {
                void onUpdate(campaign.id, recipient.id, { followUpDueAt: campaignFollowUpDueAtWrite(date) });
              }
            }} />
        </label>
        {recipient.followUpDueAt ? <>
          <button type="button" className="min-h-11 font-medium text-[var(--text-secondary)] underline hover:text-[var(--text-primary)] disabled:opacity-50" disabled={saving}
            aria-label={`Pause follow-ups for ${recipient.prospect.name}`}
            onClick={() => void onUpdate(campaign.id, recipient.id, { followUpDueAt: null })}>Pause follow-ups</button>
          {due && <span className="w-full text-[var(--text-secondary)]" data-testid={`campaign-followup-${recipient.id}`}>
            Follow-up {bandDayLabel(recipient.followUpDueAt.slice(0, 10))}{due.timing === "past" ? " (overdue)" : due.timing === "today" ? " (today)" : ""}
          </span>}
        </> : <p className="w-full text-[var(--text-secondary)]">Follow-ups paused. Choose a date to resume.</p>}
      </div>
    )}
    {canSetOutcome ? <><button aria-label={`Mark ${recipient.prospect.name} as replied`} type="button" className="sb-btn-secondary py-2 text-xs" disabled={busy === `recipient-${recipient.id}`} onClick={() => void onUpdate(campaign.id, recipient.id, { status: "replied" })}>Replied</button><button aria-label={`Mark ${recipient.prospect.name} as declined`} type="button" className="sb-btn-secondary py-2 text-xs" disabled={busy === `recipient-${recipient.id}`} onClick={() => void onUpdate(campaign.id, recipient.id, { status: "declined" })}>Declined</button>
      {venuePitch ? (
        <button type="button" className="sb-btn-secondary min-h-11 text-xs" disabled={busy === `recipient-${recipient.id}`}
          aria-label={`${recipient.prospect.name} said yes`} onClick={() => setConfirming(true)}>Said yes</button>
      ) : (
        <button aria-label={`Mark ${recipient.prospect.name} as booked`} type="button" className="sb-btn-secondary py-2 text-xs"
          disabled={busy === `recipient-${recipient.id}`} onClick={() => void onUpdate(campaign.id, recipient.id, { status: "booked" })}>Booked</button>
      )}
    </> : null}</div>}
  </article>;
}

function BookingPitchFactsForm({
  artistId,
  profile
}: {
  artistId: string | null;
  profile: BookingProfileResponse | null;
}) {
  const router = useRouter();
  const saved = profile?.profile;
  const [homeCity, setHomeCity] = useState(saved?.homeCity ?? "");
  const [genres, setGenres] = useState(saved?.genres.join(", ") ?? "");
  const [targetCapacityMin, setTargetCapacityMin] = useState(saved?.targetCapacityMin?.toString() ?? "");
  const [targetCapacityMax, setTargetCapacityMax] = useState(saved?.targetCapacityMax?.toString() ?? "");
  const [bookingPitch, setBookingPitch] = useState(saved?.bookingPitch ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = new Intl.ListFormat("en-US").format(
    (profile?.missing ?? ["home market", "at least one genre", "target capacity range", "booking pitch"])
      .map((item) => missingFactLabels[item] ?? item)
  );

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!artistId || busy) return;
    if (Boolean(targetCapacityMin) !== Boolean(targetCapacityMax)) {
      setError("Enter both venue capacities or leave both blank.");
      return;
    }
    if (Number(targetCapacityMin) > Number(targetCapacityMax)) {
      setError("The maximum venue capacity must be at least the minimum.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await scopedApiFetch(artistId)<BookingProfileResponse>("/booking-profile", {
        method: "PUT",
        json: {
          homeCity: homeCity.trim() || null,
          genres: genres.split(",").map((genre) => genre.trim()).filter(Boolean),
          targetCapacityMin: targetCapacityMin ? Number(targetCapacityMin) : null,
          targetCapacityMax: targetCapacityMax ? Number(targetCapacityMax) : null,
          bookingPitch: bookingPitch.trim() || null
        }
      });
      router.refresh();
    } catch (caught) {
      setError(operatorActionErrorMessage(caught, "Could not save those booking facts. Check the fields, then try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard id="pitch-booking-facts" className="scroll-mt-20">
      <h2 className="text-lg font-semibold">Save the booking facts for this pitch</h2>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">
        Add {missing} here. You can save the pitch draft first. Requesting review still waits for these facts. Nothing is sent.
      </p>
      <form className="mt-4 grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2" onSubmit={(event) => void save(event)}>
        <label className="block min-w-0"><span className="sb-label">Home city</span><input required className="sb-input mt-1.5 min-w-0" value={homeCity} onChange={(event) => setHomeCity(event.target.value)} /></label>
        <label className="block min-w-0"><span className="sb-label">Genres (comma separated)</span><input required className="sb-input mt-1.5 min-w-0" value={genres} onChange={(event) => setGenres(event.target.value)} placeholder="Indie rock, folk" /></label>
        <label className="block min-w-0"><span className="sb-label">Venue capacity minimum</span><input required min="1" max="1000000" type="number" className="sb-input mt-1.5 min-w-0" value={targetCapacityMin} onChange={(event) => setTargetCapacityMin(event.target.value)} /></label>
        <label className="block min-w-0"><span className="sb-label">Venue capacity maximum</span><input required min="1" max="1000000" type="number" className="sb-input mt-1.5 min-w-0" value={targetCapacityMax} onChange={(event) => setTargetCapacityMax(event.target.value)} /></label>
        <label className="block min-w-0 md:col-span-2"><span className="sb-label">Short booking pitch</span><textarea required maxLength={4000} className="sb-input mt-1.5 min-h-24" value={bookingPitch} onChange={(event) => setBookingPitch(event.target.value)} placeholder="What do you sound like, and who comes to your shows?" /></label>
        <div className="md:col-span-2">
          <button className="sb-btn-primary" disabled={busy} type="submit">{busy ? "Saving..." : "Save booking facts"}</button>
        </div>
      </form>
      {error ? <p role="alert" className="mt-3 text-sm text-[var(--danger)]">{error}</p> : null}
    </SurfaceCard>
  );
}

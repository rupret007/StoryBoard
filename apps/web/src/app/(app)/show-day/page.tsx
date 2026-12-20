import { ForgetPacket, PacketStatus } from "@/components/offline-status";
import { opsWorkspaceHref } from "@storyboard/shared";
import { PageHeader } from "@storyboard/ui";
import Link from "next/link";
import { ApiHttpError, serverApiFetch, serverBandAccess } from "@/lib/api-server";
import {
  advanceSheetHref,
  advanceSheetLabel,
  formatShowSheet,
  pickShowDayEvent,
  settlementPanel,
  showDayDate,
  showDayKicker,
  showDayNotes,
  showDayLineup,
  showDayStatus,
  showDayTimeline,
  showDayZoneNote,
  type SettlementSnapshot
} from "@/lib/band-manager-view";
import type { BandEvent, EventDayOfResponse } from "@/lib/types";
import type { AdvancePacketView } from "../operations/advance-packet-card";
import { ShowDayClient, type ShowDayModel } from "./show-day-client";

function showDayEventQuery(value: string | string[] | undefined) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export default async function ShowDayPage({ searchParams }: {
  searchParams?: Promise<{ event?: string | string[]; eventId?: string | string[] }>;
} = {}) {
  const query = await searchParams;
  const requested = showDayEventQuery(query?.eventId) ?? showDayEventQuery(query?.event);
  let model: ShowDayModel | null = null;
  let offline: { scope: string; artistId: string } | null = null;
  let forgetPacket = false;
  let empty = "No show is recorded yet.";
  let loadError = "";
  try {
    const access = await serverBandAccess();
    const options = { cache: "no-store" as const, artistId: access.artistId };
    const events = await serverApiFetch<BandEvent[]>("/events", options);
    const picked = pickShowDayEvent(events, requested, new Date(), access.artistId);
    if (!picked) {
      forgetPacket = true;
      empty = requested ? "That show is not on this band's list." : "No show is recorded yet.";
    } else {
      const [dayOfResult, sheetResult, packetResult] = await Promise.allSettled([
        serverApiFetch<EventDayOfResponse>(`/events/${encodeURIComponent(picked.id)}/day-of`, options),
        serverApiFetch<SettlementSnapshot>(`/settlement-sheets/${encodeURIComponent(picked.id)}`, options),
        serverApiFetch<AdvancePacketView>(`/advance-packets/${encodeURIComponent(picked.id)}`, options)
      ]);
      const dayOf = dayOfResult.status === "fulfilled" ? dayOfResult.value : null;
      if (dayOf) offline = { scope: `${access.operatorId}:${access.artistId}`, artistId: access.artistId };
      const event = dayOf?.event ?? picked;
      const recordedAddress = event.address?.trim() ? event.address : event.venue?.addressLine ?? null;
      const packet = packetResult.status === "fulfilled" ? packetResult.value : null;
      const status = showDayStatus("status" in event ? event.status : picked.status);
      const startsAt = "startsAt" in event ? event.startsAt : picked.startsAt;
      const timezone = "timezone" in event ? event.timezone ?? null : null;
      const place = dayOf
        ? dayOf.event.venue?.city || dayOf.event.locationName || dayOf.event.venue?.name || null
        : null;
      const when = showDayDate(startsAt, timezone);
      const setlistId = dayOf?.event.setlistId || picked.setlistId || "";
      model = {
        eventId: picked.id,
        title: "title" in event ? event.title : picked.id,
        statusLabel: status.label,
        statusTone: status.tone,
        kicker: showDayKicker(startsAt, timezone, new Date()),
        subtitle: [access.artistName, when, place].filter(Boolean).join(" · "),
        zoneNote: showDayZoneNote(timezone),
        timeline: showDayTimeline({
          loadInAt: dayOf?.event.loadInAt,
          soundcheckAt: dayOf?.event.soundcheckAt,
          doorsAt: dayOf?.event.doorsAt,
          setAt: dayOf?.event.setAt,
          curfewAt: dayOf?.event.curfewAt,
          timezone
        }),
        participants: showDayLineup(dayOf?.event.participants),
        notes: dayOf ? showDayNotes({
          contact: dayOf.event.contact ? {
            fullName: dayOf.event.contact.fullName,
            role: dayOf.event.contact.role ?? dayOf.event.contact.contactKind,
            phone: dayOf.event.contact.phone,
            email: dayOf.event.contact.email
          } : null,
          productionNotes: dayOf.event.productionNotes,
          parkingNotes: dayOf.event.parkingNotes ?? packet?.fieldNotes.parkingNotes,
          hospitalityNotes: dayOf.event.hospitalityNotes ?? packet?.fieldNotes.hospitalityNotes,
          travelNotes: dayOf.event.travelNotes,
          guestListNotes: dayOf.event.guestListNotes ?? packet?.fieldNotes.guestListNotes,
          stagePlotUrl: dayOf.event.stagePlotUrl,
          inputListUrl: dayOf.event.inputListUrl
        }) : [],
        advanceHref: advanceSheetHref(picked.id),
        advanceLabel: dayOfResult.status === "rejected"
          ? "The show-day record could not be loaded. Refresh to try again."
          : advanceSheetLabel(packet?.packet ? { status: packet.packet.status, stale: packet.packet.stale } : null, packetResult.status === "rejected"),
        settlement: settlementPanel(sheetResult.status === "fulfilled" ? sheetResult.value : null, picked.id, sheetResult.status === "rejected"),
        fullRecordHref: `/operations/events/${encodeURIComponent(picked.id)}`,
        stageHref: setlistId ? `/setlists/${encodeURIComponent(setlistId)}/stage` : null,
        attachHref: opsWorkspaceHref({ eventId: picked.id, focus: "details" }),
        showSheet: formatShowSheet({
          title: "title" in event ? event.title : picked.id,
          startsAt,
          timezone,
          venueName: dayOf?.event.venue?.name,
          city: dayOf?.event.venue?.city,
          locationName: dayOf?.event.locationName,
          loadInAt: dayOf?.event.loadInAt,
          soundcheckAt: dayOf?.event.soundcheckAt,
          doorsAt: dayOf?.event.doorsAt,
          setAt: dayOf?.event.setAt,
          curfewAt: dayOf?.event.curfewAt,
          contactName: dayOf?.event.contact?.fullName,
          contactRole: dayOf?.event.contact?.role,
          parkingNotes: dayOf?.event.parkingNotes ?? packet?.fieldNotes.parkingNotes,
          showNotes: dayOf?.event.productionNotes,
          stagePath: setlistId ? `/setlists/${encodeURIComponent(setlistId)}/stage` : null
        }),
        calendar: {
          id: picked.id,
          title: "title" in event ? event.title : picked.id,
          bandName: access.artistName,
          startsAt: startsAt ?? null,
          endsAt: event.endsAt ?? null,
          curfewAt: event.curfewAt ?? null,
          timezone,
          loadInAt: event.loadInAt ?? null,
          doorsAt: event.doorsAt ?? null,
          setAt: event.setAt ?? null,
          stagePath: setlistId ? `/setlists/${encodeURIComponent(setlistId)}/stage` : null,
          venueName: event.venue?.name ?? null,
          address: recordedAddress,
          city: event.venue?.city ?? null,
          state: event.venue?.region ?? null
        }
      };
      if (dayOfResult.status === "rejected") {
        forgetPacket = dayOfResult.reason instanceof ApiHttpError && [401, 403, 404].includes(dayOfResult.reason.status);
        model = { ...model, timeline: showDayTimeline({ timezone }), notes: [], participants: [] };
      }
    }
  } catch (error) {
    forgetPacket = error instanceof ApiHttpError && [401, 403, 404].includes(error.status);
    loadError = "Show day could not be loaded. Reload to verify your band and try again.";
  }

  if (loadError || !model) {
    return (
      <div className="space-y-4">
        {forgetPacket && <ForgetPacket />}
        <PageHeader title="Show day" description="Everything for the next gig in one place: load-in and set times, the run of show, and the money to settle after you play." />
        {loadError ? (
          <>
            <p role="alert" className="text-sm text-amber-100">{loadError}</p>
            <Link className="sb-btn-secondary min-h-11" href="/operations">Open Shows</Link>
          </>
        ) : (
          <div className="space-y-3 rounded-xl border border-dashed border-[var(--border-strong)] p-6" data-testid="show-day-empty">
            <p className="font-medium text-[var(--text-primary)]">{empty}</p>
            <p className="text-sm text-[var(--text-secondary)]">Add a gig on Shows, or confirm a booking, then come back for the run of show.</p>
            <div className="flex flex-wrap gap-2">
              <Link className="sb-btn-primary min-h-11" href="/operations?tab=events#ops-add-event">Add a show</Link>
              <Link className="sb-btn-secondary min-h-11" href="/booking">Open Booking</Link>
              <Link className="sb-btn-secondary min-h-11" href="/operations">Open Shows</Link>
            </div>
          </div>
        )}
      </div>
    );
  }
  return (
    <>
      {forgetPacket && <ForgetPacket />}
      {offline && <PacketStatus key={`packet-${model.eventId}`} model={model} {...offline} />}
      <ShowDayClient key={model.eventId} model={model} />
    </>
  );
}

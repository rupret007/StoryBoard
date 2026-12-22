import { APP_NAV_LABELS, type OfferCheckView } from "@storyboard/shared";
import { PageHeader } from "@storyboard/ui";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { ApprovalWorkQueue, BookingReply, BookingReplySettings } from "@/lib/types";
import type { HoldList } from "../booking/holds-panel";
import { BookingInboxClient } from "./booking-inbox-client";
import { DealFlowPanel, type DealFlowItem } from "./deal-flow-panel";
import { InboxReaderCard, type InboxReaderView } from "./inbox-reader-card";
import { BookingNextActionsCard, type BookingNextActionsView } from "./booking-next-actions-card";
import { LogReplyCard } from "./log-reply-card";
import { MorningBookingInbox } from "./morning-booking-inbox";
import { QuietVenuesCard, type QuietVenuesView } from "./quiet-venues-card";
import { ReplyTriagePanel, type ReplyTriage } from "./reply-triage-panel";
import { ReplyVoiceCard, type ReplyVoiceView } from "./reply-voice-card";
import { ClosedDisclosure } from "@/components/closed-disclosure";

export default async function BookingInboxPage() {
  let replies: BookingReply[] | null = null;
  let settings: BookingReplySettings | null = null;
  let approvals: ApprovalWorkQueue | null = null;
  let holds: HoldList | null = null;
  let artistId: string | null = null;
  let artistSlug: string | null = null;
  let canManage = false;
  let isOwner = false;
  let loadError = "";
  let triage: ReplyTriage | null = null;
  let triageLoadError = false;
  let deals: DealFlowItem[] | null = null;
  let dealsLoadError = false;
  let offerChecks: OfferCheckView[] | null = null;
  let voice: ReplyVoiceView | null = null;
  let quiet: QuietVenuesView | null = null;
  let quietLoadError = false;
  let voiceLoadError = false;
  let nextActions: BookingNextActionsView | null = null;
  let nextActionsLoadError = false;
  let inbox: InboxReaderView | null = null;
  let inboxLoadError = false;
  try {
    const access = await serverBandAccess();
    artistId = access.artistId;
    artistSlug = access.artistSlug;
    canManage = access.canManage;
    isOwner = access.isOwner;
    const options = { cache: "no-store", artistId } as const;
    const inboxReads = Promise.all([
      serverApiFetch<ApprovalWorkQueue>("/approvals/work-queue", options).catch(() => null),
      serverApiFetch<HoldList>("/booking/holds", options).catch(() => null),
      serverApiFetch<BookingReply[]>("/booking-replies", options).catch(() => null),
      serverApiFetch<BookingReplySettings>("/booking-replies/settings", options).catch(() => null),
      serverApiFetch<OfferCheckView[]>("/offer-check", options).catch(() => null)
    ]);
    try {
      triage = await serverApiFetch<ReplyTriage>("/reply-triage", { cache: "no-store", artistId });
    } catch {
      triageLoadError = true;
    }
    [approvals, holds, replies, settings, offerChecks] = await inboxReads;
    try {
      deals = await serverApiFetch<DealFlowItem[]>("/deal-flow", { cache: "no-store", artistId });
    } catch {
      dealsLoadError = true;
    }
    try {
      voice = await serverApiFetch<ReplyVoiceView>("/reply-voice", { cache: "no-store", artistId });
    } catch {
      voiceLoadError = true;
    }
    try {
      quiet = await serverApiFetch<QuietVenuesView>("/quiet-venues", { cache: "no-store", artistId });
    } catch {
      quietLoadError = true;
    }
    try {
      inbox = await serverApiFetch<InboxReaderView>("/inbox-reader", { cache: "no-store", artistId });
    } catch {
      inboxLoadError = true;
    }
    try {
      nextActions = await serverApiFetch<BookingNextActionsView>("/booking-next-actions", { cache: "no-store", artistId });
    } catch {
      nextActionsLoadError = true;
    }
  } catch {
    loadError = `${APP_NAV_LABELS["/booking-inbox"]} could not be loaded. Reload to verify your band and try again.`;
  }
  const agentChecks = new Map((offerChecks ?? []).filter(({ source }) => source === "agent").map((check) => [check.id, check]));
  if (triage && agentChecks.size) {
    triage = { ...triage, needsYou: triage.needsYou.map((item) => item.source === "agent"
      ? { ...item, offerCheck: agentChecks.get(item.id) ?? null } : item) };
  }
  const dealChecks = new Map((offerChecks ?? []).filter(({ source }) => source === "deal").map((check) => [check.id, check]));
  deals = deals?.map((deal) => {
    // The scoped inbox is newest first. The server checks the same message again before writing.
    const latest = deal.replyId && deal.opportunity
      ? replies?.find(reply => reply.intent !== "out_of_office" && reply.opportunityId === deal.opportunity?.id) : null;
    const latestReply = latest && latest.id !== deal.replyId
      ? { id: latest.id, excerpt: latest.snippet?.slice(0, 240) || latest.subject || "Open the conversation" } : null;
    return { ...deal, latestReply, offerCoach: dealChecks.get(deal.id) ?? null };
  }) ?? null;
  return (
    <div className="space-y-8">
      <PageHeader title={APP_NAV_LABELS["/booking-inbox"]} description="Replies and offers from venues you pitched. Each card says who wrote, where it came from (with a link to open it, or why there is none), the terms, and your next step. Nothing is sent until you approve it." />
      {loadError ? <p role="alert" className="text-sm text-rose-200">{loadError}</p> : (<>
        <MorningBookingInbox triage={triage} approvals={approvals} holds={holds} />
        <ReplyTriagePanel key={`triage-${artistId ?? "unverified"}`} artistId={artistId} canManage={canManage} triage={triage} loadError={triageLoadError} />
        <BookingNextActionsCard view={nextActions} loadError={nextActionsLoadError} />
        <LogReplyCard key={`log-${artistId ?? "unverified"}`} artistId={artistId} canManage={canManage} />
        {offerChecks === null ? <p role="alert" className="text-sm text-amber-100">Offer checks could not be loaded. Refresh Booking Inbox to try again.</p> : null}
        <DealFlowPanel key={`deals-${artistId ?? "unverified"}`} artistId={artistId} canManage={canManage} deals={deals} loadError={dealsLoadError} />
        {replies && settings ? (
          <BookingInboxClient key={artistId ?? "unverified"} artistId={artistId} artistSlug={artistSlug} canManage={canManage} isOwner={isOwner} initialReplies={replies} initialSettings={settings} initialOfferChecks={offerChecks?.filter(({ source }) => source === "campaign") ?? null} />
        ) : (
          <p role="alert" className="text-sm text-rose-200">Tracked replies and settings could not be loaded. Reload to try again.</p>
        )}
        <ClosedDisclosure title="Inbox reader" testId="booking-inbox-reader">
          <InboxReaderCard key={`inbox-${artistId ?? "unverified"}`} artistId={artistId} isOwner={isOwner} view={inbox} loadError={inboxLoadError} />
        </ClosedDisclosure>
        <ClosedDisclosure title="Reply voice" testId="booking-inbox-reply-voice">
          <ReplyVoiceCard key={`voice-${artistId ?? "unverified"}`} artistId={artistId} canManage={canManage} isOwner={isOwner} voice={voice} loadError={voiceLoadError} />
        </ClosedDisclosure>
        <ClosedDisclosure title="Quiet venues" testId="booking-inbox-quiet-venues">
          <QuietVenuesCard key={`quiet-${artistId ?? "unverified"}`} artistId={artistId} canManage={canManage} view={quiet} loadError={quietLoadError} />
        </ClosedDisclosure>
      </>)}
    </div>
  );
}

import { GROKBOT_HANDOFF_KINDS, type GrokBotHandoffPacket, type GrokBotPlan } from "@storyboard/shared";

export const GROKBOT_KINDS = GROKBOT_HANDOFF_KINDS;
/** Outbound event name. Matches docs/grok-bot-handoff.md (`x-storyboard-event` and the JSON `event`). */
export const GROKBOT_ESCALATION_EVENT = "storyboard.grokbot.escalation" as const;
export type GrokBotKind = (typeof GROKBOT_KINDS)[number];

/** The approved review-only packet plus the existing human-readable plan. */
export type GrokBotBrief = { plan: GrokBotPlan | null; guardrails: string[]; text: string; packet?: GrokBotHandoffPacket };

/** Below this analysis confidence the app suggests asking Grok Bot. */
export const GROKBOT_LOW_CONFIDENCE = 0.6;

export type GrokBotEscalationPayloadV1 = {
  version: 1;
  event: typeof GROKBOT_ESCALATION_EVENT;
  escalationId: string;
  createdAt: string;
  workspace: { id: string; slug: string };
  band: { id: string; name: string };
  type: GrokBotKind;
  venue: { id: string; name: string; city: string | null; publicPhone?: string } | null;
  bookingId: string | null;
  replyId: string | null;
  summary: string;
  deepLink: string;
  requestedBy: { id: string; name: string };
  suggestedByApp: boolean;
  callback: { url: string; escalationId: string };
  brief: GrokBotBrief | null;
};

export function buildGrokBotPayload(input: {
  escalationId: string;
  createdAt: Date;
  artist: { id: string; slug: string; name: string };
  kind: GrokBotKind;
  venue: { id: string; name: string; city: string | null } | null;
  /** Public venue phone; only included for call requests. */
  venuePublicPhone: string | null;
  opportunityId: string | null;
  replyId: string | null;
  summary: string;
  deepLink: string;
  requestedBy: { id: string; name: string | null };
  suggestedByApp: boolean;
  callbackUrl: string;
  brief?: GrokBotBrief | null;
}): GrokBotEscalationPayloadV1 {
  const venue = input.venue
    ? {
        id: input.venue.id,
        name: input.venue.name,
        city: input.venue.city,
        ...(input.kind === "call" && !input.brief?.packet && input.venuePublicPhone ? { publicPhone: input.venuePublicPhone } : {})
      }
    : null;
  return {
    version: 1,
    event: GROKBOT_ESCALATION_EVENT,
    escalationId: input.escalationId,
    createdAt: input.createdAt.toISOString(),
    workspace: { id: input.artist.id, slug: input.artist.slug },
    band: { id: input.artist.id, name: input.artist.name },
    type: input.kind,
    venue,
    bookingId: input.opportunityId,
    replyId: input.replyId,
    summary: input.summary,
    deepLink: input.deepLink,
    requestedBy: { id: input.requestedBy.id, name: input.requestedBy.name?.trim() || "Band owner" },
    suggestedByApp: input.suggestedByApp,
    callback: { url: input.callbackUrl, escalationId: input.escalationId },
    brief: input.brief ?? null
  };
}

export function grokBotDeepLink(webUrl: string, target: { opportunityId: string | null; replyId: string | null; venueId: string | null }): string {
  const base = webUrl.replace(/\/+$/, "");
  if (target.replyId) return `${base}/booking-inbox#reply-${encodeURIComponent(target.replyId)}`;
  if (target.opportunityId) return `${base}/booking?opportunity=${encodeURIComponent(target.opportunityId)}`;
  if (target.venueId) return `${base}/venues?venue=${encodeURIComponent(target.venueId)}`;
  return `${base}/`;
}

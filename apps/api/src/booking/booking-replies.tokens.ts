export const BOOKING_REPLIES_SYNC = Symbol("BOOKING_REPLIES_SYNC");
export const BOOKING_FOLLOW_UPS_SCHEDULED = Symbol("BOOKING_FOLLOW_UPS_SCHEDULED");

export type CheckedCampaignPitch = { deliveryId: string; subject: string; inReplyTo: string; mailboxId?: string };

export interface BookingRepliesSyncPort {
  sync(artistId: string, actorLabel?: string, actorOperatorId?: string | null,
    checked?: (pitch: CheckedCampaignPitch) => void): Promise<{ created: number; failed: number }>;
}

export interface ScheduledCampaignFollowUpsPort {
  prepareScheduled(artistId: string, checked: readonly CheckedCampaignPitch[]): Promise<{ prepared: number }>;
}

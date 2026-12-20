import type { SocialPlatform } from "@storyboard/shared";

/**
 * Delivery port for automated social replies. There is no live comment/DM reply
 * adapter yet, so the only sender is simulated: it records a `simulated:` receipt
 * and the reply stays "Approved" (never "Sent") until a real adapter exists.
 */
export const SOCIAL_REPLY_SENDER = Symbol("SOCIAL_REPLY_SENDER");

export type SocialReplySender = {
  mode: "mock" | "real";
  send(input: { artistId: string; platform: SocialPlatform; kind: string; externalId: string; body: string; draftId: string }): Promise<{ externalId: string }>;
};

export const mockSocialReplySender: SocialReplySender = {
  mode: "mock",
  async send({ draftId }) {
    return { externalId: `simulated:${draftId}` };
  }
};

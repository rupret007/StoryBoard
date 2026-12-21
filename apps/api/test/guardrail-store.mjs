import guardrails from "../dist/outreach-guardrails/outreach-guardrail.service.js";

// Run the real checks against an empty band and a local report store for isolated service tests.
export function guardrailStore() {
  const reports = new Map();
  const many = { findMany: async () => [] };
  const one = { findUnique: async () => null };
  return {
    artist: one, artistBookingProfile: one, bandReplyVoice: one, contact: many, networkConnection: many,
    venue: many, bookingOrganization: many, fan: many, bandEvent: many, bookingProspect: many,
    bookingCampaignRecipient: many, billCommitment: many, dealOffer: many,
    outreachGuardrailReport: {
      createMany: async ({ data }) => {
        for (const row of data) reports.set(row.evidenceHash, structuredClone(row));
      },
      findFirstOrThrow: async ({ where }) => reports.get(where.evidenceHash)
    }
  };
}

export function isolatedGuardrails() {
  const store = guardrailStore();
  const service = new guardrails.OutreachGuardrailService();
  return { enforce: (_db, row) => service.enforce(store, row) };
}

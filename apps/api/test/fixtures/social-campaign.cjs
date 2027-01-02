require("reflect-metadata");
const { SocialWeeklyPlanService } = require("../../dist/manager/social-weekly-plan.service.js");

exports.fixture = function fixture(slots = []) {
  const actor = { operatorId: "op", label: "Member" };
  const show = { id: "gig", artistId: "band", status: "confirmed", type: "gig", title: "Hall",
    startsAt: new Date("2099-05-10T20:00:00Z"), timezone: "America/Chicago" };
  const account = { id: "fb", artistId: "band", status: "active", platform: "facebook",
    accountLabel: "Hall Band", externalAccountId: "mock-fb", adapterMode: "mock", voiceKey: "unknown" };
  const db = {
    $transaction: fn => fn(db),
    artistMembership: { findUnique: async () => ({ role: "member" }) },
    artistPlan: { findUnique: async () => ({ plan: "pro" }) },
    bandEvent: {
      findFirst: async () => null,
      findMany: async ({ select } = {}) => {
        const venue = show.venue && (!select?.venue?.where?.artistId || show.venue.artistId === select.venue.where.artistId)
          ? { name: show.venue.name } : (select?.venue ? null : show.venue);
        return [{ ...show, venue }];
      }
    },
    artist: { findUnique: async () => ({ id: "band", socialMetadata: null }) },
    socialAccount: { findMany: async () => [account] },
    socialMediaAsset: { findMany: async () => [] },
    socialPost: {
      findMany: async ({ where }) => {
        const time = where.OR[1].event.startsAt;
        return slots.map((slot, index) => ({
          id: "draft-" + index, status: "draft", eventId: index ? "other" : show.id,
          event: slot, targets: [{ platform: slot.platform, status: "draft" }]
        })).filter(({ event }) => time instanceof Date ? +event.startsAt === +time :
          event.startsAt >= time.gte && event.startsAt < time.lt);
      }
    },
    auditEvent: { count: async () => 0 }
  };
  const audit = [];
  const service = new SocialWeeklyPlanService({ client: db }, { log: async row => audit.push(row) });
  const call = body => service.campaign("band", body, actor);
  const preview = { action: "preview", eventId: "gig", goal: "attendance" };
  return { db, actor, show, account, call, preview, audit };
};

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { AnalyticsService } = require("../../dist/observability/analytics.service.js");

export function bandProgressFixture() {
  const sent = [];
  const prisma = { client: { artist: { findUnique: async () => ({ slug: "real-band" }) } } };
  const claims = new Set();
  prisma.client.bandProgressEvent = {
    async createMany({ data, skipDuplicates }) {
      const key = JSON.stringify([data.artistId, data.event]);
      if (skipDuplicates && claims.has(key)) return { count: 0 };
      claims.add(key);
      return { count: 1 };
    }
  };
  const config = { get: (key) => key === "POSTHOG_KEY" ? "test" : undefined };
  const newAnalytics = () => new AnalyticsService(config, prisma, () => ({
    capture: (message) => sent.push(message),
    shutdown: async () => {}
  }));
  return { sent, newAnalytics };
}

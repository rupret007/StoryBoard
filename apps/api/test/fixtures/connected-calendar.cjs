// Playwright uses one worker. Only the disposable band selected by a logistics
// test gets a connected calendar, and every insert stays in the local fake.
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { AdapterRegistryResolver } = require("../../dist/integrations/adapter-registry.resolver.js");
const { MockGoogleCalendarAdapter } = require("../../dist/integrations/adapters/mock/mock-adapters.js");

const marker = path.resolve(__dirname, "../../../web/test-results/connected-calendar-band");
const resolve = AdapterRegistryResolver.prototype.resolveForArtist;
AdapterRegistryResolver.prototype.resolveForArtist = async function (artistId, ...args) {
  const registry = await resolve.call(this, artistId, ...args);
  if (!existsSync(marker) || readFileSync(marker, "utf8") !== artistId) return registry;
  const calendar = new MockGoogleCalendarAdapter();
  return {
    ...registry,
    calendarArtistId: artistId,
    calendar: { id: calendar.id, mode: "real", proposeHold: (input) => calendar.proposeHold(input) }
  };
};

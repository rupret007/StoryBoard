// Existing Dev login browser journeys exercise simulated sends, drafts and calendar inserts.
// Regular owner sessions use the application's actual connection checks.
const { AdapterRegistryResolver } = require("../../dist/integrations/adapter-registry.resolver.js");
const { currentRequestIsDevBypass } = require("../../dist/auth/dev-login-guard.js");
const resolve = AdapterRegistryResolver.prototype.resolveForArtist;
AdapterRegistryResolver.prototype.resolveForArtist = async function (...args) {
  const registry = await resolve.apply(this, args);
  return currentRequestIsDevBypass() && registry.gmail.mode === "mock"
    ? { ...registry, gmailSimulation: true, calendarSource: "simulation" }
    : registry;
};

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { ManagerService } = require("../dist/manager/manager.service.js");
const { evaluateManagerDesk } = require("../dist/manager/manager-desk-evaluation.js");

for (const result of evaluateManagerDesk()) {
  test(result.name, () => assert.equal(result.passed, true, result.detail));
}

test("AI-enabled Manager service persists recorded desk answers without attempting a provider", async () => {
  const runs = [];
  const packageReads = [];
  const client = {
    managerConversation: { create: async () => ({ id: "conversation" }), update: async () => ({}) },
    managerMessage: { create: async ({ data }) => ({ id: "message", createdAt: new Date(), ...data }), findMany: async () => [] },
    managerMessageFeedback: { findMany: async () => [] },
    managerRun: { create: async ({ data }) => { runs.push(data); return { id: "run", recommendations: [] }; } },
    contact: { findMany: async ({ where }) => {
      packageReads.push(["contact", where.artistId, where.venueId]);
      return [{ fullName: "Example Buyer", email: "booking@example.com", phone: null }];
    } },
    artistBookingProfile: { findUnique: async ({ where }) => {
      packageReads.push(["booking profile", where.artistId]);
      return { pressKitUrl: "https://example.com/press", liveVideoUrl: null };
    } }
  };
  client.$transaction = async (fn) => fn(client);
  let providerKeyReads = 0;
  const service = new ManagerService({ client }, { log: async () => {} }, {
    get: (key) => key === "OPENAI_ENABLED" ? true : undefined,
    getOrThrow: () => { providerKeyReads += 1; throw new Error("No provider permitted in this test"); }
  });
  const facts = {
    artist: { id: "fixture", name: "Test Band" }, profile: null,
    members: [], goals: [], initiatives: [], tasks: [], opportunities: [], events: [], projects: [],
    deals: [], invoices: [], decisions: [], approvals: [], bookingReplies: [], campaignRecipients: [],
    prospects: [], settlements: [], goalMeasurements: [], recommendationHistory: [], songs: [], setlists: [], memoryFacts: [],
    contextHealth: { gaps: [] }, teamLoad: require("../dist/manager/manager-team-load.js").deterministicManagerTeamLoad({ members: [], tasks: [] }), evidenceHealth: { status: "current", areas: [], priorityQuestions: [] },
    workSequence: { items: [], readyNow: [], waiting: [], policyVersion: "test", counts: { readyNow: 0, inProgress: 0, waitingOnPrerequisites: 0, conflicted: 0 } },
    goalPath: { goals: [], policyVersion: "test", counts: { ready: 0, blocked: 0, missingPlan: 0, targetMonitoring: 0 } }
  };
  facts.evidenceHealth = require("../dist/manager/manager-evidence-health.js").deterministicManagerEvidenceHealth(facts);
  service.settings = async () => ({ aiEnabled: true, fullContextEnabled: false, timezone: "America/Chicago" });
  service.facts = async () => facts;
  service.sharedFacts = (value) => value;
  service.safeFacts = () => ({});
  service.knownIds = () => new Set();
  for (const [question, ...expected] of [
    ["Who is available?", /Open Band profile and add each person who plays/],
    ["Who is in the lineup?", /Open Band profile and add each person who plays/],
    ["Manager desk snapshot", /Setlists: No songs or setlists/],
    ["What is today's schedule?", /No event for today is recorded/],
    ["Which invoices are unpaid?", /No unpaid invoices are recorded/],
    ["What is our setlist?",
      /No songs or setlists are recorded for Test Band/,
      /published setlist_ready_default_import \/ default_live selection/]
  ]) {
    const result = await service.chat("fixture", { message: question }, "offline@example.com", "operator");
    for (const wording of expected) assert.match(result.message.content, wording);
    const run = runs.at(-1);
    assert.equal(run.mode, "deterministic");
    assert.equal(run.trace.recordedDesk.providerBypassed, true);
    assert.equal(run.trace.providerContext.attempted, false);
    assert.deepEqual(run.trace.toolsSelected, []);
  }
  assert.deepEqual(packageReads, []);
  const venue = { id: "example-venue", artistId: "fixture", name: "Example Hall", city: "Example City" };
  const opportunity = { id: "example-opportunity", title: "Example fall window", stage: "target", targetDate: null, venue };
  facts.opportunities = [opportunity];
  let result = await service.chat("fixture", { message: 'Package "Example Hall"' }, "offline@example.com", "operator");
  assert.match(result.message.content, /Example fall window/);
  assert.match(result.message.content, /booking@example\.com/);
  assert.match(result.message.content, /https:\/\/example\.com\/press/);
  assert.equal(runs.at(-1).trace.recordedDesk.providerBypassed, true);
  assert.deepEqual(packageReads, [["contact", "fixture", venue.id], ["booking profile", "fixture"]]);

  opportunity.venue = { ...venue, artistId: "other-band", name: "Sample Hall" };
  result = await service.chat("fixture", { message: "Package Example fall window" }, "offline@example.com", "operator");
  assert.match(result.message.content, /Add or confirm the venue's booking contact in CRM/);
  assert.doesNotMatch(result.message.content, /Sample Hall|Example City|booking@example\.com/);
  assert.deepEqual(packageReads.slice(2), [["booking profile", "fixture"]]);
  assert.equal(providerKeyReads, 0);
});

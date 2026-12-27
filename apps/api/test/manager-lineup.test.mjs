import assert from "node:assert/strict";
import test from "node:test";
import manager from "../dist/manager/manager.service.js";
import intelligence from "../dist/manager/manager-intelligence.js";
const { ManagerService } = manager;
const { deterministicManagerChat } = intelligence;

const artistId = "harbor-band";
const venue = { id: "hall", artistId, name: "Harbor Hall", city: "Austin" };
const packageQuestion = 'Package "Harbor Hall"';

async function lineupFacts(people = []) {
  const client = new Proxy({
    artist: { findUniqueOrThrow: async () => ({ id: artistId, name: "Harbor Band" }) },
    bandMember: {
      findMany: async ({ where }) => people.filter((person) => person.active === where.active),
      count: async ({ where }) => {
        assert.deepEqual(where, { artistId, active: false });
        return people.filter((person) => !person.active).length;
      }
    },
    bookingOpportunity: { findMany: async () => [{ id: "op", title: "Summer dates", stage: "target", targetDate: null, venueName: venue.name }] }
  }, { get: (models, key) => models[key] ?? {
    findMany: async () => [], findUnique: async () => null, count: async () => 0
  } });
  const service = new ManagerService({ client }, {}, {});
  service.profile = async () => null;
  service.outcomeReview = async () => ({ recordedLessons: [], attention: [] });
  service.measurementsForGoals = async () => [];
  service.followThrough = async () => ({ items: [] });
  return service.facts(artistId);
}

test("venue packaging sends a band with no people to Band profile", async () => {
  const { answer } = deterministicManagerChat(await lineupFacts(), packageQuestion);
  assert.match(answer, /Summer dates/);
  assert.doesNotMatch(answer, /add .*lineup in Manager/i);
  assert.match(answer, /open Band profile and add each person who plays/i);
});

test("availability sends a band with no people to Band profile", async () => {
  const facts = await lineupFacts();
  facts.events = [{ id: "gig", type: "gig", status: "confirmed", title: "Harbor Night", startsAt: new Date(Date.now() + 86400000), participants: [] }];
  for (const question of ["Who is available?", "Who has not responded?"]) {
    const { answer } = deterministicManagerChat(facts, question);
    assert.match(answer, /open Band profile and add each person who plays/i);
    assert.doesNotMatch(answer, /add .*in Manager/i);
  }
});

test("after everyone is deactivated, Manager recommends Reactivate across lineup answers", async () => {
  const people = ["Alex", "Sam"].map((name) => ({ id: name, name, active: true, checkIns: [] }));
  assert.equal((await lineupFacts(people)).members.length, 2);
  for (const person of people) person.active = false;
  const facts = await lineupFacts(people);
  const answers = ["Who is available?", "Who is in the lineup?", packageQuestion]
    .map((question) => deterministicManagerChat(facts, question).answer);
  for (const answer of answers) {
    assert.match(answer, /Band profile.*Reactivate/i);
    assert.doesNotMatch(answer, /add .*(performers|lineup|members|each person)/i);
  }
});

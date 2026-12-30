import assert from "node:assert/strict";
import test from "node:test";
import manager from "../dist/manager/manager.service.js";
import intelligence from "../dist/manager/manager-intelligence.js";
const { ManagerService } = manager;
const { deterministicManagerChat } = intelligence;

const artistId = "harbor-band";
const gig = { id: "gig", type: "gig", status: "confirmed", title: "Harbor Night", startsAt: new Date(Date.now() + 86_400_000), participants: [] };
const packageQuestion = 'Package "Harbor Hall"';

async function lineupFacts(people = [], events = []) {
  const client = new Proxy({
    artist: { findUniqueOrThrow: async () => ({ id: artistId, name: "Harbor Band" }) },
    bandMember: {
      findMany: async ({ where }) => people.filter((person) => person.active === where.active),
      count: async ({ where }) => {
        assert.deepEqual(where, { artistId, active: false });
        return people.filter((person) => !person.active).length;
      }
    },
    bandEvent: { findMany: async () => events },
    bookingOpportunity: { findMany: async () => [{ id: "op", title: "Summer dates", stage: "target", targetDate: null, venueName: "Harbor Hall" }] }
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
  facts.events = [gig];
  for (const question of ["Who is available?", "Who is available for our next show?", "Who has not responded?"]) {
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
  facts.events = [gig];
  const answers = ["Who is available?", "Who is available for our next show?", "Who has not responded?", "Who is in the lineup?", packageQuestion]
    .map((question) => deterministicManagerChat(facts, question).answer);
  for (const answer of answers) {
    assert.match(answer, /Band profile.*Reactivate/i);
    assert.doesNotMatch(answer, /no active (working )?lineup|add .*(performers|lineup|members|each person)/i);
  }
});

for (const [state, people, step] of [
  ["empty", [], /open Band profile and add each person who plays/i],
  ["inactive", [{ id: "alex", name: "Alex", active: false }], /Band profile.*Reactivate/i]
]) {
  test(`show-specific availability and lineup questions guide an ${state} band to Band profile`, async () => {
    const facts = await lineupFacts(people, [{ ...gig, tasks: [], schedule: [], deals: [], invoices: [], approvals: [] }]);
    for (const question of ["Who is available this weekend?", "Who is available for Harbor Night?", "Who’s available for the show?", "Who is available for the show?", "Who is in the lineup for our show?"]) {
      const { answer } = deterministicManagerChat(facts, question);
      assert.match(answer, step, `${question} — ${answer}`);
      assert.doesNotMatch(answer, /availability is clear|add performers/i);
    }
  });
}

test("Manager does not ask for the lineup again after giving the Band profile step", async () => {
  for (const people of [[], [{ id: "alex", name: "Alex", active: false }]]) {
    const facts = await lineupFacts(people);
    for (const question of ["Who is available?", "Who is in the lineup?"]) {
      const { answer } = deterministicManagerChat(facts, question);
      assert.doesNotMatch(answer, /Who is actually in the current|Who still plays in this band/i);
    }
  }
});

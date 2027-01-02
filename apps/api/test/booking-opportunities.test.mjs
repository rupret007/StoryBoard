import test from "node:test";
import { BOOKING_STAGE_STALE_MESSAGE } from "@storyboard/shared";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (file) => { const mod = await import(pathToFileURL(join(dir, "..", "dist", "booking", file)).href); return mod.default ?? mod; };
const { DealFlowService } = await load("deal-flow.service.js");
const { BookingHoldsService } = await load("booking-holds.service.js");
const { BookingOpportunitiesService } = await load("booking-opportunities.service.js");
const { bookingOpportunityStageSchema } = await load("booking-opportunity.schema.js");
const { rulesReplyAnalysis } = await load("booking-replies.service.js");

test("Booking reads the linked show's current status from the same band", async () => {
  const service = new BookingOpportunitiesService({ client: { bookingOpportunity: {
    findMany: async ({ include }) => include.event
  } } });
  const event = await service.list("artist-a");
  assert.deepEqual(event.where, { artistId: "artist-a" });
  assert.equal(event.select.status, true);
});

function serviceFixture(approvals) {
  const row = { id: "opp-a", artistId: "artist-a", title: "Studio room booking", stage: "target", venueId: null, targetDate: null, updatedAt: new Date("2026-09-06T18:00:00Z") };
  const calls = { updated: 0, created: 0, audits: [], isolation: null, beforeWrite: null, transactionError: null };
  let event = null;
  const tx = {
    // Booked it queues on its band's lock before it reads.
    $executeRaw: async () => 0,
    managerSettings: { findUnique: async () => null },
    memberUnavailability: { findMany: async () => [] },
    memberUnavailabilityRule: { findMany: async () => [] },
    bookingReply: { findMany: async () => [] },
    bookingOpportunity: {
      findMany: async () => [],
      findFirst: async ({ where }) => where.id === row.id && where.artistId === row.artistId ? { ...row } : null,
      findFirstOrThrow: async () => ({ ...row }),
      updateMany: async ({ where, data }) => {
        calls.beforeWrite?.();
        if (where.id !== row.id || where.artistId !== row.artistId || where.updatedAt.getTime() !== row.updatedAt.getTime() || where.stage !== row.stage) return { count: 0 };
        calls.updated += 1;
        Object.assign(row, data);
        return { count: 1 };
      }
    },
    bandEvent: {
      findMany: async () => [],
      findUnique: async () => event,
      create: async ({ data }) => { calls.created += 1; event = { id: "event-a", startsAt: null, endsAt: null, timezone: null, ...data }; return event; }
    }
  };
  const service = new BookingOpportunitiesService({ client: {
    $transaction: async (fn, options) => {
      calls.isolation = options.isolationLevel;
      if (calls.transactionError) throw calls.transactionError;
      return fn(tx);
    }
  } }, { log: async (input, client) => { assert.equal(client, tx, "audits must use the write transaction"); calls.audits.push(input); } }, approvals);
  const input = (stage) => ({ stage, expectedUpdatedAt: row.updatedAt.toISOString() });
  return { service, row, calls, input, tx, setEvent: (value) => { event = value; }, getEvent: () => event };
}

test("reviewed booking stages follow the legal policy and confirmation creates one internal gig", async () => {
  const { service, row, calls, input } = serviceFixture();
  assert.equal((await service.updateStage("artist-a", "opp-a", input("outreach"), "owner", "operator-a")).stage, "outreach");
  await service.updateStage("artist-a", "opp-a", input("confirmed"), "owner", "operator-a");
  assert.equal(row.stage, "confirmed");
  assert.equal(calls.updated, 2);
  assert.equal(calls.created, 1);
  assert.equal(calls.isolation, "Serializable");
  assert.deepEqual(calls.audits.map((audit) => audit.action), ["booking.stage_changed", "event.confirmed_from_opportunity", "booking.stage_changed"]);
  await assert.rejects(() => service.updateStage("artist-a", "opp-a", input("offer")), /Invalid booking stage transition/);
  await service.updateStage("artist-a", "opp-a", input("closed"));
  await assert.rejects(() => service.updateStage("artist-a", "opp-a", input("target")), /Invalid booking stage transition/);
});

test("fresh same-stage review is read-only, but a stale same-stage retry is refused", async () => {
  const { service, row, calls, input } = serviceFixture();
  row.stage = "hold";
  await service.updateStage("artist-a", "opp-a", input("hold"));
  assert.equal(calls.updated, 0);
  assert.equal(calls.created, 0);
  assert.equal(calls.audits.length, 0);
  const stale = input("confirmed");
  await service.updateStage("artist-a", "opp-a", stale);
  await assert.rejects(() => service.updateStage("artist-a", "opp-a", stale), (error) => error.getStatus() === 409);
  assert.equal(calls.created, 1);
  assert.equal(calls.audits.length, 2);
});

test("review refuses stale details, missing versions, and foreign opportunities without writes", async () => {
  const { service, row, calls, input } = serviceFixture();
  const reviewed = input("confirmed");
  row.updatedAt = new Date(row.updatedAt.getTime() + 1);
  row.title = "Teammate revised this booking";
  await assert.rejects(() => service.updateStage("artist-a", "opp-a", reviewed), (error) => error.getStatus() === 409);
  await assert.rejects(() => service.updateStage("artist-b", "opp-a", input("confirmed")), (error) => error.getStatus() === 404);
  await assert.rejects(() => service.updateStage("artist-a", "opp-a", { stage: "confirmed" }), (error) => error.getStatus() === 400);
  assert.equal(calls.updated + calls.created + calls.audits.length, 0);
});

test("a challenged first hold can confirm only after the hold and deadline are recorded", async () => {
  const { service, row, calls, input, tx } = serviceFixture();
  row.stage = "offer";
  row.targetDate = new Date(Date.now() + 30 * 86_400_000);
  row.holdExpiresOn = new Date(Date.now() + 5 * 86_400_000);
  tx.managerSettings = { findUnique: async () => ({ timezone: "America/Chicago" }) };
  tx.bookingReply.findMany = async () => [{ evidence: [{
    venueHolds: [{ date: row.targetDate.toISOString().slice(0, 10), position: 1, challenged: true }]
  }] }];
  await assert.rejects(() => service.updateStage("artist-a", "opp-a", input("confirmed")), /record an active hold/);
  assert.equal(calls.updated, 0);
  assert.equal(calls.created, 0);

  row.stage = "hold";
  const confirmed = await service.updateStage("artist-a", "opp-a", input("confirmed"));
  assert.equal(confirmed.stage, "confirmed");
  assert.equal(calls.created, 1);
});

test("a newer tracked withdrawal blocks Booked it for that date after a hold or confirmation", async () => {
  const date = "2030-04-19";
  const reply = (bodyText) => rulesReplyAnalysis({
    fromEmail: "booker@example.test", subject: "Re: Booking", bodyText, receivedAt: "2030-02-01T12:00:00Z"
  }, {}).data;
  for (const [stage, earlier] of [
    ["hold", "You have first hold on April 19."],
    ["hold", "You're confirmed for April 19."],
    ["confirmed", "You're confirmed for April 19."]
  ]) {
    const { service, row, calls, tx } = serviceFixture();
    row.stage = stage;
    row.targetDate = new Date(`${date}T12:00:00Z`);
    calls.beforeWrite = () => { assert.fail("Booked it reached the write after a tracked withdrawal"); };
    tx.auditEvent = { findFirst: async () => null };
    tx.bandEvent.findMany = async () => [];
    const history = [reply("April 19 is already booked. April 26 is open."), reply(earlier)];
    tx.bookingReply.findMany = async ({ orderBy }) => {
      assert.deepEqual(orderBy, [{ receivedAt: "desc" }, { id: "desc" }]);
      return history;
    };

    await assert.rejects(() => service.booked(row.artistId, row.id, { date }, "manager@example.test", "operator-a"),
      /venue says this date is unavailable/i);
    assert.equal(calls.updated + calls.created + calls.audits.length, 0);

    if (stage === "hold") {
      history.unshift(reply("April 26 is out."), reply("You're confirmed for April 19."));
      calls.beforeWrite = null;
      const confirmed = await service.updateStage(row.artistId, row.id, { stage: "confirmed", expectedUpdatedAt: row.updatedAt.toISOString() });
      assert.equal(confirmed.stage, "confirmed");
      assert.equal(calls.created, 1);
    }
  }
});

test("a competing close after transaction read cannot be overwritten by confirmation", async () => {
  const { service, row, calls, input } = serviceFixture();
  calls.beforeWrite = () => { row.stage = "closed"; row.updatedAt = new Date(row.updatedAt.getTime() + 1); };
  await assert.rejects(() => service.updateStage("artist-a", "opp-a", input("confirmed")), (error) => error.getStatus() === 409);
  assert.equal(row.stage, "closed");
  assert.equal(calls.updated + calls.created + calls.audits.length, 0);
});

test("confirmation preserves independently advanced linked gig details", async () => {
  const { service, calls, input, setEvent, getEvent } = serviceFixture();
  const event = { id: "event-a", artistId: "artist-a", title: "Advanced show title", status: "cancelled", startsAt: new Date("2026-10-01T20:00:00Z") };
  setEvent(event);
  await service.updateStage("artist-a", "opp-a", input("confirmed"));
  assert.deepEqual(getEvent(), event);
  assert.equal(calls.created, 0);
  assert.deepEqual(calls.audits.map((audit) => audit.action), ["booking.stage_changed"]);
});

test("confirmation promotes a linked held gig without changing its schedule", async () => {
  const { service, calls, input, setEvent, getEvent, tx } = serviceFixture();
  const event = { id: "event-a", artistId: "artist-a", title: "Example Show", type: "gig", status: "hold",
    startsAt: new Date("2030-02-15T01:00:00Z"), endsAt: new Date("2030-02-15T04:00:00Z"), timezone: "America/Chicago" };
  setEvent(event);
  tx.bandEvent.update = async ({ where, data }) => {
    assert.deepEqual(where, { id: event.id, artistId: event.artistId });
    setEvent({ ...event, ...data });
    return getEvent();
  };
  await service.updateStage("artist-a", "opp-a", input("confirmed"));
  assert.deepEqual(getEvent(), { ...event, status: "confirmed" });
  assert.equal(calls.created, 0);
  assert.deepEqual(calls.audits.map((audit) => audit.action), ["event.confirmed_from_opportunity", "booking.stage_changed"]);
});

test("confirmation reviews second-hold evidence for the linked show's local date", async () => {
  const { service, row, calls, input, setEvent, tx } = serviceFixture();
  row.stage = "hold";
  row.targetDate = new Date("2030-02-15T12:00:00Z");
  setEvent({
    id: "event-a", artistId: row.artistId, type: "gig", status: "hold",
    startsAt: new Date("2030-02-15T01:00:00Z"), timezone: "America/Chicago"
  });
  tx.bookingReply.findMany = async () => [{
    evidence: [{ venueHolds: [{ date: "2030-02-14", position: 2 }] }]
  }];
  calls.beforeWrite = () => assert.fail("The local date's venue hold must be reviewed before writing");

  await assert.rejects(service.updateStage(row.artistId, row.id, input("confirmed")), /second hold/);
  assert.equal(calls.updated, 0);
});

test("serialization and concurrent linked-gig creation errors require a fresh review", async () => {
  const { service, calls, input } = serviceFixture();
  for (const code of ["P2034", "P2002"]) {
    calls.transactionError = { code };
    await assert.rejects(() => service.updateStage("artist-a", "opp-a", input("confirmed")), (error) => error.getStatus() === 409);
  }
  assert.equal(calls.updated + calls.created + calls.audits.length, 0);
});

const writerQueue = 'LOCK TABLE "BandEvent" IN SHARE ROW EXCLUSIVE MODE';

function stageWithAborts(...errors) {
  const { service, row, input, tx, calls } = serviceFixture();
  const steps = [];
  const read = tx.bookingOpportunity.findFirst;
  tx.$executeRaw = async (sql) => { steps.push(sql.join("?")); };
  tx.bookingOpportunity.findFirst = async (args) => {
    steps.push("read");
    if (errors.length) throw errors.shift();
    return read(args);
  };
  return { steps, calls, confirm: () => service.updateStage(row.artistId, row.id, input("confirmed")) };
}

test("Confirmed retries a serialization abort behind show writers without taking the band lock", async () => {
  const { steps, calls, confirm } = stageWithAborts({ code: "P2034" });
  assert.equal((await confirm()).stage, "confirmed");
  assert.deepEqual(steps, ["read", writerQueue, "read"]);
  assert.equal(calls.created, 1);
  assert.equal(calls.updated, 1);
});

test("Confirmed still asks for review if another show was linked during a retry", async () => {
  const { steps, calls, confirm } = stageWithAborts({ code: "P2034" }, { code: "P2002" });
  await assert.rejects(confirm(), { status: 409, message: BOOKING_STAGE_STALE_MESSAGE });
  assert.deepEqual(steps, ["read", writerQueue, "read"]);
  assert.equal(calls.created + calls.updated, 0);
});

test("Confirmed stops after three aborts without claiming the booking changed", async () => {
  const { steps, confirm } = stageWithAborts(...Array(3).fill({ code: "P2034" }));
  await assert.rejects(confirm(), { status: 409, message: "Could not save the show. Try again." });
  assert.deepEqual(steps, ["read", writerQueue, "read", writerQueue, "read"]);
});

async function expectLockConflict(save, message) {
  let attempts = 0;
  const client = {
    $transaction: async (work) => {
      attempts++;
      return work({
        $queryRaw: async () => {
          const cause = { originalCode: "40001", kind: "TransactionWriteConflict" };
          throw { code: "P2010", meta: { driverAdapterError: { name: "DriverAdapterError", cause } } };
        }
      });
    }
  };
  await assert.rejects(save({ client }), { status: 409, message });
  assert.equal(attempts, 1, "a replay could overwrite the other bandmate's changes");
}

test("a raw lock abort reports a changed booking without replaying the hold", async () => {
  await expectLockConflict(db => new BookingHoldsService(db).place("artist-a", "opp-a", {
    date: "2041-07-01", expiresOn: "2041-06-10"
  }, {}), BOOKING_STAGE_STALE_MESSAGE);
});

for (const action of ["start", "pass"]) {
  test(`a raw lock abort reports a changed deal without replaying ${action}`, async () => {
    await expectLockConflict(db => {
      const deals = new DealFlowService(db, {}, {});
      return action === "start"
        ? deals.start("artist-a", { opportunityId: "opp-a" }, {})
        : deals.pass("artist-a", "deal-a", {});
    }, "This deal changed while you were working on it. Reload and try again.");
  });
}

test("deal acceptance rechecks the locked deal after a PostgreSQL abort", async () => {
  const steps = [];
  let first = true;
  const client = {
    $transaction: async (work, options) => {
      assert.equal(options.isolationLevel, "Serializable");
      return work({
        $executeRaw: async (sql) => { steps.push(sql.join("?")); },
        $queryRaw: async () => {
          steps.push("lock deal");
          if (first) {
            first = false;
            throw { name: "DriverAdapterError", cause: { originalCode: "40001", kind: "TransactionWriteConflict" } };
          }
          return [{ id: "deal-a" }];
        },
        dealOffer: { findFirstOrThrow: async () => ({ id: "deal-a", status: "accepted" }) }
      });
    }
  };
  const deals = new DealFlowService({ client }, {}, {});
  await assert.rejects(deals.accept("artist-a", "deal-a", { basis: "their_offer" }, {}),
    { status: 409, message: "This deal is already accepted." });
  assert.deepEqual(steps, ["lock deal", writerQueue, "lock deal"]);
});

test("stage HTTP input requires a precise version and rejects unknown data", () => {
  const valid = { stage: "confirmed", expectedUpdatedAt: "2026-09-06T18:00:00.123Z" };
  assert.equal(bookingOpportunityStageSchema.safeParse(valid).success, true);
  for (const invalid of [{ stage: "confirmed" }, { ...valid, expectedUpdatedAt: "2026-09-06" }, { ...valid, expectedUpdatedAt: "2026-09-06T18:00:00" }, { ...valid, expectedUpdatedAt: "not-a-date" }, { ...valid, stage: "pitch" }, { ...valid, artistId: "artist-b" }]) {
    assert.equal(bookingOpportunityStageSchema.safeParse(invalid).success, false);
  }
});

test("confirmation checks time off before writing and records an explicit override", async () => {
  const { service, row, calls, input, tx } = serviceFixture();
  row.targetDate = new Date("2031-02-15T12:00:00Z");
  tx.memberUnavailability.findMany = async ({ where }) => {
    assert.equal(where.artistId, row.artistId);
    return [{ bandMemberId: "member-a", bandMember: { name: "Example Drummer" },
      startsOn: new Date("2031-02-15"), endsOn: new Date("2031-02-15") }];
  };
  const confirm = input("confirmed");
  await assert.rejects(service.updateStage(row.artistId, row.id, confirm), /Example Drummer away/);
  assert.equal(calls.updated, 0);
  assert.equal(calls.created, 0);
  await service.updateStage(row.artistId, row.id, { ...confirm, acknowledgeConflicts: true });
  assert.deepEqual(calls.audits.at(-1).metadata.acknowledgedConflicts, ["time_off"]);
});

test("Booked it checks a new evening show against time off on the band's local day", async () => {
  const { service, row, calls, tx } = serviceFixture();
  tx.managerSettings.findUnique = async ({ where }) => {
    assert.deepEqual(where, { artistId: row.artistId });
    return { timezone: "America/Chicago" };
  };
  const blockedDay = new Date("2030-02-15");
  tx.memberUnavailability.findMany = async ({ where }) => where.OR.some(({ startsOn }) => +startsOn.lte === +blockedDay)
    ? [{ bandMemberId: "member-a", bandMember: { name: "Example Drummer" }, startsOn: blockedDay, endsOn: blockedDay }]
    : [];
  tx.auditEvent = { findFirst: async () => null };
  calls.beforeWrite = () => assert.fail("Booked it reached a write before warning about time off");

  await assert.rejects(service.booked(row.artistId, row.id, {
    date: "2030-02-15T20:00:00-06:00"
  }, "manager@example.com", "test-manager"), /Example Drummer away/);
  assert.equal(calls.updated + calls.created + calls.audits.length, 0);
});

test("Booked it checks time off on the date in the band's recorded timezone", async () => {
  const { service, row, calls, tx } = serviceFixture();
  tx.auditEvent = { findFirst: async () => null };
  tx.managerSettings.findUnique = async () => ({ timezone: "America/Chicago" });
  tx.memberUnavailability.findMany = async () => [{
    bandMemberId: "member-a", bandMember: { name: "Example Drummer" },
    startsOn: new Date("2031-02-15"), endsOn: new Date("2031-02-15")
  }];
  calls.beforeWrite = () => assert.fail("The local date must be reviewed before writing");

  await assert.rejects(
    service.booked(row.artistId, row.id, { date: "2031-02-16T01:00:00Z" }, "owner@example.test", "operator-a"),
    /Example Drummer away/
  );
  assert.equal(calls.created, 0);
});

function bookedFixture(approvals) {
  const fixture = serviceFixture(approvals);
  const { service, row, calls, tx, getEvent, setEvent } = fixture;
  row.venueId = "example-hall";
  let conflict = false;
  tx.bandEvent.update = async ({ where, data }) => {
    assert.deepEqual(where, { id: getEvent().id, artistId: row.artistId });
    const updated = { ...getEvent(), ...data };
    setEvent(updated);
    return updated;
  };
  let tasks = [];
  tx.managerSettings = { findUnique: async () => ({ timezone: "America/Chicago" }) };
  tx.bandEvent.findMany = async ({ where }) => {
    assert.equal(where.artistId, row.artistId);
    return conflict ? [{ startsAt: new Date("2030-02-15T20:00:00Z"), timezone: null }] : [];
  };
  tx.auditEvent = { findFirst: async () => calls.audits.find(({ action }) => action === "booking.booked") };
  const holdCleanups = [];
  tx.task = {
    createMany: async ({ data }) => { tasks = data; },
    updateMany: async ({ where, data }) => { holdCleanups.push(["task", where.sourceKey.startsWith, data.status]); return { count: 0 }; }
  };
  // Booked it also ends any tentative hold on the booking (a plain update; the stage write above holds the row).
  const stageUpdateMany = tx.bookingOpportunity.updateMany;
  tx.bookingOpportunity.updateMany = async (args) => {
    if (!args.where.updatedAt) {
      assert.deepEqual(args, { where: { artistId: row.artistId, id: row.id }, data: { holdExpiresOn: null } });
      holdCleanups.push(["opportunity", args.data.holdExpiresOn]);
      return { count: 1 };
    }
    return stageUpdateMany(args);
  };
  tx.venue = { updateMany: async ({ where, data }) => {
    assert.deepEqual(where, { id: row.venueId, artistId: row.artistId });
    assert.equal(data.nextContactAt, null);
  } };
  tx.bookingCampaignRecipient = { updateManyAndReturn: async () => [] };
  tx.bookingProspect = { updateManyAndReturn: async () => [] };
  tx.bookingOpportunity.findFirstOrThrow = async () => ({ ...row, tasks });
  const book = (date) => service.booked(row.artistId, row.id, { date }, "manager@example.com", "test-manager");
  return { ...fixture, book, holdCleanups, setConflict: (value) => { conflict = value; } };
}

test("Booked it creates the checklist once and returns a conflict before writing for a competing show", async () => {
  const { book, calls, getEvent, holdCleanups, setConflict } = bookedFixture();
  setConflict(true);
  await assert.rejects(() => book("2030-02-15"), (error) => error.getStatus() === 409);
  assert.equal(calls.updated, 0);
  setConflict(false);
  const result = await book("2030-02-15T12:00:00.000Z");
  assert.equal(result.opportunity.stage, "confirmed");
  assert.equal(getEvent().timezone, "America/Chicago");
  assert.equal(getEvent().startsAt.toISOString(), "2030-02-15T12:00:00.000Z");
  assert.equal(getEvent().endsAt.toISOString(), "2030-02-15T14:00:00.000Z");
  assert.equal(result.tasks.length, 6);
  assert.equal(new Set(result.tasks.map(({ sourceKey }) => sourceKey)).size, 6);
  assert.deepEqual(holdCleanups, [["opportunity", null], ["task", "booking-hold:opp-a:", "done"]]);
  assert.deepEqual(await book("2030-03-01"), result);
  assert.equal(holdCleanups.length, 2, "a repeat Booked it writes nothing");
  assert.equal(calls.created, 1);
  assert.equal(calls.updated, 1);
});

function bookedCalendarFixture(startsAt) {
  const drafts = [];
  const fixture = bookedFixture({
    createMany: async (artistId, specs, options) => {
      assert.equal(artistId, fixture.row.artistId);
      assert.deepEqual(options, { tx: fixture.tx });
      drafts.push(...specs);
    }
  });
  const { row, setEvent, getEvent, tx } = fixture;
  setEvent({
    id: "event-a", artistId: row.artistId, opportunityId: row.id, title: row.title, type: "gig", status: "hold", startsAt,
    endsAt: new Date("2030-02-16T04:00:00Z"), timezone: "America/Chicago"
  });
  tx.bandEvent.findFirst = async ({ where }) => {
    assert.deepEqual(where, { id: getEvent().id, artistId: row.artistId });
    return { ...getEvent(), approvals: drafts };
  };
  return { ...fixture, drafts };
}

for (const [scenario, recordedStart] of [
  ["rescheduling a linked show", new Date("2030-02-16T00:30:00Z")],
  ["adding the first start time to a linked show", null]
]) {
  test(`Booked it prepares one Calendar approval when explicitly ${scenario}`, async () => {
    const { book, getEvent, drafts } = bookedCalendarFixture(recordedStart);
    const input = "2030-02-15T20:00:00-06:00";
    const result = await book(input);
    assert.equal(result.event.id, "event-a");
    assert.equal(getEvent().startsAt.toISOString(), "2030-02-16T02:00:00.000Z");
    assert.equal(getEvent().status, "confirmed");
    assert.equal(drafts.length, 1);
    const [approval] = drafts;
    assert.equal(approval.status, "pending");
    assert.equal(approval.actionType, "calendar_hold_batch");
    assert.equal(approval.eventId, result.event.id);
    const [hold] = approval.payload.holds;
    assert.equal(hold.start, "2030-02-16T02:00:00.000Z");
    assert.equal(hold.end, "2030-02-16T04:00:00.000Z");
    assert.equal(hold.timeZone, "America/Chicago");
    assert.equal(hold.kind, "confirmed");
    assert.equal(result.tasks.find(({ sourceKey }) => sourceKey.endsWith(":day-of")).dueAt.toISOString(), "2030-02-14T00:00:00.000Z");

    assert.deepEqual(await book(input), result);
    assert.equal(drafts.length, 1);
  });
}

test("a date-only confirmation without a recorded start does not prepare Calendar logistics", async () => {
  const { book, drafts } = bookedCalendarFixture(null);
  await book("2030-02-15");
  assert.deepEqual(drafts, []);
});

test("Booked it records a date-only confirmation without inventing show times", async () => {
  const { book } = bookedFixture();
  const { opportunity, event, tasks } = await book("2030-02-15");
  assert.equal(opportunity.targetDate.toISOString(), "2030-02-15T12:00:00.000Z");
  assert.equal(event.status, "confirmed");
  assert.equal(event.startsAt, null);
  assert.equal(event.endsAt, null);
  assert.equal(event.timezone, null);
  assert.equal(tasks.find(({ sourceKey }) => sourceKey.endsWith(":day-of")).dueAt.toISOString(), "2030-02-14T00:00:00.000Z");
});

test("a date-only confirmation preserves the linked show's recorded evening interval", async () => {
  const { book, row, setEvent } = bookedFixture();
  const timing = {
    startsAt: new Date("2030-02-16T02:00:00Z"),
    endsAt: new Date("2030-02-16T04:00:00Z"),
    timezone: "America/Chicago"
  };
  setEvent({ id: "event-a", artistId: row.artistId, status: "hold", ...timing });

  const { event } = await book("2030-02-15");
  assert.equal(event.status, "confirmed");
  assert.deepEqual(event.startsAt, timing.startsAt);
  assert.deepEqual(event.endsAt, timing.endsAt);
  assert.equal(event.timezone, timing.timezone);
});

test("a date-only confirmation cannot silently move a show with recorded times", async () => {
  const { book, row, calls, setEvent, getEvent } = bookedFixture();
  const held = {
    id: "event-a", artistId: row.artistId, status: "hold",
    startsAt: new Date("2030-02-16T02:00:00Z"), endsAt: new Date("2030-02-16T04:00:00Z"), timezone: "America/Chicago"
  };
  setEvent(held);

  await assert.rejects(book("2030-02-16"), /Update the linked show's date and time/);
  assert.equal(calls.updated + calls.created + calls.audits.length, 0);
  assert.deepEqual(getEvent(), held);
});

test("an explicit later start clears a recorded end that would precede it", async () => {
  const { book, row, setEvent } = bookedFixture();
  setEvent({
    id: "event-a", artistId: row.artistId, status: "hold",
    startsAt: new Date("2030-02-15T18:00:00Z"), endsAt: new Date("2030-02-15T20:00:00Z"), timezone: "America/Chicago"
  });

  const { event } = await book("2030-02-15T21:00:00Z");
  assert.equal(event.startsAt.toISOString(), "2030-02-15T21:00:00.000Z");
  assert.equal(event.endsAt, null);
  assert.equal(event.timezone, "America/Chicago");
});

test("Booking links only to a recipient of this band's campaign", async () => {
  const service = new BookingOpportunitiesService({ client: { bookingOpportunity: {
    findMany: async ({ include }) => include.campaignRecipients
  } } });
  const recipients = await service.list("artist-a");
  assert.deepEqual(recipients.where, { campaign: { artistId: "artist-a" } });
  assert.deepEqual(recipients.select, { id: true });
  assert.equal(recipients.take, 1);
});

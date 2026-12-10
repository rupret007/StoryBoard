import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { ConfigService } from "@nestjs/config";
import { createRequire } from "node:module";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();
const require = createRequire(import.meta.url);
const { createPrismaClient } = require("../../dist/lib/prisma.js");
const { AuditService } = require("../../dist/audit/audit.service.js");
const { ApprovalsService } = require("../../dist/approvals/approvals.service.js");
const { OperationsService } = require("../../dist/operations/operations.service.js");
const { CalendarFeedService } = require("../../dist/calendar-feed/calendar-feed.service.js");
const { MockGoogleCalendarAdapter } = require("../../dist/integrations/adapters/mock/mock-adapters.js");

const client = createPrismaClient();
const prisma = { client };
const audit = new AuditService(prisma);
const artists = [];
const operators = [];
after(async () => {
  await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.operator.deleteMany({ where: { id: { in: operators } } });
  await client.$disconnect();
});

test("confirmation checks availability, queues one Calendar approval, and publishes tentative holds in the private feed", async () => {
  const suffix = randomUUID();
  const { id: artistId } = await client.artist.create({ data: { name: "Example Band", slug: `calendar-${suffix}` } });
  artists.push(artistId);
  const owner = await client.operator.create({ data: { email: `owner-${suffix}@example.test` } });
  operators.push(owner.id);
  await client.artistMembership.create({ data: { artistId, operatorId: owner.id, role: "owner" } });
  await client.managerSettings.create({ data: { artistId, timezone: "America/Chicago" } });
  const venue = await client.venue.create({ data: { artistId, name: "Example Hall", city: "Example City", addressLine: "12 Example Way" } });
  const contact = await client.contact.create({ data: { artistId, venueId: venue.id, fullName: "Example Booker", email: "booking@example.test" } });
  await client.venue.update({ where: { id: venue.id }, data: { primaryContactId: contact.id } });
  const opportunity = await client.bookingOpportunity.create({ data: {
    artistId, venueId: venue.id, title: "Example Confirmed Show", stage: "confirmed", targetDate: new Date("2041-02-10T12:00:00Z")
  } });
  await client.bookingOpportunity.createMany({ data: [
    { artistId, venueId: venue.id, title: "Example Active Hold", stage: "hold", targetDate: new Date("2041-02-12T12:00:00Z"), holdExpiresOn: new Date("2041-02-02") },
    { artistId, venueId: venue.id, title: "Example Expired Hold", stage: "hold", targetDate: new Date("2041-02-13T12:00:00Z"), holdExpiresOn: new Date("2041-01-30") }
  ] });
  const member = await client.bandMember.create({ data: { artistId, name: "Example Drummer" } });
  await client.memberUnavailability.create({ data: { artistId, bandMemberId: member.id, startsOn: new Date("2041-02-10"), endsOn: new Date("2041-02-10") } });

  const calendar = new MockGoogleCalendarAdapter();
  const providerCalls = [];
  const notifications = [];
  const approvals = new ApprovalsService(prisma, audit, { resolveForArtist: async () => ({ calendar: {
    mode: "mock", proposeHold(input) {
      providerCalls.push(input);
      return calendar.proposeHold(input);
    }
  } }) }, { enqueueApprovalNotify: async (entry) => notifications.push(entry) });
  const operations = new OperationsService(prisma, audit, approvals);
  const eventInput = {
    type: "gig", status: "confirmed", opportunityId: opportunity.id, title: opportunity.title, venueId: venue.id, currency: "USD", guaranteeMinor: 50000,
    timezone: "America/Chicago", startsAt: "2041-02-11T01:00:00Z", endsAt: "2041-02-11T04:00:00Z",
    loadInAt: "2041-02-10T23:00:00Z", setAt: "2041-02-11T02:00:00Z", curfewAt: "2041-02-11T04:00:00Z"
  };
  const create = (input) => operations.createEvent(artistId, input, owner.email, owner.id);
  await assert.rejects(create(eventInput), /Example Drummer away/);
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 0);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);
  const event = await create({ ...eventInput, acknowledgeConflicts: true });
  assert.equal(event.logisticsAssessment.channels.calendar.state, "pending");
  const request = await client.approvalRequest.findFirstOrThrow({ where: { eventId: event.id, artistId } });
  assert.equal(request.status, "pending");
  const [hold] = request.payload.holds;
  assert.equal(hold.location, "Example Hall, 12 Example Way, Example City");
  for (const label of ["Load-in", "Set", "Curfew", "Venue contact: Example Booker", "Guarantee: $500.00"]) {
    assert.ok(hold.description.includes(label));
  }
  await operations.patchEvent(artistId, event.id, { guestListNotes: "Four names" }, owner.email, owner.id);
  assert.equal(await client.approvalRequest.count({ where: { eventId: event.id, artistId } }), 1);
  assert.deepEqual(providerCalls, []);
  assert.deepEqual(notifications, []);
  await assert.rejects(approvals.executeApproved(artistId, request.id, owner.email, { actorOperatorId: owner.id }));
  assert.deepEqual(providerCalls, []);
  await approvals.approve(artistId, request.id, owner.email, owner.id);
  const executed = await approvals.executeApproved(artistId, request.id, owner.email, { actorOperatorId: owner.id });
  assert.equal(executed.status, "executed");
  assert.deepEqual(providerCalls, [hold]);
  assert.match((await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } })).calendarEventId, /^mock-cal-/);

  const feed = new CalendarFeedService(prisma, audit, new ConfigService({ API_URL: "https://example.test" }));
  const { url } = await feed.rotate(owner, artistId);
  const ics = await feed.read(new URL(url).pathname.split("/").at(-1).slice(0, -4), new Date("2041-02-01T12:00:00Z"));
  assert.match(ics, /DTSTART;VALUE=DATE:20410212\r\nDTEND;VALUE=DATE:20410213\r\nSUMMARY:Example Active Hold \(Gig\)/);
  assert.match(ics, /STATUS:TENTATIVE\r\nTRANSP:TRANSPARENT/);
  assert.match(ics, /STATUS:CONFIRMED/);
  assert.equal(ics.match(/SUMMARY:Example Confirmed Show/g)?.length, 1);
  assert.doesNotMatch(ics, /Expired Hold|Example Booker|500\.00/);
});

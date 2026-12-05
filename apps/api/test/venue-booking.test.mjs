import test, { after, before } from "node:test";
import {
  DFW_VENUE_PACK_CANONICAL,
  DFW_WEB_APPLICATION_VENUE_SLUGS,
  resolveVenuePackOutreachContext
} from "@storyboard/shared";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (file) => {
  const mod = await import(pathToFileURL(join(dir, "..", "dist", "venues", file)).href);
  return mod.default ?? mod;
};

const { VenueBookingService } = await load("venue-booking.service.js");

const markerSlug = "example-hall";
const venuePackMarker = `seed:dfw-venue-pack:${markerSlug}`;
const exampleApplyUrl = "https://venue.example.com/apply";
const catalogVenue = {
  slug: markerSlug,
  name: "Example Hall",
  city: "Example City",
  region: "Example Region",
  capacity: null,
  matchKeys: ["example hall"],
  email: "booking@catalog.example.com",
  phone: "555-0101",
  applyUrl: "https://catalog.example.com/apply"
};

before(() => {
  DFW_VENUE_PACK_CANONICAL.push(catalogVenue);
  DFW_WEB_APPLICATION_VENUE_SLUGS.add(markerSlug);
});
after(() => {
  DFW_VENUE_PACK_CANONICAL.pop();
  DFW_WEB_APPLICATION_VENUE_SLUGS.delete(markerSlug);
});

const exampleVenue = {
  id: "venue-example",
  artistId: "artist-a",
  name: "Example Hall",
  city: "Example City",
  region: null,
  capacity: null,
  notes: `${venuePackMarker} — Apply URL: ${exampleApplyUrl}`
};

const exampleContact = {
  id: "contact-example",
  artistId: "artist-a",
  venueId: "venue-example",
  contactKind: "venue_staff",
  fullName: "Example Hall booking",
  email: "buyer@venue.example.com",
  phone: null,
  notes: `${venuePackMarker} booking contact. Apply URL: ${exampleApplyUrl}`
};

function serviceFixture({ venue = exampleVenue, contacts = [exampleContact] } = {}) {
  const state = {
    venue,
    contacts,
    prospects: [],
    tasks: [],
    opportunities: []
  };
  const prospectsService = {
    create: async (artistId, data) => {
      const row = {
        id: "prospect-1",
        artistId,
        ...data,
        contactId: data.contactId ?? null,
        venue: state.venue,
        contact: state.contacts.find((contact) => contact.id === data.contactId) ?? null,
        opportunity: null
      };
      state.prospects.push(row);
      return row;
    }
  };
  const tasksService = {
    create: async (artistId, data) => {
      const row = { id: `task-${state.tasks.length + 1}`, artistId, ...data };
      state.tasks.push(row);
      return row;
    }
  };
  const prisma = {
    client: {
      venue: {
        findFirst: async ({ where }) =>
          where.id === state.venue.id && where.artistId === state.venue.artistId
            ? state.venue
            : null
      },
      contact: {
        findFirst: async ({ where }) => {
          const rows = state.contacts.filter(
            (contact) => contact.artistId === where.artistId && contact.venueId === where.venueId
          );
          if (where.email?.not === null) {
            return rows.find((contact) => Boolean(contact.email?.trim())) ?? null;
          }
          return rows[0] ?? null;
        },
        findMany: async ({ where }) =>
          state.contacts.filter(
            (contact) => contact.artistId === where.artistId && contact.venueId === where.venueId
          )
      },
      bookingProspect: {
        findFirst: async ({ where }) =>
          state.prospects.find(
            (p) =>
              p.artistId === where.artistId &&
              p.sourceSystem === where.sourceSystem &&
              p.sourceRef === where.sourceRef
          ) ?? null
      },
      bookingOpportunity: {
        findFirst: async ({ where }) => {
          if (where.venueId !== state.venue.id || where.artistId !== state.venue.artistId) {
            return null;
          }
          return (
            state.opportunities.find(
              (row) => row.venueId === where.venueId && row.stage !== "closed"
            ) ?? null
          );
        },
        create: async ({ data }) => {
          const row = { id: "opp-1", ...data, venue: state.venue };
          state.opportunities.push(row);
          return row;
        }
      },
      task: {
        findFirst: async () => null
      }
    }
  };
  const service = new VenueBookingService(
    prisma,
    { log: async () => {} },
    prospectsService,
    tasksService
  );
  return { service, state };
}

function applicationFixture(applyUrl, { email = null, notesSource = "venue" } = {}) {
  const notes = `Apply URL: ${applyUrl}`;
  return serviceFixture({
    venue: {
      ...exampleVenue,
      name: "Test application venue",
      notes: notesSource === "venue" ? notes : null
    },
    contacts: [{
      ...exampleContact,
      email,
      notes: notesSource === "contact" ? notes : null
    }]
  });
}

test("getPackDetail surfaces booking email, apply URL, and web-application flag", async () => {
  const { service } = serviceFixture();
  const detail = await service.getPackDetail("artist-a", "venue-example");
  assert.equal(detail.pack.bookingEmail, "buyer@venue.example.com");
  assert.equal(detail.pack.applyUrl, exampleApplyUrl);
  assert.equal(detail.pack.webApplicationFirst, true);
});

for (const [label, name] of [["exact", catalogVenue.name], ["partial", `${catalogVenue.name} Annex`]]) {
  test(`a venue with a ${label} catalog name match cannot inherit outreach`, async () => {
    const venue = { ...exampleVenue, id: "venue-other", name, notes: null };
    assert.equal(resolveVenuePackOutreachContext(venue).pack, catalogVenue);
    const { service, state } = serviceFixture({ venue });
    const detail = await service.getPackDetail(venue.artistId, venue.id);
    assert.deepEqual(detail.contacts, []);
    assert.equal(detail.pack.slug, null);
    assert.equal(detail.pack.bookingEmail, null);
    assert.equal(detail.pack.phone, null);
    assert.equal(detail.pack.applyUrl, null);
    assert.equal(detail.pack.webApplicationFirst, false);
    await assert.rejects(
      service.createProspectFromVenue(venue.artistId, venue.id, {}),
      (error) => error.getStatus() === 400
    );
    assert.equal(state.prospects.length, 0);
    assert.equal(state.tasks.length, 0);
  });
}

for (const notesSource of ["venue", "contact"]) {
  test(`same-slug venues use their own ${notesSource} application URL and linked contact`, async () => {
    const applyUrl = "https://other-venue.example.test/apply";
    const marker = venuePackMarker;
    const venue = {
      ...exampleVenue,
      id: "venue-other",
      notes: notesSource === "venue" ? `${marker} Apply URL: ${applyUrl}` : marker
    };
    const contact = {
      ...exampleContact,
      id: "contact-other",
      venueId: venue.id,
      email: "buyer@other-venue.example.test",
      phone: "555-0100",
      notes: notesSource === "contact" ? `${marker} Apply URL: ${applyUrl}` : null
    };
    const { service, state } = serviceFixture({ venue, contacts: [exampleContact, contact] });
    const detail = await service.getPackDetail(venue.artistId, venue.id);
    assert.deepEqual(detail.contacts, [contact]);
    assert.equal(detail.pack.bookingEmail, contact.email);
    assert.equal(detail.pack.phone, contact.phone);
    assert.equal(detail.pack.applyUrl, applyUrl);
    const result = await service.createProspectFromVenue(venue.artistId, venue.id, {});
    assert.equal(result.prospect.venueId, venue.id);
    assert.equal(result.prospect.contactId, contact.id);
    assert.equal(result.prospect.notes, `Venue pack apply URL: ${applyUrl}`);
    assert.equal(state.tasks[0].title, `Submit application at ${applyUrl}`);
  });
}

for (const foreignContact of [
  exampleContact,
  { ...exampleContact, venueId: null },
  { ...exampleContact, artistId: "artist-b", venueId: "venue-other" }
]) {
  test(`a pack-shaped contact for ${foreignContact.artistId}/${foreignContact.venueId} cannot supply another venue`, async () => {
    const venue = {
      ...exampleVenue,
      id: "venue-other",
      notes: venuePackMarker
    };
    const { service, state } = serviceFixture({ venue, contacts: [foreignContact] });
    const detail = await service.getPackDetail(venue.artistId, venue.id);
    assert.deepEqual(detail.contacts, []);
    assert.equal(detail.pack.bookingEmail, null);
    assert.equal(detail.pack.applyUrl, null);
    await assert.rejects(
      service.createProspectFromVenue(venue.artistId, venue.id, {}),
      (error) => error.getStatus() === 400
    );
    assert.equal(state.prospects.length, 0);
    assert.equal(state.tasks.length, 0);
  });
}

test("seeded venue without a contact exposes only its recorded application URL", async () => {
  const { service } = serviceFixture({ contacts: [] });
  const detail = await service.getPackDetail("artist-a", "venue-example");
  assert.equal(detail.pack.bookingEmail, null);
  assert.equal(detail.pack.applyUrl, exampleApplyUrl);
  const result = await service.createProspectFromVenue("artist-a", "venue-example", {});
  assert.equal(result.contactLinked, false);
  assert.equal(result.prospect.status, "discovered");
});

test("venue pack reads and prospect writes reject another artist's venue ID", async () => {
  const { service, state } = serviceFixture();
  await assert.rejects(service.getPackDetail("artist-b", "venue-example"),
    (error) => error.getStatus() === 404);
  await assert.rejects(service.createProspectFromVenue("artist-b", "venue-example", {}),
    (error) => error.getStatus() === 404);
  assert.equal(state.prospects.length, 0);
  assert.equal(state.tasks.length, 0);
});

test("createProspectFromVenue links contact and creates application task for web-form venues", async () => {
  const { service, state } = serviceFixture();
  const result = await service.createProspectFromVenue("artist-a", "venue-example", {}, "owner", "op-1");
  assert.equal(result.created, true);
  assert.equal(result.contactLinked, true);
  assert.equal(result.prospect.contactId, "contact-example");
  assert.equal(result.prospect.status, "qualified");
  assert.equal(state.tasks.length, 1);
  assert.match(state.tasks[0].title, /Submit application at/);
  assert.match(result.outreachNote, /Your team owns outreach.*Nothing sends automatically/);
  assert.equal(result.travisNote, result.outreachNote);
});

test("createProspectFromVenue is idempotent per venue", async () => {
  const { service, state } = serviceFixture();
  await service.createProspectFromVenue("artist-a", "venue-example", {}, "owner", "op-1");
  state.contacts = [];
  const second = await service.createProspectFromVenue("artist-a", "venue-example", {}, "owner", "op-1");
  assert.equal(second.created, false);
  assert.equal(second.contactLinked, true);
  assert.match(second.outreachNote, /Your team owns outreach.*Nothing sends automatically/);
  assert.equal(second.travisNote, second.outreachNote);
  assert.equal(state.prospects.length, 1);
  assert.equal(state.tasks.length, 1);
});

const unsafeApplyUrls = [
  ["credentialed HTTPS", "https://user:secret@venue.example.test/apply"],
  ["credentialed HTTP", "http://user:secret@venue.example.test/apply"],
  ["malformed HTTPS", "https://[invalid]/apply"],
  ["oversized HTTPS", `https://venue.example.test/${"a".repeat(2000)}`],
  ["JavaScript", "javascript:alert(1)"],
  ["data", "data:text/html,application"],
  ["file", "file:///tmp/application.html"]
];

for (const notesSource of ["venue", "contact"]) {
  for (const [label, applyUrl] of unsafeApplyUrls) {
    test(`createProspectFromVenue rejects ${label} in ${notesSource} notes without an email`, async () => {
      const { service, state } = applicationFixture(applyUrl, { notesSource });
      await assert.rejects(
        service.createProspectFromVenue("artist-a", "venue-example", {}, "owner", "op-1"),
        (error) => error.getStatus() === 400 && /booking contact email or.*apply URL/.test(error.message)
      );
      assert.equal(state.prospects.length, 0);
      assert.equal(state.tasks.length, 0);
    });

    test(`createProspectFromVenue ignores ${label} in ${notesSource} notes when an email exists`, async () => {
      const { service, state } = applicationFixture(applyUrl, {
        email: "buyer@example.test",
        notesSource
      });
      const result = await service.createProspectFromVenue("artist-a", "venue-example", {}, "owner", "op-1");
      assert.equal(result.created, true);
      assert.equal(result.contactLinked, true);
      assert.equal(result.prospect.status, "qualified");
      assert.equal(result.prospect.contactId, "contact-example");
      assert.equal(result.prospect.notes ?? null, null);
      assert.equal(result.applicationTask, null);
      assert.equal(state.prospects.length, 1);
      assert.equal(state.tasks.length, 0);
    });
  }
}

for (const protocol of ["http", "https"]) {
  test(`createProspectFromVenue preserves safe ${protocol} application links without a contact`, async () => {
    const applyUrl = `${protocol}://venue.example.test/apply`;
    const { service, state } = applicationFixture(applyUrl);
    state.contacts = [];
    const result = await service.createProspectFromVenue("artist-a", "venue-example", {}, "owner", "op-1");
    assert.equal(result.created, true);
    assert.equal(result.contactLinked, false);
    assert.equal(result.prospect.status, "discovered");
    assert.equal(result.prospect.contactId, null);
    assert.equal(result.prospect.notes, `Venue pack apply URL: ${applyUrl}`);
    assert.equal(result.applicationTask.title, `Submit application at ${applyUrl}`);
    state.contacts = [exampleContact];
    const second = await service.createProspectFromVenue("artist-a", "venue-example", {}, "owner", "op-1");
    assert.equal(second.created, false);
    assert.equal(second.contactLinked, false);
    assert.equal(state.prospects.length, 1);
    assert.equal(state.tasks.length, 1);
  });
}

test("createProspectFromVenue reports a linked contact even without an email", async () => {
  const { service } = applicationFixture("https://venue.example.test/apply");
  const result = await service.createProspectFromVenue("artist-a", "venue-example", {}, "owner", "op-1");
  assert.equal(result.contactLinked, true);
  assert.equal(result.prospect.contactId, "contact-example");
  assert.equal(result.prospect.status, "discovered");
});

test("createOpportunityFromVenue links venue and defaults title", async () => {
  const { service, state } = serviceFixture();
  const opp = await service.createOpportunityFromVenue("artist-a", "venue-example", {}, "owner", "op-1");
  assert.equal(opp.venueId, "venue-example");
  assert.equal(opp.title, "Example Hall — booking");
  assert.equal(opp.created, true);
  assert.equal(state.opportunities.length, 1);
});

test("createOpportunityFromVenue is idempotent while an open opportunity exists", async () => {
  const { service, state } = serviceFixture();
  const first = await service.createOpportunityFromVenue("artist-a", "venue-example", {}, "owner", "op-1");
  const second = await service.createOpportunityFromVenue("artist-a", "venue-example", {}, "owner", "op-1");
  assert.equal(first.id, second.id);
  assert.equal(second.created, false);
  assert.equal(state.opportunities.length, 1);
});

test("createProspectFromVenue prefers a contact with an email over a newer phone-only contact", async () => {
  const phoneOnly = {
    ...exampleContact,
    id: "contact-phone",
    email: null,
    phone: "555-0199",
    updatedAt: new Date("2026-12-05T00:00:00Z")
  };
  const withEmail = {
    ...exampleContact,
    id: "contact-email",
    email: "buyer@venue.example.com",
    phone: null,
    updatedAt: new Date("2026-01-01T00:00:00Z")
  };
  const { service, state } = serviceFixture({ contacts: [phoneOnly, withEmail] });
  const detail = await service.getPackDetail("artist-a", "venue-example");
  assert.equal(detail.pack.bookingEmail, "buyer@venue.example.com");
  const result = await service.createProspectFromVenue("artist-a", "venue-example", {}, "owner", "op-1");
  assert.equal(result.created, true);
  assert.equal(result.contactLinked, true);
  assert.equal(result.prospect.contactId, "contact-email");
  assert.equal(result.prospect.status, "qualified");
  assert.equal(state.prospects[0].contactId, "contact-email");
});

test("createProspectFromVenue rejects a phone-only contact when there is no apply URL", async () => {
  const { service, state } = serviceFixture({
    venue: { ...exampleVenue, notes: "No application link on this card." },
    contacts: [{
      ...exampleContact,
      email: null,
      phone: "555-0199",
      notes: null
    }]
  });
  await assert.rejects(
    service.createProspectFromVenue("artist-a", "venue-example", {}, "owner", "op-1"),
    (error) =>
      error.getStatus() === 400 &&
      /booking contact email or.*apply URL/.test(error.message) &&
      /phone-only contact is not enough/.test(error.message)
  );
  assert.equal(state.prospects.length, 0);
  assert.equal(state.tasks.length, 0);
});

test("createProspectFromVenue treats a blank email as missing", async () => {
  const { service, state } = serviceFixture({
    venue: { ...exampleVenue, notes: "No application link on this card." },
    contacts: [{
      ...exampleContact,
      email: "   ",
      phone: "555-0199",
      notes: null
    }]
  });
  await assert.rejects(
    service.createProspectFromVenue("artist-a", "venue-example", {}, "owner", "op-1"),
    (error) =>
      error.getStatus() === 400 &&
      /booking contact email or.*apply URL/.test(error.message) &&
      /phone-only contact is not enough/.test(error.message)
  );
  assert.equal(state.prospects.length, 0);
});

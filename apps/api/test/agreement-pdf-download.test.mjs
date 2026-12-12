import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { ForbiddenException, NotFoundException } from "@nestjs/common";

const require = createRequire(import.meta.url);
const { GUARDS_METADATA } = require("@nestjs/common/constants");
const { buildAgreementPdf } = require("../dist/operations/agreement-pdf.js");
const { OperationsService } = require("../dist/operations/operations.service.js");
const { DealsController } = require("../dist/operations/operations.controller.js");
const { SessionAuthGuard } = require("../dist/auth/session-auth.guard.js");

const agreement = {
  id: "agr-1",
  artistId: "band-a",
  dealOfferId: "deal-1",
  title: "Friday (headline)",
  status: "draft",
  renderedText: "Pay 500 USD (net).",
  dealOffer: {
    artistId: "band-a",
    performanceDate: new Date("2030-06-14T00:00:00.000Z"),
    buyerName: "Example Buyer",
    artist: { name: "North Wind" },
    event: {
      startsAt: new Date("2030-06-14T02:00:00.000Z"),
      locationName: "Side room",
      venue: { name: "Example Hall", city: "Nashville" }
    }
  }
};

function service() {
  const client = {
    dealOffer: {
      findFirst: async ({ where }) => (where.id === "deal-1" && where.artistId === "band-a" ? { id: "deal-1" } : null)
    },
    agreement: {
      findFirst: async ({ where }) => (
        where.id === "agr-1" && where.artistId === "band-a" && where.dealOfferId === "deal-1" ? agreement : null
      )
    }
  };
  return new OperationsService({ client }, { log: async () => {} }, {});
}

test("agreement pdf bytes are a real pdf with escaped agreement text", () => {
  const pdf = buildAgreementPdf({
    title: "Friday (headline)\r\nSet-Cookie: evil\"",
    status: "draft",
    renderedText: "Pay 500 USD (net).",
    bandName: "North Wind",
    venueName: "Example Hall, Nashville",
    performanceDate: "2030-06-14 (UTC)",
    buyerName: "Example Buyer"
  });
  assert.equal(pdf.bytes.subarray(0, 5).toString("latin1"), "%PDF-");
  const body = pdf.bytes.toString("latin1");
  assert.match(body, /Friday \\\(headline\\\)/);
  assert.match(body, /Band: North Wind/);
  assert.match(body, /Venue: Example Hall, Nashville/);
  assert.match(body, /Date: 2030-06-14 \\\(UTC\\\)/);
  assert.match(body, /Status: draft/);
  assert.match(body, /Pay 500 USD \\\(net\\\)\./);
  assert.equal(pdf.disposition, 'attachment; filename="Friday (headline) Set-Cookie: evil.pdf"');
  assert.doesNotMatch(pdf.disposition, /[\r\n]/);
});

test("agreement pdf lookup stays inside the active band", async () => {
  const operations = service();
  await assert.rejects(() => operations.agreementPdf("band-b", "deal-1", "agr-1"), (error) => {
    assert.ok(error instanceof NotFoundException);
    assert.match(error.message, /Deal not found/);
    return true;
  });
  await assert.rejects(() => operations.agreementPdf("band-a", "deal-1", "agr-other"), (error) => {
    assert.ok(error instanceof NotFoundException);
    assert.match(error.message, /Agreement not found/);
    return true;
  });
  const pdf = await operations.agreementPdf("band-a", "deal-1", "agr-1");
  assert.equal(pdf.bytes.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.match(pdf.bytes.toString("latin1"), /North Wind/);
  assert.match(pdf.disposition, /^attachment; filename="/);
});

test("deal agreement pdf route requires a session and band membership", async () => {
  const guards = Reflect.getMetadata(GUARDS_METADATA, DealsController) ?? [];
  assert.ok(guards.includes(SessionAuthGuard));

  let lookedUp = false;
  const denied = new DealsController(
    { agreementPdf: async () => { lookedUp = true; } },
    { resolveArtistId: async () => { throw new ForbiddenException("Not a member of this artist"); } },
    {}
  );
  await assert.rejects(
    () => denied.agreementPdf("deal-1", "agr-1", { id: "op" }, { storyboardSession: null }, {}, "band-b"),
    (error) => error instanceof ForbiddenException && /Not a member/.test(error.message)
  );
  assert.equal(lookedUp, false);

  const headers = {};
  const sent = [];
  const allowed = new DealsController(
    { agreementPdf: async (artistId, dealId, agreementId) => {
      assert.equal(artistId, "band-a");
      assert.equal(dealId, "deal-1");
      assert.equal(agreementId, "agr-1");
      return { bytes: Buffer.from("%PDF-1.4\n"), disposition: "attachment; filename=\"agreement.pdf\"" };
    } },
    { resolveArtistId: async () => "band-a" },
    {}
  );
  const reply = {
    header(name, value) { headers[name] = value; return this; },
    type(value) { headers["Content-Type"] = value; return this; },
    send(bytes) { sent.push(bytes); return bytes; }
  };
  await allowed.agreementPdf("deal-1", "agr-1", { id: "op" }, { storyboardSession: { currentArtistId: "band-a" } }, reply, "band-a");
  assert.equal(headers["Content-Type"], "application/pdf");
  assert.equal(headers["Content-Disposition"], "attachment; filename=\"agreement.pdf\"");
  assert.equal(headers["Cache-Control"], "private, no-store");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(sent[0].subarray(0, 5).toString("latin1"), "%PDF-");
});

test("an evening Central show keeps that day's date and includes the legal disclaimer", async () => {
  const evening = {
    ...agreement,
    renderedText: "Pay on arrival.",
    template: { legalDisclaimer: "Not legal advice — review before signing." },
    dealOffer: {
      ...agreement.dealOffer,
      performanceDate: new Date("2030-06-15T00:00:00.000Z"),
      event: {
        ...agreement.dealOffer.event,
        startsAt: new Date("2030-06-15T00:00:00.000Z"),
        timezone: "America/Chicago"
      }
    }
  };
  const fallback = {
    ...evening,
    dealOffer: {
      ...evening.dealOffer,
      performanceDate: null,
      event: { ...evening.dealOffer.event, timezone: null }
    }
  };
  const clientFor = (row) => ({
    dealOffer: {
      findFirst: async ({ where }) => (where.id === "deal-1" && where.artistId === "band-a" ? { id: "deal-1" } : null)
    },
    agreement: {
      findFirst: async ({ where }) => (
        where.id === "agr-1" && where.artistId === "band-a" && where.dealOfferId === "deal-1" ? row : null
      )
    }
  });
  for (const row of [evening, fallback]) {
    const operations = new OperationsService({ client: clientFor(row) }, { log: async () => {} }, {});
    await assert.rejects(() => operations.agreementPdf("band-b", "deal-1", "agr-1"), NotFoundException);
    await assert.rejects(() => operations.agreementPdf("band-a", "deal-other", "agr-1"), NotFoundException);
    const pdf = await operations.agreementPdf("band-a", "deal-1", "agr-1");
    const body = pdf.bytes.toString("latin1");
    assert.match(body, /2030-06-14/);
    assert.doesNotMatch(body, /2030-06-15/);
    assert.doesNotMatch(body, /UTC/);
    assert.match(body, /Not legal advice -- review before signing/);
    assert.doesNotMatch(body, /\?/);
  }
});

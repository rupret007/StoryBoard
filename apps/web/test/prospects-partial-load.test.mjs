import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = readFileSync(join(root, "src/app/(app)/prospects/tab.tsx"), "utf8");
const client = readFileSync(join(root, "src/app/(app)/prospects/prospects-client.tsx"), "utf8");
const route = "../src/app/(app)/prospects";
const ui = {
  PageHeader: "header",
  SurfaceCard: ({ id, children }) => createElement("section", { id }, children),
  Badge: ({ children }) => createElement("span", null, children)
};
const summary = loadWebModule("../src/components/booking-profile-summary.tsx", {
  imports: { "@storyboard/ui": ui, "next/link": { default: "a" } }
});
const festivalSearch = loadWebModule(route + "/festival-search.tsx", {
  imports: {
    "@storyboard/ui": ui,
    "next/navigation": { useSearchParams: () => new URLSearchParams("festivalRadius=140") },
    "@/lib/api": { scopedApiFetch: () => () => assert.fail("Unexpected festival request") }
  }
});
const prospectsClient = loadWebModule(`${route}/prospects-client.tsx`, {
  imports: {
    "@storyboard/ui": ui,
    "./festival-search": festivalSearch,
    "next/navigation": { useRouter: () => ({}) },
    "@/lib/api": { scopedApiFetch: () => () => assert.fail("Unexpected client request") },
    "@/components/booking-profile-summary": summary,
    "@/components/buyer-contact-linker": { BuyerContactLinker: () => null }
  }
});

async function renderProspects({ accessState = "manage", unavailable = [], license } = {}) {
  const artistId = "test-band";
  const { default: ProspectsPage } = loadWebModule(`${route}/tab.tsx`, {
    globals: {process: {env: {TICKETMASTER_FESTIVAL_LICENSED:license}}},
    imports: {
      "@storyboard/ui": ui,
      "./prospects-client": prospectsClient,
      "../market-sprints/market-sprints-client": { MarketSprintsClient: () => null },
      "@/lib/api-server": {
        serverBandAccess: async () => ({ artistId, accessState }),
        serverApiFetch: async (path, options) => {
          assert.equal(options.artistId, artistId);
          assert.equal(options.cache, "no-store");
          if (unavailable.includes(path)) throw new Error("Example load failure");
          if (path === "/booking-profile") {
            return {
              profile: {
                id: "test-profile", homeCity: "Example City", genres: ["Rock"],
                targetCapacityMin: 100, targetCapacityMax: 200, bookingPitch: "Example pitch"
              },
              ready: true, missing: []
            };
          }
          if (path === "/booking-prospects") {
            return [{ id: "test-prospect", name: "Example Hall", city: "Example City", kind: "venue", status: "discovered" }];
          }
          return [];
        }
      }
    }
  });
  return renderToStaticMarkup(await ProspectsPage());
}

test("Find venues & shows loads profile and prospects independently of contacts and sprints", () => {
  assert.match(page, /Promise\.allSettled\(/);
  assert.match(page, /let profileAvailable = false/);
  assert.match(page, /let prospectsAvailable = false/);
  assert.match(page, /let contextError = ""/);
  assert.match(page, /profileRows\.status === "fulfilled"/);
  assert.match(page, /prospectRows\.status === "fulfilled"/);
  assert.match(page, /profileAvailable=\{profileAvailable\}/);
  assert.match(page, /prospectsAvailable=\{prospectsAvailable\}/);
  assert.match(page, /contextError=\{contextError\}/);
  assert.doesNotMatch(page, /\[profile, prospects, contacts, sprints\] = await Promise\.all\(/);
});

test("Find venues & shows renders a read-only profile summary and links to Band profile for managers and viewers", async () => {
  assert.match(client, /<BookingProfileSummary\b[^>]*initialProfile=\{profileAvailable \? initialProfile : null\}/);
  assert.doesNotMatch(client, /BookingProfileForm/);
  for (const accessState of ["manage", "read_only"]) {
    const html = await renderProspects({ accessState });
    const card = html.match(/<section id="booking-profile">(.*?)<\/section>/)?.[1];
    assert.ok(card);
    assert.match(card, /<h2[^>]*>Booking profile<\/h2>/);
    assert.match(card, /Ready to book/);
    assert.match(card, /href="\/band#booking-profile">Edit on Band profile<\/a>/);
    assert.doesNotMatch(html, /Home city|Short booking pitch|Save profile/);
    if (accessState === "read_only") {
      assert.match(html, /You have read-only access/);
      assert.match(html, /<fieldset disabled=""/);
    }
  }
});

test("partial loads keep recorded leads and distinguish a ready profile from an unavailable profile", async () => {
  assert.match(client, /contextError/);
  assert.match(client, /!loadError && !prospectsAvailable \? <p role="alert"/);
  assert.match(client, /An unavailable list does not mean this band has no leads/);
  assert.doesNotMatch(client, /\{!loadError && initialProspects\.length === 0 \? <div className="mt-5"><EmptyState title="No booking leads yet"/);

  const unavailableContext = await renderProspects({ unavailable: ["/contacts", "/market-sprints"] });
  assert.match(unavailableContext, /Reload context/);
  assert.match(unavailableContext, /Example Hall/);
  assert.match(unavailableContext, /Ready to book/);

  const unavailableProfile = await renderProspects({ unavailable: ["/booking-profile"] });
  assert.match(unavailableProfile, /Reload context/);
  assert.match(unavailableProfile, /Example Hall/);
  assert.match(unavailableProfile, /Profile unavailable/);
  assert.match(unavailableProfile, /href="\/band#booking-profile">Add on Band profile<\/a>/);
  assert.doesNotMatch(unavailableProfile, /Missing:|Ready to book|Home city|Save profile/);
});

test("the Band profile editor still never claims a missing profile when it failed to load and stays read-only without a profile", () => {
  const profileForm = readFileSync(join(root, "src/components/booking-profile-form.tsx"), "utf8");
  assert.match(profileForm, /readiness \? \(readiness\.ready \? "Ready to book"[^\n]+: "Profile unavailable"/);
  assert.match(profileForm, /const canEdit = Boolean\(artistId && initialProfile\)/);
  assert.match(profileForm, /disabled=\{!canEdit \|\| busy\}/);
});

test("festival research renders local radius without a provider and only offers licensed consent to managers", async () => {
  for (const license of [undefined, "false", "TRUE", "true"]) {
    const html = await renderProspects({license});
    assert.match(html,/Festival research/);
    assert.match(html,/name="radius" value="140"/);
    assert.equal(html.includes("Share start coordinates"),license === "true");
    assert.doesNotMatch(await renderProspects({license,accessState:"read_only"}),/Share start coordinates/);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const profilePath = "../src/components/booking-profile-form.tsx";
const prospectsPath = "../src/app/(app)/prospects/prospects-client.tsx";
const artistId = "test-band";
const profileFields = {
  homeCity: "Test City",
  homeRegion: "Test Region",
  homeCountry: "US",
  genres: ["Rock"],
  targetCapacityMin: 100,
  targetCapacityMax: 200,
  bookingPitch: "Example pitch",
  pressKitUrl: "https://example.com/press",
  liveVideoUrl: "https://example.com/live"
};
const member = {
  id: "test-performer", name: "Test Performer", roles: [], instruments: [], active: true,
  updatedAt: "2030-01-01T00:00:00.000Z"
};

const profileResponse = (profile, missing = []) => ({ profile, ready: missing.length === 0, missing });
const control = (nodes, label) => elements(nodes.find((node) => node.type === "label" && node.props.children[0].props.children === label))
  .find((node) => node.type === "input" || node.type === "textarea").props;
const submit = (nodes) => nodes.find((node) => node.type === "form").props.onSubmit({ preventDefault() {} });
const hasText = (nodes, text) => nodes.some((node) => node.props?.children === text);

function fixture(fetch) {
  const globals = { Headers, fetch, process: { env: { API_URL: "https://api.example.com" } } };
  const api = loadWebModule("../src/lib/api.ts", { globals });
  const serverApi = loadWebModule("../src/lib/api-server.ts", {
    globals,
    imports: { "./api": api, "next/headers": { cookies: async () => ({ getAll: () => [] }) } }
  });
  let mounted;
  let refreshes = 0;
  const imports = {
    "@/lib/api": api,
    "@storyboard/ui": { Badge: "span", SurfaceCard: "section", PageHeader: "header" },
    "next/navigation": { useRouter: () => ({ refresh() { refreshes++; } }) },
    "next/link": { default: "a" },
    react: { useState: (initial) => mounted.useState(initial) }
  };
  const { BookingProfileForm } = loadWebModule(profilePath, { imports });
  const { BandMembers } = loadWebModule("../src/app/(app)/band/band-members.tsx", { imports });
  const { default: BandPage } = loadWebModule("../src/app/(app)/band/page.tsx", {
    imports: {
      ...imports,
      "@/components/booking-profile-form": { BookingProfileForm },
      "@/lib/api-server": serverApi,
      "./band-members": { BandMembers }
    }
  });
  function mount(Component) {
    const instance = mountComponent(Component);
    return (props) => {
      mounted = instance;
      return elements(instance.render(props));
    };
  }
  return {
    async loadBand() {
      const nodes = elements(await BandPage());
      return {
        editor: nodes.find((node) => node.type === BookingProfileForm).props,
        roster: nodes.find((node) => node.type === BandMembers).props
      };
    },
    mountFindShows: () => {
      const { ProspectsClient } = loadWebModule(prospectsPath, {
        imports: {
          ...imports,
          "@/components/booking-profile-form": { BookingProfileForm },
          "@/components/buyer-contact-linker": { BuyerContactLinker: "div" }
        }
      });
      return mount(ProspectsClient);
    },
    BookingProfileForm,
    mountProfile: () => mount(BookingProfileForm),
    mountRoster: () => mount(BandMembers),
    refreshCount: () => refreshes
  };
}

test("Find venues & shows shares the booking editor and links to Band profile", () => {
  assert.match(read(prospectsPath), /<BookingProfileForm\b[^>]+linkToBand/);
  assert.match(read(profilePath), /href="\/band"/);
});

test("Find venues & shows keeps the booking draft through a failed profile refresh and resets it for a different artist", () => {
  const { mountFindShows, mountProfile, BookingProfileForm } = fixture(() => assert.fail("Unexpected request"));
  const findShows = mountFindShows();
  const props = {
    artistId, accessState: "manage", loadError: null, contextError: "",
    profileAvailable: true, prospectsAvailable: true, initialProfile: profileResponse(profileFields),
    initialProspects: [], contacts: [], sprints: []
  };
  let editorKey;
  let booking;
  function renderProfile(page) {
    const { key, props } = findShows(page).find((node) => node.type === BookingProfileForm);
    if (!booking || key !== editorKey) {
      editorKey = key;
      booking = mountProfile();
    }
    return booking(props);
  }

  control(renderProfile(props), "Home city").onChange({ target: { value: "Edited Test City" } });
  const unavailable = renderProfile({ ...props, profileAvailable: false });
  assert.ok(hasText(unavailable, "Profile unavailable"));
  assert.ok(!unavailable.some((node) => node.type === "form"));
  assert.equal(control(renderProfile(props), "Home city").value, "Edited Test City");

  const otherArtist = {
    ...props, artistId: "example-band", initialProfile: profileResponse({ ...profileFields, homeCity: "Example City" })
  };
  assert.equal(control(renderProfile(otherArtist), "Home city").value, "Example City");
});

test("Band profile recovers from failed loads, preserves edits on refresh, and pins requests to the rendered artist", async () => {
  let currentArtistId = artistId;
  let role = "member";
  let failure = true;
  let serverProfile = profileResponse(profileFields);
  let serverMembers = [member];
  let savedMember;
  const requests = [];
  const { loadBand, mountProfile, mountRoster, refreshCount } = fixture(async (url, { headers, method = "GET", body, cache }) => {
    const path = new URL(url).pathname;
    if (path === "/auth/me") {
      return Response.json({ operator: { id: "test-operator" }, currentArtistId, memberships: [{ artistId, role }, { artistId: "example-band", role: "member" }] });
    }
    requests.push({ method, path, artistId: headers.get("x-artist-id"), cache });
    if (method === "GET" && failure) return new Response(null, { status: 503 });
    if (method === "PUT") {
      serverProfile = profileResponse(JSON.parse(body));
      return Response.json(serverProfile);
    }
    if (method === "PATCH") {
      savedMember = { ...member, ...JSON.parse(body), updatedAt: "2030-01-02T00:00:00.000Z" };
      return Response.json(savedMember);
    }
    return Response.json(path === "/booking-profile" ? serverProfile : serverMembers);
  });
  const booking = mountProfile();
  const roster = mountRoster();
  let page = await loadBand();
  assert.ok(hasText(booking(page.editor), "Profile unavailable"));
  assert.ok(!booking(page.editor).some((node) => node.type === "form"));
  assert.ok(hasText(roster(page.roster), "Band members could not be loaded. Reload this page to try again."));

  failure = false;
  page = await loadBand();
  assert.deepEqual(requests.splice(0), Array.from({ length: 2 }, () => [
    { method: "GET", path: "/booking-profile", artistId, cache: "no-store" },
    { method: "GET", path: "/manager/members", artistId, cache: "no-store" }
  ]).flat());
  const recovered = booking(page.editor);
  assert.equal(control(recovered, "Home city").value, profileFields.homeCity);
  assert.equal(control(recovered, "Short booking pitch").value, profileFields.bookingPitch);
  control(recovered, "Home city").onChange({ target: { value: "Edited Test City" } });
  assert.ok(hasText(roster(page.roster), member.name));

  serverProfile = profileResponse({ ...profileFields, homeCity: "Updated Test City", homeRegion: "Updated Test Region" });
  page = await loadBand();
  const refreshed = booking(page.editor);
  assert.equal(control(refreshed, "Home city").value, "Edited Test City");
  assert.equal(control(refreshed, "Region / state").value, "Updated Test Region");

  requests.length = 0;
  currentArtistId = "example-band";
  submit(refreshed);
  roster(page.roster).find((node) => node.props?.["aria-label"] === `Deactivate ${member.name}`).props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(serverProfile.profile, { ...profileFields, homeCity: "Edited Test City", homeRegion: "Updated Test Region" });
  assert.ok(hasText(booking(page.editor), "Profile saved."));
  assert.ok(hasText(roster(page.roster), "Inactive"));
  assert.deepEqual(requests, [
    { method: "PUT", path: "/booking-profile", artistId, cache: undefined },
    { method: "PATCH", path: `/manager/members/${member.id}`, artistId, cache: undefined }
  ]);
  assert.equal(refreshCount(), 1);

  currentArtistId = artistId;
  page = await loadBand();
  const staleRoster = roster(page.roster);
  assert.ok(hasText(staleRoster, "Inactive"));
  assert.ok(!hasText(staleRoster, "Active"));

  serverMembers = [savedMember];
  page = await loadBand();
  assert.ok(hasText(roster(page.roster), "Inactive"));

  serverMembers = [];
  serverProfile = profileResponse({ ...serverProfile.profile, homeCity: null }, ["home market"]);
  page = await loadBand();
  assert.ok(hasText(booking(page.editor), "Missing: home market"));
  assert.equal(control(booking(page.editor), "Home city").value, "");
  assert.ok(hasText(roster(page.roster), "No members yet — add the people who play in this band"));

  role = "viewer";
  page = await loadBand();
  assert.equal(page.editor.artistId, null);
  assert.equal(page.roster.artistId, null);
});

test("the shared editor preserves the prospecting page's payload serialization", async () => {
  let payload;
  const { mountProfile } = fixture(async (_url, { body }) => {
    payload = JSON.parse(body);
    return Response.json(profileResponse(payload));
  });
  const booking = mountProfile();
  const props = { artistId, initialProfile: profileResponse(profileFields), linkToBand: true };
  for (const [label, value] of [
    ["Home city", " Test City "],
    ["Region / state", "   "],
    ["Country code", " US "],
    ["Short booking pitch", " Example pitch "],
    ["Press kit URL (optional)", " https://example.com/press "],
    ["Live video URL (optional)", " https://example.com/live "],
    ["Genres (comma separated)", " Rock, , Pop "]
  ]) {
    control(booking(props), label).onChange({ target: { value } });
  }
  submit(booking(props));
  await new Promise(setImmediate);
  assert.deepEqual(payload, {
    ...profileFields,
    homeCity: " Test City ",
    homeRegion: "   ",
    homeCountry: " US ",
    bookingPitch: " Example pitch ",
    pressKitUrl: " https://example.com/press ",
    liveVideoUrl: " https://example.com/live ",
    genres: ["Rock", "Pop"]
  });
});

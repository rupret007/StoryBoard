import test from "node:test";
import assert from "node:assert/strict";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const profilePath = "../src/components/booking-profile-form.tsx";
const artistId = "test-band";
const profileFields = {
  activePromoTitle: null, activePromoUrl: null, showSwapMarket: null,
  setLengthMinutes: null, changeoverMinutes: null,
  outreachWritingRules: { concise: true, plainEnglish: true, noEmDashes: true },
  homeCity: "Test City",
  homeRegion: "Test Region",
  homeCountry: "US",
  genres: ["Rock"],
  targetCapacityMin: 100,
  targetCapacityMax: 200,
  typicalDraw: null,
  preferredShowDays: [4, 5, 6],
  bookingPitch: "Example pitch",
  pressKitUrl: "https://example.com/press",
  liveVideoUrl: "https://example.com/live"
};
const member = {
  id: "test-performer", name: "Test Performer", roles: [], instruments: [], active: true,
  updatedAt: "2030-01-01T00:00:00.000Z"
};

const emptyRules = { rules: {}, configured: false, approved: false, approvedAt: null, updatedAt: null, facts: [] };
const profileResponse = (profile, missing = []) => ({ profile, ready: missing.length === 0, missing });
const control = (nodes, label) => elements(nodes.find((node) => node.type === "label" && node.props.children[0].props.children === label))
  .find((node) => node.type === "input" || node.type === "textarea").props;
const submit = (nodes) => nodes.find((node) => node.type === "form").props.onSubmit({ preventDefault() {} });
const hasText = (nodes, text) => nodes.some((node) => node.props?.children === text);

function fixture(fetch, hash = "") {
  const scrolled = [];
  const globals = { Headers, fetch, process: { env: { API_URL: "https://api.example.com" } } };
  const api = loadWebModule("../src/lib/api.ts", { globals });
  const serverApi = loadWebModule("../src/lib/api-server.ts", {
    globals,
    imports: { "./api": api, "next/headers": { cookies: async () => ({ getAll: () => [] }) } }
  });
  let mounted;
  let refreshes = 0;
  // The rules card has its own tests (band-rules-card.test.mjs); here only its wiring is checked.
  function BandRulesCard() { return null; }
  const imports = {
    "@/lib/api": api,
    "@storyboard/ui": { Badge: "span", SurfaceCard: "section", PageHeader: "header" },
    "next/navigation": { useRouter: () => ({ refresh() { refreshes++; } }) },
    "next/link": { default: "a" },
    react: { useState: (initial) => mounted.useState(initial), useEffect: (fn) => mounted.useEffect(fn) }
  };
  const { BookingProfileForm } = loadWebModule(profilePath, { imports });
  const { BandMembers } = loadWebModule("../src/app/(app)/band/band-members.tsx", {
    imports,
    globals: {
      window: { location: { hash } },
      document: { getElementById: (id) => ({ scrollIntoView: () => scrolled.push(id) }) }
    }
  });
  const { default: BandPage } = loadWebModule("../src/app/(app)/band/page.tsx", {
    imports: {
      ...imports,
      "@/components/booking-profile-form": { BookingProfileForm },
      "@/lib/api-server": serverApi,
      "./band-members": { BandMembers },
      "./band-rules-card": { BandRulesCard }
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
      const editor = nodes.find((node) => node.type === BookingProfileForm);
      return {
        editor: editor.props,
        editorKey: editor.key,
        roster: nodes.find((node) => node.type === BandMembers).props,
        rules: nodes.find((node) => node.type === BandRulesCard).props
      };
    },
    mountProfile: () => mount(BookingProfileForm),
    mountRoster: () => mount(BandMembers),
    scrolled,
    refreshCount: () => refreshes
  };
}

test("Band profile scrolls to the rendered roster only for the Band members link", () => {
  for (const hash of ["", "#band-members"]) {
    const { mountRoster, scrolled } = fixture(undefined, hash);
    const nodes = mountRoster()({ artistId, initialMembers: [] });
    const card = nodes.find((node) => node.props?.id === "band-members");
    assert.ok(hasText(elements(card), "Add member"));
    assert.deepEqual(scrolled, hash ? [card.props.id] : []);
  }
});

test("Band profile keeps the booking draft through a failed profile refresh and resets it for a different artist", async () => {
  let currentArtistId = artistId;
  let profileAvailable = true;
  const { loadBand, mountProfile } = fixture(async (url, { headers, method = "GET" }) => {
    assert.equal(method, "GET");
    const path = new URL(url).pathname;
    if (path === "/auth/me") {
      return Response.json({
        operator: { id: "test-operator" }, currentArtistId,
        memberships: [{ artistId, role: "member" }, { artistId: "example-band", role: "member" }]
      });
    }
    assert.equal(headers.get("x-artist-id"), currentArtistId);
    if (path === "/manager/members") return Response.json([]);
    if (path === "/band-rules") return Response.json(emptyRules);
    assert.equal(path, "/booking-profile");
    if (!profileAvailable) return new Response(null, { status: 503 });
    return Response.json(profileResponse({
      ...profileFields, homeCity: currentArtistId === artistId ? profileFields.homeCity : "Example City"
    }));
  });
  let previousEditorKey;
  let booking;
  async function renderProfile() {
    const { editor, editorKey } = await loadBand();
    if (!booking || editorKey !== previousEditorKey) {
      previousEditorKey = editorKey;
      booking = mountProfile();
    }
    return booking(editor);
  }

  control(await renderProfile(), "Home city").onChange({ target: { value: "Edited Test City" } });
  profileAvailable = false;
  const unavailable = await renderProfile();
  assert.ok(hasText(unavailable, "Profile unavailable"));
  assert.ok(!unavailable.some((node) => node.type === "form"));
  profileAvailable = true;
  assert.equal(control(await renderProfile(), "Home city").value, "Edited Test City");

  currentArtistId = "example-band";
  assert.equal(control(await renderProfile(), "Home city").value, "Example City");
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
  assert.equal(page.rules.initial, null, "a failed rules load reaches the card as missing, not empty");
  assert.ok(hasText(booking(page.editor), "Profile unavailable"));
  assert.ok(!booking(page.editor).some((node) => node.type === "form"));
  assert.ok(hasText(roster(page.roster), "Band members could not be loaded. Reload this page to try again."));

  failure = false;
  page = await loadBand();
  assert.deepEqual(requests.splice(0), Array.from({ length: 2 }, () => [
    { method: "GET", path: "/booking-profile", artistId, cache: "no-store" },
    { method: "GET", path: "/manager/members", artistId, cache: "no-store" },
    { method: "GET", path: "/band-rules", artistId, cache: "no-store" }
  ]).flat());
  assert.deepEqual([page.rules.artistId, page.rules.canManage, page.rules.isOwner], [artistId, true, false]);
  const recovered = booking(page.editor);
  assert.equal(control(recovered, "Home city").value, profileFields.homeCity);
  assert.equal(control(recovered, "Short booking pitch").value, profileFields.bookingPitch);
  control(recovered, "Home city").onChange({ target: { value: "Edited Test City" } });
  assert.ok(hasText(roster(page.roster), member.name));

  serverProfile = profileResponse({ ...profileFields, homeCity: "Updated Test City", homeRegion: "Updated Test Region" });
  page = await loadBand();
  const refreshed = booking(page.editor);
  assert.equal(control(refreshed, "Home city").value, "Edited Test City");
  assert.equal(control(refreshed, "State or region").value, "Updated Test Region");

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
  assert.ok(hasText(booking(page.editor), "To finish your profile, add your home city."));
  assert.equal(control(booking(page.editor), "Home city").value, "");
  assert.ok(hasText(roster(page.roster), "No members yet. Add the people who play in this band."));

  role = "viewer";
  page = await loadBand();
  assert.equal(page.rules.canManage, false);
  assert.equal(page.editor.artistId, null);
  assert.equal(page.roster.artistId, null);
  const readOnly = booking(page.editor);
  assert.equal(readOnly.find((node) => node.type === "fieldset").props.disabled, true);
  assert.ok(!readOnly.some((node) => node.type === "button" && node.props.type === "submit"));
});

test("the Band profile editor preserves booking payload serialization", async () => {
  let payload;
  const { loadBand, mountProfile } = fixture(async (url, { body, headers, method = "GET" }) => {
    const path = new URL(url).pathname;
    if (path === "/auth/me") {
      return Response.json({
        operator: { id: "test-operator" }, currentArtistId: artistId, memberships: [{ artistId, role: "member" }]
      });
    }
    assert.equal(headers.get("x-artist-id"), artistId);
    if (path === "/manager/members") return Response.json([]);
    if (path === "/band-rules") return Response.json(emptyRules);
    assert.equal(path, "/booking-profile");
    if (method === "GET") return Response.json(profileResponse(profileFields));
    assert.equal(method, "PUT");
    payload = JSON.parse(body);
    return Response.json(profileResponse(payload));
  });
  const booking = mountProfile();
  const { editor: props } = await loadBand();
  for (const [label, value] of [
    ["Featured song or video", "Live session"],
    ["Featured link", "https://example.org/session"],
    ["City for show swaps", "Test City"],
    ["Set length (minutes)", "35"],
    ["Time to change bands (minutes)", "0"],
    ["Notes for draft review", "Check the date"],
    ["Home city", " Test City "],
    ["State or region", "   "],
    ["Country code", " US "],
    ["Short booking pitch", " Example pitch "],
    ["Press kit link", " https://example.com/press "],
    ["Live video link", " https://example.com/live "],
    ["Genres (comma separated)", " Rock, , Pop "]
  ]) {
    control(booking(props), label).onChange({ target: { value } });
  }
  submit(booking(props));
  await new Promise(setImmediate);
  assert.deepEqual(payload, {
    ...profileFields,
    activePromoTitle: "Live session", activePromoUrl: "https://example.org/session", showSwapMarket: "Test City",
    setLengthMinutes: 35, changeoverMinutes: 0,
    outreachWritingRules: { ...profileFields.outreachWritingRules, customNotes: "Check the date" },
    homeCity: " Test City ",
    homeRegion: "   ",
    homeCountry: " US ",
    bookingPitch: " Example pitch ",
    pressKitUrl: " https://example.com/press ",
    liveVideoUrl: " https://example.com/live ",
    genres: ["Rock", "Pop"]
  });
});

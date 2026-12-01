import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const members = read("../src/app/(app)/band/band-members.tsx");
const profile = read("../src/components/booking-profile-form.tsx");
const prospects = read("../src/app/(app)/prospects/prospects-client.tsx");

test("Find shows shares the booking editor and links to Band profile", () => {
  assert.match(prospects, /<BookingProfileForm\b[^>]+linkToBand/);
  assert.match(profile, /href="\/band"/);
});

test("Band profile distinguishes an unavailable roster from an empty roster", () => {
  assert.match(members, /members === null \? \([\s\S]*?could not be loaded[\s\S]*?members\.length === 0[\s\S]*?No members yet/);
});

test("Band profile pins reads and saves to the rendered band and refreshes booking readiness", async () => {
  const bands = {
    "test-band": { city: "Test City", memberName: "Test Performer", newCity: "New Test City" },
    "example-band": { city: "Example City", memberName: "Example Performer", newCity: "New Example City" }
  };
  const memberships = Object.keys(bands).map((artistId) => ({ artistId, role: "member" }));
  const rows = new Map(Object.entries(bands).map(([id, band]) => [id, {
    profile: { homeCity: band.city, genres: ["Rock"], targetCapacityMin: 100, targetCapacityMax: 200, bookingPitch: "Example pitch" },
    member: { id: `${id}-performer`, name: band.memberName, roles: [], instruments: [], active: true }
  }]));
  let currentArtistId;
  const requests = [];
  const globals = {
    Headers,
    process: { env: { API_URL: "https://api.example.com" } },
    async fetch(url, { headers, method = "GET", body, cache }) {
      const path = new URL(url).pathname;
      const artistId = headers.get("x-artist-id");
      if (path === "/auth/me") return Response.json({ currentArtistId, memberships });
      requests.push({ method, path, artistId, cache });
      const row = rows.get(artistId ?? currentArtistId);
      if (path === "/booking-profile") {
        if (method === "PUT") Object.assign(row.profile, JSON.parse(body));
        const ready = Boolean(row.profile.homeCity);
        return Response.json({ profile: row.profile, ready, missing: ready ? [] : ["home city"] });
      }
      if (path === "/manager/members" && method === "GET") return Response.json([row.member]);
      if (path === `/manager/members/${row.member.id}` && method === "PATCH") {
        Object.assign(row.member, JSON.parse(body));
        return Response.json(row.member);
      }
      return Response.json({ message: "Example row not found" }, { status: 404 });
    }
  };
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
  const { BookingProfileForm } = loadWebModule("../src/components/booking-profile-form.tsx", { imports });
  const { BandMembers } = loadWebModule("../src/app/(app)/band/band-members.tsx", { imports });
  const { default: BandPage } = loadWebModule("../src/app/(app)/band/page.tsx", {
    imports: {
      ...imports,
      "@/components/booking-profile-form": { BookingProfileForm },
      "@/lib/api-server": serverApi,
      "./band-members": { BandMembers }
    }
  });
  async function loadBand(artistId) {
    currentArtistId = artistId;
    const nodes = elements(await BandPage());
    return {
      editor: nodes.find((node) => node.type === BookingProfileForm).props,
      roster: nodes.find((node) => node.type === BandMembers).props
    };
  }

  const editors = new Map();
  for (const [artistId, band] of Object.entries(bands)) {
    const { editor, roster } = await loadBand(artistId);
    assert.deepEqual(requests.splice(0), [
      { method: "GET", path: "/booking-profile", artistId, cache: "no-store" },
      { method: "GET", path: "/manager/members", artistId, cache: "no-store" }
    ]);
    assert.equal(editor.initialProfile.profile.homeCity, band.city);
    assert.deepEqual(roster.initialMembers.map((member) => member.name), [band.memberName]);
    editors.set(artistId, { editor, roster });
  }

  for (const [artistId, { editor, roster }] of editors) {
    const otherArtistId = memberships.find((row) => row.artistId !== artistId).artistId;
    const otherRows = structuredClone(rows.get(otherArtistId));
    currentArtistId = otherArtistId;
    const booking = mountComponent(BookingProfileForm);
    mounted = booking;
    const cityInput = elements(booking.render(editor)).find((node) => node.type === "input" && node.props.value === bands[artistId].city);
    cityInput.props.onChange({ target: { value: bands[artistId].newCity } });
    elements(booking.render(editor)).find((node) => node.type === "form").props.onSubmit({ preventDefault() {} });
    await new Promise(setImmediate);
    assert.ok(elements(booking.render(editor)).some((node) => node.props?.children === "Profile saved."));

    mounted = mountComponent(BandMembers);
    elements(mounted.render(roster)).find((node) => node.props?.["aria-label"] === `Deactivate ${bands[artistId].memberName}`).props.onClick();
    await new Promise(setImmediate);
    assert.ok(elements(mounted.render(roster)).some((node) => node.props?.children === "Inactive"));
    assert.deepEqual(requests.splice(0), [
      { method: "PUT", path: "/booking-profile", artistId, cache: undefined },
      { method: "PATCH", path: `/manager/members/${rows.get(artistId).member.id}`, artistId, cache: undefined }
    ]);
    assert.equal(rows.get(artistId).profile.homeCity, bands[artistId].newCity);
    assert.equal(rows.get(artistId).member.active, false);
    assert.deepEqual(rows.get(otherArtistId), otherRows);

    rows.get(artistId).profile.homeCity = null;
    const refreshed = await loadBand(artistId);
    requests.length = 0;
    mounted = booking;
    assert.ok(elements(booking.render(refreshed.editor)).some((node) => node.props?.children === "Missing: home city"));
  }
  assert.equal(refreshes, 2);

  memberships[0].role = "viewer";
  const { editor, roster } = await loadBand(memberships[0].artistId);
  assert.equal(editor.artistId, null);
  assert.equal(roster.artistId, null);
});

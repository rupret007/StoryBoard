import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const page = read("../src/app/(app)/band/page.tsx");
const members = read("../src/app/(app)/band/band-members.tsx");
const profile = read("../src/components/booking-profile-form.tsx");
const prospects = read("../src/app/(app)/prospects/prospects-client.tsx");

test("Band profile shares the booking editor with Find shows and keeps saves artist-scoped", () => {
  assert.match(page, /<BookingProfileForm\b/);
  assert.match(prospects, /<BookingProfileForm\b[^>]+linkToBand/);
  assert.match(profile, /href="\/band"/);
  assert.match(profile, /scopedApiFetch\(artistId\)[^\n]+"\/booking-profile"/);
});

test("Band profile pins both reads to verified access and only enables writes for managers", () => {
  assert.match(page, /const access = await serverBandAccess\(\)/);
  for (const path of ["/booking-profile", "/manager/members"]) {
    assert.ok(page.includes(`("${path}", {\n          cache: "no-store", artistId: access.artistId`));
  }
  assert.match(page, /const editorArtistId = access\?\.canManage \? access\.artistId : null/);
  assert.equal([...page.matchAll(/artistId=\{editorArtistId\}/g)].length, 2);
  assert.match(members, /scopedApiFetch\(artistId\)/);
  assert.match(members, /saveMember\(member, \{ active: !member\.active \}\)/);
  assert.match(members, /members === null \? \([\s\S]*?could not be loaded[\s\S]*?members\.length === 0[\s\S]*?No members yet/);
});

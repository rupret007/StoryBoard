import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("Home loads one band-scoped aggregate and the shell reuses one session snapshot", () => {
  const dashboard = read("../src/app/(app)/dashboard/page.tsx");
  const layout = read("../src/app/(app)/layout.tsx");
  const api = read("../src/lib/api-server.ts");
  const banner = read("../src/components/connect-gmail-banner.tsx");
  assert.match(dashboard, /serverApiFetch<DashboardHome>\("\/dashboard\/home"/);
  assert.doesNotMatch(dashboard, /\/dashboard\/stats|\/dashboard\/insights|\/manager\/today|\/dashboard\/band-week/);
  assert.match(api, /serverApiFetch<AuthMeResponse>\("\/auth\/me\?shell=1"/);
  assert.match(layout, /serverSession\(\)/);
  assert.match(layout, /shell\?\.artistId === activeArtistId/);
  assert.match(banner, /if \(data === undefined\) return null;/);
  assert.match(banner, /if \(version === 0 && initialStatus\) return;/);
});

test("allowlist onboarding asks for a cohort code and existing memberships skip that gate", () => {
  const layout = read("../src/app/(app)/layout.tsx");
  const gate = read("../src/components/onboarding-gate.tsx");
  assert.match(layout, /if \(me\.memberships\.length === 0\)/);
  assert.match(layout, /requiresCohortCode=\{eligibility\?\.signupMode === "allowlist"\}/);
  assert.match(gate, /requiresCohortCode \? \{ cohortCode: cohortCode\.trim\(\) \} : \{\}/);
  assert.match(gate, /min-h-11/);
});

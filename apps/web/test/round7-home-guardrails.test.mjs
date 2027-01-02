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

test("the selected band owns the hub and its sections add no Home fetches", () => {
  const page = read("../src/app/(app)/dashboard/page.tsx");
  assert.equal(page.match(/serverApiFetch</g)?.length, 1);
  assert.match(page, /<HomeHub key=\{access.artistId\}/);
  for (const file of ["home-hub", "home-quick-actions", "home-scorecard", "home-automation-summary", "bandmate-quick-start"]) {
    assert.doesNotMatch(read("../src/app/(app)/dashboard/" + file + ".tsx"), /\b(?:fetch|apiFetch|serverApiFetch)\b/);
  }
  const loaded = page.split('data-testid="dashboard-loaded"')[1];
  assert.match(loaded, /<BandmateHome[^>]*>\s*<TodayCard[\s\S]*Approval results to check[\s\S]*\{setupCard\}[\s\S]*\{hub\}[\s\S]*<ComingUpCard week=\{bandWeek\}>\{showDetails\}<\/ComingUpCard>[\s\S]*More numbers & tools/);
  assert.equal(loaded.match(/<TodayCard/g)?.length, 1);
  const unavailable = page.slice(
    page.indexOf('data-testid="dashboard-api-unavailable"'),
    page.indexOf('data-testid="dashboard-loaded"')
  );
  assert.match(unavailable, /\{setupCard\}[\s\S]*\{hub\}[\s\S]*<TodayCard[\s\S]*<ComingUpCard week=\{bandWeek\}>\{showDetails\}<\/ComingUpCard>/);
  assert.match(page, /<BandmateHome[\s\S]*\{setupCard\}[\s\S]*<TodayCard/);
  assert.match(page, /<BandmateHome[\s\S]*\{hub\}/);
});

test("viewer Home shell omits approval attention and Gmail connection payloads", () => {
  const layout = read("../src/app/(app)/layout.tsx");
  const auth = read("../../api/src/auth/auth.service.ts");
  const controller = read("../../api/src/auth/auth.controller.ts");
  assert.match(auth, /role === "viewer"|resolved !== "owner"/);
  assert.match(controller, /membership\?\.role|membership\.role/);
  assert.match(layout, /role === "viewer"/);
  assert.match(layout, /!viewer && me\.shell\?\.artistId === activeArtistId/);
  assert.match(layout, /viewer \? null/);
  assert.match(layout, /ConnectGmailBanner/);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function alertCopy(tree) {
  const alert = elements(tree).find(({ props }) => props?.role === "alert");
  return elements(alert).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join(" ");
}

function assertRecovery(copy, nextStep) {
  assert.match(copy, nextStep);
  assert.doesNotMatch(copy, /\b(?:[45]\d\d|P\d{4}|ECONNREFUSED|approval_requested|API_URL)\b/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
}

function todayCard(respond) {
  let mounted;
  const { TodayCard } = loadWebModule("../src/app/(app)/dashboard/today-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "lucide-react": { ArrowRight: "svg", ListChecks: "svg" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/api": { scopedApiFetch: () => respond },
      react: { useState: (initial) => mounted.useState(initial) }
    }
  });
  mounted = mountComponent(TodayCard);
  const props = {
    loadError: false,
    today: {
      artistId: "example-band", canPrepare: true, hiddenCount: 0,
      items: [{
        kind: "campaign_ready", key: "campaign_ready:example", rank: 1, title: "Pitch Example Hall",
        href: "/booking-campaigns", action: { type: "prepare_campaign", campaignId: "example", label: "Prepare pitch" }
      }]
    }
  };
  return () => mounted.render(props);
}

test("Today guides the operator to check Approvals when preparation cannot be verified", async () => {
  const render = todayCard(async () => { throw new Error("500 Internal Server Error: P2002"); });
  elements(render()).find(({ type }) => type === "button").props.onClick();
  await new Promise(setImmediate);
  assertRecovery(alertCopy(render()), /Open Approvals to see if .* before trying again/);
});

test("Today tells an operator with an expired session how to save their list changes", async () => {
  const render = todayCard(async () => { throw { status: 401, message: "401 Unauthorized" }; });
  elements(render()).find(({ type }) => type === "select").props.onChange({ target: { value: "done" } });
  await new Promise(setImmediate);
  assertRecovery(alertCopy(render()), /Sign in again, then return to this page/);
});

test("dashboard and campaign load errors use operator recovery steps", () => {
  const source = (path) => readFileSync(new URL(`../src/app/(app)/${path}`, import.meta.url), "utf8");
  const dashboard = source("dashboard/page.tsx");
  assert.doesNotMatch(dashboard, /pnpm dev:api|API_URL|e instanceof Error \? e.message/);
  assertRecovery(dashboard.match(/The dashboard could not be loaded\.[^<]+/)?.[0] ?? "", /Refresh the page/);
  assertRecovery(source("dashboard/coming-up-card.tsx").match(/Couldn&apos;t load what&apos;s coming up\.[^<]+/)?.[0] ?? "", /Open the calendar/);
  assertRecovery(source("booking-campaigns/page.tsx").match(/Follow-ups could not be loaded\.[^<]+/)?.[0] ?? "", /Refresh the page/);
  assert.doesNotMatch(source("booking-campaigns/booking-campaigns-client.tsx"), /recipient\.status\.replace\(|error instanceof Error \? error\.message/);
});

test("a campaign with an incomplete booking profile points the operator to Band", async () => {
  let mounted;
  const { BookingCampaignsClient } = loadWebModule("../src/app/(app)/booking-campaigns/booking-campaigns-client.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span", EmptyState: "div" },
      "@/components/buyer-contact-linker": { BuyerContactLinker: "contact-linker" },
      "./pitch-templates": { PitchTemplates: "pitch-templates" },
      "@/lib/api": { scopedApiFetch: () => async () => {
        throw { status: 400, message: "Complete the booking profile before continuing: home market." };
      } },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: { useState: (initial) => mounted.useState(initial), useEffect: () => {} }
    }
  });
  mounted = mountComponent(BookingCampaignsClient);
  const props = {
    artistId: "example-band", accessState: "manage", campaignsLoaded: true, loadError: null,
    initialCampaigns: [], qualifiedProspects: [], contacts: [], sprints: []
  };
  elements(mounted.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assertRecovery(alertCopy(mounted.render(props)), /Open Band and complete your booking profile/);
});

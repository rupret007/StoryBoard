import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import * as bandManagerView from "../src/lib/band-manager-view.ts";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";
import { loadTodayMarks, todayReact } from "./today-marks-harness.mjs";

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
  const doubles = {
    "@/lib/api": { scopedApiFetch: () => respond },
    "@/components/mobile/UndoToastProvider": { showUndoToast(options) { options.onCommit?.(); return 1; } }
  };
  const { TodayCard } = loadWebModule("../src/app/(app)/dashboard/today-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "lucide-react": { ArrowRight: "svg", ListChecks: "svg" },
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/band-manager-view": bandManagerView,
      "@/components/mobile/BottomSheet": { BottomSheet: "div" },
      ...doubles,
      "./today-marks": loadTodayMarks(doubles),
      react: todayReact(() => mounted)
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
  assertRecovery(source("dashboard/coming-up-card.tsx").match(/Couldn't load what's coming up\.[^<]+/)?.[0] ?? "", /Open the calendar/);
  assertRecovery(source("booking-campaigns/tab.tsx").match(/Follow-ups could not be loaded\.[^<]+/)?.[0] ?? "", /Refresh the page/);
  assert.doesNotMatch(source("booking-campaigns/booking-campaigns-client.tsx"), /recipient\.status\.replace\(|error instanceof Error \? error\.message/);
});

function campaignClient(respond, overrides = {}) {
  let mounted;
  const { BookingCampaignsClient } = loadWebModule("../src/app/(app)/booking-campaigns/booking-campaigns-client.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span", EmptyState: "div" },
      "@/components/buyer-contact-linker": { BuyerContactLinker: "contact-linker" },
      "./pitch-templates": { PitchTemplates: "pitch-templates" },
      "@/lib/api": { scopedApiFetch: () => respond },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: { useState: (initial) => mounted.useState(initial), useEffect: () => {} }
    }
  });
  mounted = mountComponent(BookingCampaignsClient);
  const props = {
    artistId: "example-band", accessState: "manage", campaignsLoaded: true, loadError: null,
    bookingProfile: { profile: { genres: ["rock"] }, ready: true, missing: [] },
    initialCampaigns: [], qualifiedProspects: [], contacts: [], sprints: [], ...overrides
  };
  return () => mounted.render(props);
}

function rejectedCampaign(lifecycleStage = "send_rejected") {
  return {
    id: "example-campaign", name: "Example City pitches", status: "active", deliveryMode: "send_on_execution",
    defaultFollowUpDays: 7, recipients: [], approvalRequestId: "example-approval",
    approvalState: { lifecycleStage, canPrepareReplacement: lifecycleStage === "send_rejected", requiresRepair: false }
  };
}

function campaignCard(tree) {
  const root = elements(tree).find(({ type }) => typeof type === "function" && type.name === "CampaignCard");
  return elements(root.type(root.props));
}

function campaignStatus(card) {
  const status = card.find(({ props }) => props?.role === "status");
  return [status?.props.children].flat().filter((child) => typeof child === "string").join("");
}

function factsForm(tree) {
  const root = elements(tree).find(({ type }) => typeof type === "function" && type.name === "BookingPitchFactsForm");
  return root ? elements(root.type(root.props)) : [];
}

test("an incomplete booking profile asks for the missing facts on Pitch campaigns", () => {
  const render = campaignClient(undefined, {
    bookingProfile: { profile: null, ready: false, missing: ["home market", "at least one genre", "target capacity range", "booking pitch"] }
  });
  const tree = elements(render());
  const form = factsForm(render());
  const copy = form.flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join(" ");
  assertRecovery(copy, /Save the booking facts for this pitch/);
  assert.match(copy, /your home city/);
  assert.match(copy, /Save booking facts/);
  assert.ok(tree.some(({ type, props }) => type === "h2" && props.children === "New campaign draft"));
});

test("a failed booking-profile load does not show a blank facts form", () => {
  const render = campaignClient(undefined, { bookingProfile: null, profileLoadError: true });
  assertRecovery(alertCopy(render()), /Could not load the booking facts for this band/);
  assert.equal(factsForm(render()).length, 0);
});

test("an incomplete profile hides Request draft review until the facts are saved", () => {
  const render = campaignClient(undefined, {
    bookingProfile: { profile: null, ready: false, missing: ["home market", "at least one genre", "target capacity range", "booking pitch"] },
    initialCampaigns: [{
      id: "example-campaign", name: "Example run", status: "draft", deliveryMode: "draft_only",
      recipients: [{ id: "example-recipient", status: "ready", prospect: { id: "example-hall", name: "Example Hall" } }]
    }]
  });
  const card = campaignCard(render());
  assert.equal(card.find(({ props }) => props?.["aria-label"] === "Request draft review for Example run"), undefined);
  assertRecovery(campaignStatus(card), /Save the booking facts above, then request draft review/);
});

test("prepare still asks for the booking facts on this page", async () => {
  const render = campaignClient(async () => {
    throw { status: 400, message: "Complete the booking profile before continuing: home market." };
  }, {
    bookingProfile: { profile: { genres: ["rock"] }, ready: true, missing: [] },
    initialCampaigns: [{
      id: "example-campaign", name: "Example run", status: "draft", deliveryMode: "draft_only",
      recipients: [{ id: "example-recipient", status: "ready", prospect: { id: "example-hall", name: "Example Hall" } }]
    }]
  });
  const card = campaignCard(render());
  card.find(({ props }) => props?.["aria-label"] === "Request draft review for Example run").props.onClick();
  await new Promise(setImmediate);
  assertRecovery(alertCopy(render()), /Save your home city, genre, venue size, and booking pitch on this page/);
});

test("a rejected send points to a fresh approval for only the rejected emails", () => {
  const render = campaignClient(undefined, { initialCampaigns: [rejectedCampaign()] });
  const card = campaignCard(render());
  const copy = campaignStatus(card);
  assertRecovery(copy, /Gmail rejected .* Choose Prepare new approval to preview only the rejected emails/);
  assert.match(copy, /Sending requires a separate approval and send action/);
  assert.doesNotMatch(copy, /result .* unknown|send_rejected/);
  assert.equal(card.find(({ type }) => type === "button")?.props["aria-label"], "Prepare new approval for Example City pitches");
});

test("a read-only campaign tells the viewer who can prepare the rejected emails", () => {
  const render = campaignClient(undefined, { initialCampaigns: [rejectedCampaign()], accessState: "read_only" });
  const card = campaignCard(render());
  assertRecovery(campaignStatus(card), /Gmail rejected .* Ask a band owner or member to prepare a new approval/);
  assert.equal(card.some(({ type }) => type === "button"), false);
});

test("an unknown send result points to Approvals for a check", () => {
  const render = campaignClient(undefined, { initialCampaigns: [rejectedCampaign("execution_unknown")] });
  const card = campaignCard(render());
  assertRecovery(campaignStatus(card), /The result for this batch is unknown\. Check Gmail and record what happened in Approvals/);
  assert.equal(card.some(({ type }) => type === "button"), false);
});

test("a changed address on a rejected send calls for a fresh campaign", async () => {
  const render = campaignClient(async () => {
    throw { status: 400, message: "The saved recipient changed. Check the venue's email address and prepare a new campaign for it." };
  }, { initialCampaigns: [rejectedCampaign()] });
  campaignCard(render()).find(({ type }) => type === "button").props.onClick();
  await new Promise(setImmediate);
  assertRecovery(alertCopy(render()), /Check the venue's email address and prepare a new campaign/);
});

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

function campaignClient(respond, { onRefresh = () => {}, ...overrides } = {}) {
  let mounted;
  const { BookingCampaignsClient } = loadWebModule("../src/app/(app)/booking-campaigns/booking-campaigns-client.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span", EmptyState: "div" },
      "@/components/buyer-contact-linker": { BuyerContactLinker: "contact-linker" },
      "./pitch-templates": { PitchTemplates: "pitch-templates" },
      "@/lib/api": { scopedApiFetch: () => respond },
      "next/navigation": { useRouter: () => ({ refresh: onRefresh }) },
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

function campaignTab(profileResponse, access = {}, responses = {}) {
  const paths = [];
  const { default: CampaignPage } = loadWebModule("../src/app/(app)/booking-campaigns/tab.tsx", {
    imports: {
      "@storyboard/ui": { PageHeader: "header", SurfaceCard: "section" },
      "./booking-campaigns-client": { BookingCampaignsClient: "campaign-client" },
      "./follow-ups-panel": { FollowUpsPanel: "div" },
      "./short-notice-card": { ShortNoticeCard: "div" },
      "./outreach-planner": { OutreachPlanner: "div" },
      "./weekend-board-card": { WeekendBoardCard: "div" },
      "./best-dates-card": { BestDatesCard: "div" },
      "./trip-routes-card": { TripRoutesCard: "div" },
      "./outcome-learning-card": { OutcomeLearningCard: "div" },
      "@/lib/api-server": {
        serverBandZone: async () => "America/Chicago",
        serverBandAccess: async () => ({ artistId: "example-band", artistName: "Example Band", isOwner: false, canManage: true, accessState: "manage", ...access }),
        serverApiFetch: async (path) => {
          paths.push(path);
          return path === "/booking-profile" ? profileResponse() : responses[path] ?? [];
        }
      }
    }
  });
  return async (from) => {
    const page = await CampaignPage({ searchParams: Promise.resolve(from ? { from } : {}) });
    return { paths, props: elements(page).find(({ type }) => type === "campaign-client").props };
  };
}

test("an expired legacy batch leaves date and resume controls on eligible venues only", async () => {
  const history = [{ step: 1, preparedAt: "2027-02-08T16:00:00Z", status: "expired" }];
  const recipients = ["Declined", "Due", "Paused", "Opted out", "On hold", "Replied"].map(name => ({
    id: name, status: name === "Declined" ? "declined" : "drafted", prospect: { id: name, name },
    followUpHistory: history, followUpDueAt: name === "Due" ? "2027-02-08T12:00:00Z" : null
  }));
  const { props } = await campaignTab(async () => ({ profile: null }), {}, {
    "/booking-campaigns": [{ id: "run", name: "Spring", status: "active", deliveryMode: "draft_only", recipients }],
    "/booking-campaigns/follow-ups": [
      { recipientId: "Due", due: true, reason: null },
      { recipientId: "Paused", due: false, reason: "not_due" },
      { recipientId: "Opted out", due: false, reason: "opted_out" },
      { recipientId: "On hold", due: false, reason: "pipeline_moved_on" }
    ]
  })();
  const card = campaignCard(campaignClient(undefined, props)());
  const rows = card.filter(node => node.type.name === "RecipientRow");
  assert.equal(rows.length, recipients.length);
  const controls = rows.flatMap(row => elements(row.type(row.props)));
  assert.deepEqual(controls.filter(node => node.type === "input" && node.props.type === "date")
    .map(node => node.props["aria-label"]).sort(), ["Follow-up date for Due", "Resume on a date for Paused"]);
  assert.equal(controls.filter(node => node.props["aria-label"] === "Pause follow-ups for Due").length, 1);
  assert.equal(controls.filter(node => node.type === "li" && node.props.children.includes("Cancelled")).length, recipients.length);
});

function mountFactsForm(profile, respond) {
  const requests = [];
  const refreshes = [];
  let mounted;
  const { BookingCampaignsClient } = loadWebModule("../src/app/(app)/booking-campaigns/booking-campaigns-client.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span", EmptyState: "div" },
      "@/components/buyer-contact-linker": { BuyerContactLinker: "contact-linker" },
      "./pitch-templates": { PitchTemplates: "pitch-templates" },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond?.(); } },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      react: { useState: (initial) => mounted.useState(initial), useEffect: () => {} }
    }
  });
  mounted = mountComponent(BookingCampaignsClient);
  const page = mounted.render({
    artistId: "example-band", accessState: "manage", campaignsLoaded: true, loadError: null, bookingProfile: profile,
    initialCampaigns: [], qualifiedProspects: [], contacts: [], sprints: []
  });
  const root = elements(page).find(({ type }) => typeof type === "function" && type.name === "BookingPitchFactsForm");
  mounted = mountComponent(root.type);
  const render = () => elements(mounted.render(root.props));
  const field = (label) => render().filter(({ type }) => type === "label")
    .map((node) => elements(node)).find((nodes) => nodes.some(({ props }) => props?.children === label))
    .find(({ type }) => type === "input" || type === "textarea");
  return {
    requests, refreshes, render, field,
    fill: (label, value) => field(label).props.onChange({ target: { value } }),
    submit: async () => {
      render().find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
      await new Promise(setImmediate);
    }
  };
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

test("saving the booking facts sends only those facts to this band and reloads the page", async () => {
  const form = mountFactsForm({ profile: { homeCity: "Example City", genres: ["rock"], targetCapacityMin: null, targetCapacityMax: null, bookingPitch: null, pressKitUrl: "https://example.com/epk" }, ready: false, missing: ["target capacity range", "booking pitch"] });
  assert.equal(form.field("Home city").props.value, "Example City");
  assert.equal(form.field("Genres (comma separated)").props.value, "rock");
  form.fill("Genres (comma separated)", " rock, soul ,");
  form.fill("Venue capacity minimum", "400");
  form.fill("Venue capacity maximum", "100");
  form.fill("Short booking pitch", " A tight live show. ");
  await form.submit();
  assert.equal(form.requests.length, 0);
  assertRecovery(alertCopy(form.render()), /maximum venue capacity must be at least the minimum/);

  form.fill("Venue capacity maximum", "900");
  await form.submit();
  assert.deepEqual(JSON.parse(JSON.stringify(form.requests)), [{
    scope: "example-band", path: "/booking-profile",
    init: { method: "PUT", json: { homeCity: "Example City", genres: ["rock", "soul"], targetCapacityMin: 400, targetCapacityMax: 900, bookingPitch: "A tight live show." } }
  }]);
  assert.equal(form.refreshes.length, 1);
  assert.equal(form.render().some(({ props }) => props?.role === "alert"), false);
});

test("a failed save keeps what was typed and says what to do", async () => {
  const form = mountFactsForm({ profile: null, ready: false, missing: ["home market"] }, () => { throw new Error("500 Internal Server Error"); });
  form.fill("Home city", "Example City");
  await form.submit();
  assertRecovery(alertCopy(form.render()), /Could not save those booking facts/);
  assert.equal(form.field("Home city").props.value, "Example City");
  assert.equal(form.refreshes.length, 0);
});

test("the campaigns page hands the loaded booking facts to the form", async () => {
  const loaded = { profile: { homeCity: "Example City", genres: ["rock"] }, ready: false, missing: ["booking pitch"] };
  for (const from of [undefined, "first-run", "weekly-loop"]) {
    const { props } = await campaignTab(async () => loaded)(from);
    assert.equal(props.bookingProfile, loaded);
    assert.equal(props.profileLoadError, false);
  }
});

test("a booking profile that did not load never becomes a blank form", async () => {
  const failures = [async () => { throw new Error("offline"); }, async () => null];
  for (const respond of failures) {
    for (const from of [undefined, "first-run", "weekly-loop"]) {
      const { props } = await campaignTab(respond)(from);
      assert.equal(props.bookingProfile, null);
      assert.equal(props.profileLoadError, true);
      const page = campaignClient(undefined, { bookingProfile: props.bookingProfile, profileLoadError: props.profileLoadError })();
      assert.equal(factsForm(page).length, 0);
    }
  }
  // A page that forgets to say the load failed must not offer a blank form either.
  const page = campaignClient(undefined, { bookingProfile: null })();
  assert.equal(factsForm(page).length, 0);
  assertRecovery(alertCopy(page), /Could not load the booking facts for this band/);
});

test("a viewer is never shown the booking facts form", async () => {
  const { paths, props } = await campaignTab(async () => assert.fail("a viewer page must not load the form"), { canManage: false, accessState: "read_only" })();
  assert.equal(paths.includes("/booking-profile"), false);
  const page = campaignClient(undefined, { bookingProfile: props.bookingProfile, profileLoadError: props.profileLoadError, accessState: props.accessState })();
  assert.equal(factsForm(page).length, 0);
  assert.equal(alertCopy(page), "");
});

test("when the booking facts did not load, a campaign says to reload, not to save them again", () => {
  const ready = {
    id: "example-campaign", name: "Example run", status: "draft", deliveryMode: "draft_only",
    recipients: [{ id: "example-recipient", status: "ready", prospect: { id: "example-hall", name: "Example Hall" } }]
  };
  for (const campaign of [ready, rejectedCampaign()]) {
    const card = campaignCard(campaignClient(undefined, { bookingProfile: null, profileLoadError: true, initialCampaigns: [campaign] })());
    assertRecovery(campaignStatus(card), /Choose Retry loading above/);
    assert.doesNotMatch(campaignStatus(card), /Save the booking facts above/);
  }
});

test("a rejected send with missing booking facts says to save them first", () => {
  const card = campaignCard(campaignClient(undefined, {
    bookingProfile: { profile: null, ready: false, missing: ["booking pitch"] }, initialCampaigns: [rejectedCampaign()]
  })());
  assertRecovery(campaignStatus(card), /Save the booking facts above/);
  const copy = card.filter(({ props }) => props?.role === "status").flatMap(({ props }) => [props.children].flat()).filter((child) => typeof child === "string").join(" ");
  assert.match(copy, /Gmail rejected/);
  assert.doesNotMatch(copy, /Refresh the campaign|Choose Prepare new approval/);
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
  let refreshes = 0;
  const render = campaignClient(async () => {
    throw { status: 400, message: "Complete the booking profile before continuing: home market." };
  }, {
    onRefresh: () => { refreshes += 1; },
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
  assert.equal(refreshes, 1, "the page reloads so the facts form appears");
});

test("an unknown prepare result keeps its warning on the page", async () => {
  let refreshes = 0;
  const render = campaignClient(async () => { throw new TypeError("Failed to fetch"); }, {
    onRefresh: () => { refreshes += 1; },
    initialCampaigns: [{
      id: "example-campaign", name: "Example run", status: "draft", deliveryMode: "draft_only",
      recipients: [{ id: "example-recipient", status: "ready", prospect: { id: "example-hall", name: "Example Hall" } }]
    }]
  });
  campaignCard(render()).find(({ props }) => props?.["aria-label"] === "Request draft review for Example run").props.onClick();
  await new Promise(setImmediate);
  assertRecovery(alertCopy(render()), /Open Approvals to see if it is there before trying again/);
  assert.equal(refreshes, 0);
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

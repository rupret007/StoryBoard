import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { buildFirstRunChecklist } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const input = {
  artistId: "test-band", bandName: "Test Band", bookingProfile: {
    homeCity: "Example City", homeRegion: "Example Region", genres: ["Rock"], bookingPitch: "Example pitch",
    targetCapacityMin: 50, targetCapacityMax: 150
  }, bookingPreferences: { minFeeMinor: 0, blackoutDates: [] },
  hasVenueOrLead: true, hasPitchTemplate: true, hasDraftCampaign: false, hasShow: false, hasShowAhead: false, hasPost: false
};
const status = { ...buildFirstRunChecklist(input), operatorId: "test-operator", role: "owner" };
const ui = { PageHeader: ({ actions }) => actions, SurfaceCard: "section" };
const links = { default: "a" };

function fixture() {
  const flags = new Map();
  let mounted;
  const components = loadWebModule("../src/components/first-run-checklist.tsx", {
    imports: {
      "@storyboard/ui": ui,
      "next/link": links,
      "lucide-react": { ArrowRight: () => null },
      react: { useState: (value) => mounted.useState(value), useSyncExternalStore: (_subscribe, snapshot) => snapshot() }
    },
    globals: { Event, window: { localStorage: { getItem: (key) => flags.get(key), setItem: (key, value) => flags.set(key, value) }, dispatchEvent() {} } }
  });
  return {
    components,
    mount(Component) {
      const instance = mountComponent(Component);
      return (props) => { mounted = instance; return instance.render(props); };
    }
  };
}

const choiceHrefs = [
  "/operations?tab=events#ops-add-event", "/booking?tab=campaigns&from=first-run#new-campaign", "/social#social-composer"
];
const hrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map(([, href]) => href.replaceAll("&amp;", "&"));

test("Home asks what is first instead of naming a booking step, and stops once something is started", () => {
  const { components, mount } = fixture();
  const card = mount(components.GetStartedCard);
  const html = renderToStaticMarkup(card({ status }));
  assert.match(html, /What do you want to do first\?/);
  assert.deepEqual(hrefs(html), choiceHrefs);
  assert.doesNotMatch(html, /steps complete|pitch draft|press kit/i);
  for (const started of ["hasShow", "hasPost", "hasDraftCampaign"]) {
    assert.equal(card({ status: { ...status, ...buildFirstRunChecklist({ ...input, [started]: true }) } }), null, started);
  }
});

test("a manager gets the question, a viewer does not, and a dismissal is scoped to the operator and band", () => {
  const { components, mount } = fixture();
  const card = mount(components.GetStartedCard);
  assert.ok(card({ status: { ...status, role: "member" } }));
  assert.equal(card({ status: { ...status, role: "viewer" } }), null);

  elements(card({ status })).find(({ type }) => type === "button").props.onClick();
  assert.equal(mount(components.GetStartedCard)({ status }), null);
  assert.ok(card({ status: { ...status, operatorId: "example-operator" } }));
  assert.ok(card({ status: { ...status, artistId: "example-band" } }));
});

test("the booking checklist follows the press kit review to the saved-template path and draft safety copy", () => {
  const { components, mount } = fixture();
  const checklist = mount(components.SetupChecklist);
  const review = mount(components.PressKitReview);
  const before = renderToStaticMarkup(checklist({ status }));
  assert.match(before, /4 of 6 steps complete/);
  assert.match(before, /sb-btn-primary[^"]*" href="\/band\/epk\?from=first-run"[^>]*>Review your press kit/);

  elements(review({ scope: status })).find(({ type }) => type === "button").props.onClick();
  const after = renderToStaticMarkup(checklist({ status }));
  assert.match(after, /5 of 6 steps complete/);
  assert.match(after, /from=first-run#new-campaign[^>]*>Create your first pitch draft/);
  assert.match(after, /This creates a draft\. Nothing is sent\./);
});

test("Get started asks first, and shows booking steps only to someone who asked for them", async () => {
  const { components, mount } = fixture();
  const { default: SetupPage } = loadWebModule("../src/app/(app)/setup/page.tsx", {
    imports: {
      "@/components/first-run-checklist": { SetupChecklist: "setup-checklist", SetupChoices: "setup-choices" },
      "@/lib/setup-status": { getSetupStatus: async () => status },
      "./setup-csv-import": { SetupCsvImport: "setup-csv-import" },
      "@storyboard/ui": ui, "next/link": links
    }
  });
  const shown = async (goal) => elements(await SetupPage({ searchParams: Promise.resolve(goal ? { goal } : {}) })).map(({ type }) => type);
  assert.ok((await shown()).includes("setup-choices"));
  assert.ok(!(await shown()).includes("setup-checklist"));
  assert.ok((await shown("dates")).includes("setup-checklist"));
  assert.ok(!(await shown("dates")).includes("setup-choices"));

  const choices = mount(components.SetupChoices);
  assert.deepEqual(hrefs(renderToStaticMarkup(choices({ status }))), [...choiceHrefs, "/setup?goal=dates"]);
  assert.deepEqual(hrefs(renderToStaticMarkup(choices({ status: { ...status, role: "member" } }))), choiceHrefs);
  const viewer = renderToStaticMarkup(choices({ status: { ...status, role: "viewer" } }));
  assert.deepEqual(hrefs(viewer), []);
  assert.match(viewer, /read-only access/);
});

test("Get started still links to the glossary and demo guide if the checklist cannot load", async () => {
  const { default: SetupPage } = loadWebModule("../src/app/(app)/setup/page.tsx", {
    imports: {
      "@/components/first-run-checklist": { SetupChecklist: "setup-checklist", SetupChoices: "setup-choices" },
      "@/lib/setup-status": { getSetupStatus: async () => { throw new Error("Example load error"); } },
      "./setup-csv-import": { SetupCsvImport: "setup-csv-import" },
      "@storyboard/ui": ui, "next/link": links
    }
  });
  const html = renderToStaticMarkup(await SetupPage());
  assert.match(html, /href="\/help\/glossary"[^>]*>Glossary/);
  assert.match(html, /demo-workspace\.md/);
  assert.match(html, /Setup progress could not be loaded/);
});

test("booking preferences save only the fee and blocked dates for the selected band", async () => {
  let mounted;
  const requests = [];
  const { BookingAgentClient } = loadWebModule("../src/app/(app)/booking-agent/booking-agent-client.tsx", {
    imports: {
      "@storyboard/ui": ui,
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: { useState: (value) => mounted.useState(value) },
      "@/lib/api": { scopedApiFetch: (artistId) => async (path, request) => {
        requests.push([artistId, path, JSON.parse(JSON.stringify(request))]);
        return {};
      } }
    },
    globals: { FormData: class { get(key) { return { minFeeMinor: "0", blackoutDates: "2030-06-15, 2030-06-22" }[key]; } } }
  });
  mounted = mountComponent(BookingAgentClient);
  const fields = elements(mounted.render({
    artistId: status.artistId, isOwner: true, canManage: true,
    settings: { minFeeMinor: null, blackoutDates: [] }, optOuts: null, firstRun: true
  }));
  assert.deepEqual(fields.filter(({ type }) => type === "input").map(({ props }) => props.name), ["minFeeMinor", "blackoutDates"]);
  fields.find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(requests, [[status.artistId, "/booking-agent/settings", {
    method: "PUT", json: { minFeeMinor: 0, blackoutDates: ["2030-06-15", "2030-06-22"] }
  }]]);
});
